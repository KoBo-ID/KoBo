import { TRPCError } from '@trpc/server'

import { authEnv } from '../env.ts'
import { Prisma, type PrismaClient } from '../generated/prisma/client.ts'
import type { PaymentProvider } from './provider.ts'
import { CREATING_STALE_MS } from './summary.ts'
import { MIN_XENDIT_CHECKOUT_WINDOW_MS, XenditError } from './xendit.ts'

const SESSION_MAX_MS = 30 * 60 * 1000
const MIN_MOCK_WINDOW_MS = 5 * 60 * 1000
const XENDIT_WINDOW_BUFFER_MS = 30_000
const ONLINE: ('MOCK' | 'XENDIT')[] = ['MOCK', 'XENDIT']
const LIVE: ('CREATING' | 'PENDING')[] = ['CREATING', 'PENDING']

export type StartPaymentResult =
  | { kind: 'REDIRECT'; paymentId: string; checkoutUrl: string; expiresAt: Date }
  | { kind: 'DEMO'; paymentId: string; expiresAt: Date }
  | { kind: 'PROCESSING'; paymentId: string }

const liveSelect = {
  id: true,
  provider: true,
  status: true,
  checkoutUrl: true,
  expiresAt: true,
} as const

type LiveAttempt = Prisma.PaymentGetPayload<{ select: typeof liveSelect }>

function resultFor(payment: LiveAttempt): StartPaymentResult {
  const isPendingXendit =
    payment.status === 'PENDING' &&
    payment.provider === 'XENDIT' &&
    payment.checkoutUrl &&
    payment.expiresAt
  if (isPendingXendit && payment.checkoutUrl && payment.expiresAt) {
    return {
      kind: 'REDIRECT',
      paymentId: payment.id,
      checkoutUrl: payment.checkoutUrl,
      expiresAt: payment.expiresAt,
    }
  }
  if (payment.status === 'PENDING' && payment.provider === 'MOCK' && payment.expiresAt) {
    return { kind: 'DEMO', paymentId: payment.id, expiresAt: payment.expiresAt }
  }
  return { kind: 'PROCESSING', paymentId: payment.id }
}

function returnUrls(paymentId: string) {
  const origin =
    process.env.PAYMENT_RETURN_ORIGIN?.trim().replace(/\/+$/, '') || authEnv().baseURL
  const base = `${origin}/my-kos?payment=${encodeURIComponent(paymentId)}`
  return {
    successReturnUrl: `${base}&result=success`,
    failureReturnUrl: `${base}&result=cancel`,
  }
}

export async function expireStaleAttempts(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  now: Date,
): Promise<void> {
  await tx.payment.updateMany({
    where: { invoiceId, provider: { in: ONLINE }, status: 'PENDING', expiresAt: { lte: now } },
    data: { status: 'EXPIRED' },
  })
  await tx.payment.updateMany({
    where: {
      invoiceId,
      provider: { in: ONLINE },
      status: 'CREATING',
      createdAt: { lte: new Date(now.getTime() - CREATING_STALE_MS) },
    },
    data: { status: 'FAILED', failureCode: 'STALE_CREATING' },
  })
}

export const hasLiveAttempt = (
  tx: Prisma.TransactionClient,
  invoiceId: string,
  now: Date,
) =>
  tx.payment.findFirst({
    where: {
      invoiceId,
      provider: { in: ONLINE },
      status: { in: LIVE },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    select: { id: true },
  })

type PreparedAttempt =
  | { existing: LiveAttempt }
  | { created: { id: string; amount: number; expiresAt: Date } }

export async function startPaymentAttempt(
  prisma: PrismaClient,
  provider: PaymentProvider,
  userId: string,
  invoiceId: string,
  now = new Date(),
): Promise<StartPaymentResult> {
  const minWindow =
    provider.kind === 'XENDIT'
      ? MIN_XENDIT_CHECKOUT_WINDOW_MS + XENDIT_WINDOW_BUFFER_MS
      : MIN_MOCK_WINDOW_MS
  const liveWhere = { invoiceId, provider: { in: ONLINE }, status: { in: LIVE } }

  let prepared: PreparedAttempt
  try {
    prepared = await prisma.$transaction(async (tx): Promise<PreparedAttempt> => {
      await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${invoiceId} FOR UPDATE`
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, tenancy: { userId } },
        include: { tenancy: true },
      })
      if (!invoice) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Tagihan tidak ditemukan.' })
      }
      if (invoice.status === 'PAID') {
        throw new TRPCError({ code: 'CONFLICT', message: 'Tagihan ini sudah lunas.' })
      }
      if (invoice.status === 'WAIVED') {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'Tagihan ini sudah dihapus oleh pemilik kos.',
        })
      }

      await expireStaleAttempts(tx, invoiceId, now)

      const { tenancy } = invoice
      const isExpiredHold =
        tenancy.status === 'PENDING' && (!tenancy.expiresAt || tenancy.expiresAt <= now)
      if (tenancy.status === 'ENDED' || isExpiredHold) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'Masa tahan kamar sudah berakhir. Ajukan sewa kembali.',
        })
      }

      const existing = await tx.payment.findFirst({ where: liveWhere, select: liveSelect })
      if (existing) {
        return { existing }
      }

      const holdLimit =
        tenancy.status === 'PENDING' && tenancy.expiresAt ? tenancy.expiresAt.getTime() : Infinity
      const expiresAt = new Date(Math.min(now.getTime() + SESSION_MAX_MS, holdLimit))
      if (expiresAt.getTime() - now.getTime() < minWindow) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'Sisa waktu pembayaran terlalu singkat. Hubungi pemilik kos.',
        })
      }

      const payment = await tx.payment.create({
        data: {
          invoiceId,
          provider: provider.kind,
          status: 'CREATING',
          amount: invoice.amount,
          expiresAt,
        },
      })
      return { created: { id: payment.id, amount: payment.amount, expiresAt } }
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const existing = await prisma.payment.findFirst({ where: liveWhere, select: liveSelect })
      if (existing) {
        return resultFor(existing)
      }
    }
    throw error
  }

  if ('existing' in prepared) {
    return resultFor(prepared.existing)
  }

  const { id, amount, expiresAt } = prepared.created

  try {
    const session = await provider.createCheckout({
      paymentId: id,
      amount,
      currency: 'IDR',
      expiresAt,
      ...returnUrls(id),
    })
    const updated = await prisma.payment.updateMany({
      where: { id, status: 'CREATING' },
      data: {
        status: 'PENDING',
        providerSessionId: session.providerSessionId,
        providerPaymentRequestId: session.providerPaymentRequestId,
        providerBusinessId: session.providerBusinessId,
        checkoutUrl: session.checkoutUrl,
        expiresAt: session.expiresAt,
      },
    })
    if (updated.count === 0) {
      throw new TRPCError({ code: 'CONFLICT', message: 'Silakan coba lagi.' })
    }

    if (provider.kind === 'XENDIT') {
      if (!session.checkoutUrl?.startsWith('https://')) {
        await prisma.payment.updateMany({
          where: { id, status: 'PENDING' },
          data: { status: 'FAILED', failureCode: 'INVALID_CHECKOUT_URL' },
        })
        throw new TRPCError({
          code: 'BAD_GATEWAY',
          message: 'Gagal membuat sesi pembayaran. Coba lagi.',
        })
      }
      return {
        kind: 'REDIRECT',
        paymentId: id,
        checkoutUrl: session.checkoutUrl,
        expiresAt: session.expiresAt,
      }
    }

    return { kind: 'DEMO', paymentId: id, expiresAt: session.expiresAt }
  } catch (error) {
    if (error instanceof TRPCError) {
      throw error
    }
    if (error instanceof XenditError && error.outcomeUnknown) {
      return { kind: 'PROCESSING', paymentId: id }
    }
    const failureCode = error instanceof XenditError ? error.code : 'PROVIDER_ERROR'
    await prisma.payment.updateMany({
      where: { id, status: 'CREATING' },
      data: { status: 'FAILED', failureCode },
    })
    throw new TRPCError({
      code: 'BAD_GATEWAY',
      message: 'Gagal membuat sesi pembayaran. Coba lagi.',
    })
  }
}
