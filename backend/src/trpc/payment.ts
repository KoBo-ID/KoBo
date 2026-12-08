import { formatReceiptNo, todayWIB } from '@kobo/shared/domain'
import { invoiceIdInput, paymentIdInput, recordManualInput } from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'

import type { PrismaClient } from '../db/client.ts'
import {
  expireStaleAttempts,
  hasLiveAttempt,
  startPaymentAttempt,
  type StartPaymentResult,
} from '../payment/attempts.ts'
import { MOCK_BUSINESS_ID, mockCompletedEvent } from '../payment/mock.ts'
import { reconcilePayment } from '../payment/reconcile.ts'
import { applyPaymentEventTx } from '../payment/settlement.ts'
import { toPaymentSummary } from '../payment/summary.ts'
import type { PaymentSummary } from '../payment/summary.ts'
import { settleInvoice } from '../payments.ts'
import { authedProcedure, ownerProcedure, router } from './trpc.ts'

export interface PaymentStatusResult extends PaymentSummary {
  invoiceId: string
  amount: number
  tenancyStatus: 'PENDING' | 'ACTIVE' | 'ENDED'
  refund: { status: 'PENDING' | 'SUBMITTED' | 'SUCCEEDED' | 'FAILED' } | null
}

async function statusFor(
  prisma: PrismaClient,
  userId: string,
  paymentId: string,
  now = new Date(),
): Promise<PaymentStatusResult> {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, invoice: { tenancy: { userId } } },
    include: {
      invoice: { include: { tenancy: { select: { status: true } } } },
      refund: { select: { status: true, reason: true } },
    },
  })
  if (!payment) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Pembayaran tidak ditemukan.' })
  }

  return {
    ...toPaymentSummary(payment, now),
    invoiceId: payment.invoiceId,
    amount: payment.amount,
    tenancyStatus: payment.invoice.tenancy.status,
    refund: payment.refund ? { status: payment.refund.status } : null,
  }
}

export const paymentRouter = router({
  start: authedProcedure
    .input(invoiceIdInput)
    .mutation(({ ctx, input }): Promise<StartPaymentResult> => {
      if (ctx.paymentProvider.kind === 'MOCK' && ctx.user.isDemo !== true) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message:
            'Pembayaran online belum aktif saat ini. Hubungi pemilik kos untuk pembayaran langsung.',
        })
      }
      return startPaymentAttempt(ctx.prisma, ctx.paymentProvider, ctx.user.id, input.invoiceId)
    }),

  status: authedProcedure
    .input(paymentIdInput)
    .query(({ ctx, input }): Promise<PaymentStatusResult> =>
      statusFor(ctx.prisma, ctx.user.id, input.paymentId),
    ),

  reconcile: authedProcedure
    .input(paymentIdInput)
    .mutation(async ({ ctx, input }): Promise<PaymentStatusResult> => {
      await reconcilePayment(ctx.prisma, ctx.paymentService, ctx.user.id, input.paymentId)
      return statusFor(ctx.prisma, ctx.user.id, input.paymentId)
    }),

  simulate: authedProcedure
    .input(paymentIdInput)
    .mutation(async ({ ctx, input }): Promise<{ status: 'PAID' }> => {
      if (!ctx.user.isDemo) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Pembayaran ini tidak dapat diselesaikan dari akun Anda.',
        })
      }

      const payment = await ctx.prisma.payment.findFirst({
        where: {
          id: input.paymentId,
          provider: 'MOCK',
          status: 'PENDING',
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          invoice: { tenancy: { userId: ctx.user.id } },
        },
        select: { id: true, amount: true, providerSessionId: true, providerBusinessId: true },
      })
      if (!payment) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Pembayaran tidak ditemukan atau sudah diproses.',
        })
      }

      const now = new Date()
      const result = await applyPaymentEventTx(
        ctx.prisma,
        { provider: 'MOCK', expectedBusinessId: MOCK_BUSINESS_ID, now },
        mockCompletedEvent(payment, now),
      )
      if (result.outcome !== 'SETTLED') {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'Pembayaran tidak dapat diselesaikan. Mulai pembayaran baru.',
        })
      }

      return { status: 'PAID' }
    }),

  recordManual: ownerProcedure
    .input(recordManualInput)
    .mutation(
      async ({
        ctx,
        input,
      }): Promise<{ paymentId: string; receiptNumber: number; receiptNo: string }> => {
        return ctx.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${input.invoiceId} FOR UPDATE`
          const invoice = await tx.invoice.findUnique({
            where: { id: input.invoiceId },
            include: { tenancy: { include: { room: { select: { kosId: true } } } } },
          })
          if (!invoice || invoice.tenancy.room.kosId !== input.kosId) {
            throw new TRPCError({ code: 'NOT_FOUND', message: 'Tagihan tidak ditemukan.' })
          }
          if (invoice.status === 'PAID') {
            throw new TRPCError({ code: 'CONFLICT', message: 'Tagihan ini sudah lunas.' })
          }
          if (invoice.status === 'WAIVED') {
            throw new TRPCError({
              code: 'CONFLICT',
              message: 'Tagihan ini sudah dihapus dan tidak dapat ditandai lunas.',
            })
          }
          if (input.confirmedAmount !== invoice.amount) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'Jumlah tidak sesuai dengan tagihan.',
            })
          }

          const now = new Date()
          await expireStaleAttempts(tx, invoice.id, now)
          if (await hasLiveAttempt(tx, invoice.id, now)) {
            throw new TRPCError({
              code: 'CONFLICT',
              message:
                'Penyewa sedang membayar secara online. Tunggu hingga sesi pembayaran berakhir.',
            })
          }

          await tx.$queryRaw`SELECT id FROM "Tenancy" WHERE id = ${invoice.tenancyId} FOR UPDATE`
          const tenancy = await tx.tenancy.findUniqueOrThrow({
            where: { id: invoice.tenancyId },
            include: {
              invoices: {
                select: { id: true },
                orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
                take: 1,
              },
            },
          })
          if (tenancy.status === 'ENDED') {
            const due = invoice.dueDate.toISOString().slice(0, 10)
            const cutoff = tenancy.endedAt ? todayWIB(tenancy.endedAt) : todayWIB(now)
            const isEndedArrear = tenancy.expiresAt === null && due <= cutoff
            if (!isEndedArrear) {
              throw new TRPCError({ code: 'CONFLICT', message: 'Sewa ini sudah berakhir.' })
            }
          }
          const isFirstLiveHoldInvoice =
            tenancy.invoices[0]?.id === invoice.id &&
            tenancy.expiresAt !== null &&
            tenancy.expiresAt > now
          if (tenancy.status === 'PENDING' && !isFirstLiveHoldInvoice) {
            throw new TRPCError({ code: 'CONFLICT', message: 'Masa tahan kamar sudah berakhir.' })
          }

          const payment = await tx.payment.create({
            data: {
              invoiceId: invoice.id,
              provider: 'MANUAL',
              amount: invoice.amount,
              status: 'PAID',
              paidAt: now,
              manualMethod: input.method,
              manualReference: input.reference ?? null,
              manualNote: input.note || null,
              recordedById: ctx.user.id,
            },
          })
          await settleInvoice(tx, invoice.id, payment.id)

          return {
            paymentId: payment.id,
            receiptNumber: payment.receiptNo,
            receiptNo: formatReceiptNo(payment.receiptNo, now),
          }
        })
      },
    ),
})
