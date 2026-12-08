import { addDays, addMonths, formatReceiptNo } from '@kobo/shared/domain'
import { kuitansiGetInput } from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'

import { authedProcedure, router } from './trpc.ts'

export interface KuitansiView {
  receiptNumber: number
  receiptNo: string
  paidAt: string
  amount: number
  status: 'PAID' | 'REFUNDED'
  breakdown: { rent: number; applicationFee: number; discount: number; total: number }
  reference: string | null
  method: 'MOCK' | 'MANUAL' | 'XENDIT'
  manual: { method: 'CASH' | 'BANK_TRANSFER'; reference: string | null } | null
  payer: { name: string; campus: string | null }
  kos: { id: string; name: string; address: string; city: string }
  room: { roomNumber: string; floor: number; type: string }
  period: { periodStart: string; periodEnd: string; dueDate: string }
  owner: { name: string }
  viewerRole: 'TENANT' | 'OWNER'
}

const PAID_STATES = ['PAID', 'REFUND_PENDING', 'REFUND_FAILED', 'REFUNDED']
const UNFULFILLED_REFUND = new Set([
  'HOLD_EXPIRED',
  'TENANCY_ENDED',
  'INVOICE_ALREADY_PAID',
  'INVOICE_WAIVED',
])
const DATE_ONLY_LENGTH = 10

const dateOnly = (date: Date) => date.toISOString().slice(0, DATE_ONLY_LENGTH)

function paymentReference(payment: {
  provider: string
  providerPaymentId: string | null
  providerPaymentRequestId: string | null
  externalId: string | null
}): string | null {
  if (payment.provider === 'XENDIT') {
    return payment.providerPaymentId ?? payment.providerPaymentRequestId ?? payment.externalId
  }
  if (payment.provider === 'MOCK') {
    return payment.externalId
  }
  return null
}

export const kuitansiRouter = router({
  get: authedProcedure
    .input(kuitansiGetInput)
    .query(async ({ ctx, input }): Promise<KuitansiView> => {
      const payment = await ctx.prisma.payment.findUnique({
        where: { receiptNo: input.receiptNo },
        include: {
          refund: { select: { reason: true } },
          invoice: {
            include: {
              tenancy: {
                include: {
                  user: { select: { id: true, name: true, campus: true } },
                  room: {
                    include: {
                      kos: {
                        include: { owner: { include: { user: { select: { id: true, name: true } } } } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      })
      if (
        !payment ||
        !PAID_STATES.includes(payment.status) ||
        !payment.paidAt ||
        payment.invoice.status !== 'PAID' ||
        (payment.status !== 'PAID' && !!payment.refund && UNFULFILLED_REFUND.has(payment.refund.reason))
      ) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Kuitansi tidak ditemukan.' })
      }
      const { tenancy } = payment.invoice
      const { kos } = tenancy.room
      if (tenancy.user.id !== ctx.user.id && kos.owner.user.id !== ctx.user.id) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Kuitansi tidak ditemukan.' })
      }
      const periodStart = dateOnly(payment.invoice.periodStart)
      return {
        receiptNumber: payment.receiptNo,
        receiptNo: formatReceiptNo(payment.receiptNo, payment.paidAt),
        paidAt: payment.paidAt.toISOString(),
        amount: payment.amount,
        status: payment.status === 'REFUNDED' ? 'REFUNDED' : 'PAID',
        breakdown: {
          rent: payment.invoice.rentAmount,
          applicationFee: payment.invoice.applicationFeeAmount,
          discount: payment.invoice.discountAmount,
          total: payment.amount,
        },
        reference: paymentReference(payment),
        method: payment.provider,
        manual:
          payment.provider === 'MANUAL' && payment.manualMethod
            ? { method: payment.manualMethod, reference: payment.manualReference }
            : null,
        payer: { name: tenancy.user.name, campus: tenancy.user.campus },
        kos: { id: kos.id, name: kos.name, address: kos.address, city: kos.city },
        room: {
          roomNumber: tenancy.room.roomNumber,
          floor: tenancy.room.floor,
          type: tenancy.room.type,
        },
        period: {
          periodStart,
          periodEnd: addDays(addMonths(periodStart, 1), -1),
          dueDate: dateOnly(payment.invoice.dueDate),
        },
        owner: { name: kos.owner.user.name },
        viewerRole: tenancy.user.id === ctx.user.id ? 'TENANT' : 'OWNER',
      }
    }),
})
