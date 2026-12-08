import { TRPCError } from '@trpc/server'

import type { PrismaClient } from '../db/client.ts'
import { heartbeatJob } from '../health.ts'
import { startPeriodic, type StopWorker } from '../worker.ts'
import type { NormalizedPaymentEvent, PaymentSessionSnapshot } from './provider.ts'
import type { PaymentService } from './service.ts'
import { applyPaymentEventTx } from './settlement.ts'
import { XenditError } from './xendit.ts'

export const RECONCILE_MIN_INTERVAL_MS = 30_000
export const SWEEP_LIVE_AFTER_MS = 10 * 60_000
export const SWEEP_CLOSED_RECHECK_MS = 60 * 60_000
export const SWEEP_CLOSED_WINDOW_MS = 24 * 3600_000

const DEFAULT_SWEEP_LIMIT = 20
const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60_000
const RECONCILABLE_STATUSES = ['CREATING', 'PENDING', 'EXPIRED', 'FAILED']

type Service = Pick<PaymentService, 'defaultProvider' | 'xenditWebhook'>
type PaymentRow = NonNullable<Awaited<ReturnType<PrismaClient['payment']['findFirst']>>>

interface ReconcileAttemptOptions {
  payment: PaymentRow
  now: Date
  isStrict: boolean
}

export function eventFromSnapshot(
  snapshot: PaymentSessionSnapshot,
  payment: {
    id: string
    providerPaymentRequestId: string | null
    providerPaymentId: string | null
  },
  businessId: string,
): NormalizedPaymentEvent | null {
  if (snapshot.state === 'ACTIVE' || snapshot.amount === null) {
    return null
  }

  const baseEvent = {
    referenceId: snapshot.referenceId,
    providerBusinessId: businessId,
    amount: snapshot.amount,
    currency: 'IDR' as const,
    occurredAt: snapshot.updatedAt,
  }

  if (snapshot.state === 'COMPLETED') {
    const paymentRequestId = snapshot.providerPaymentRequestId ?? payment.providerPaymentRequestId
    const paymentId = snapshot.providerPaymentId ?? payment.providerPaymentId
    if (!paymentRequestId || !paymentId) {
      return null
    }

    return {
      ...baseEvent,
      kind: 'SESSION_COMPLETED',
      providerSessionId: snapshot.providerSessionId,
      providerPaymentRequestId: paymentRequestId,
      providerPaymentId: paymentId,
    }
  }

  return {
    ...baseEvent,
    kind: 'SESSION_EXPIRED',
    providerSessionId: snapshot.providerSessionId,
  }
}

export async function reconcilePayment(
  prisma: PrismaClient,
  service: Service,
  userId: string,
  paymentId: string,
  now = new Date(),
): Promise<void> {
  const payment = await prisma.payment.findFirst({
    where: {
      id: paymentId,
      invoice: { tenancy: { userId } },
    },
  })
  if (!payment) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Pembayaran tidak ditemukan.' })
  }

  await reconcileAttempt(prisma, service, { payment, now, isStrict: true })
}

async function reconcileAttempt(
  prisma: PrismaClient,
  service: Service,
  options: ReconcileAttemptOptions,
): Promise<void> {
  const { payment, now, isStrict } = options
  const isReconcilable =
    payment.provider === 'XENDIT' &&
    RECONCILABLE_STATUSES.includes(payment.status) &&
    Boolean(payment.providerSessionId)
  if (!isReconcilable || !payment.providerSessionId) {
    return
  }

  const provider = service.defaultProvider
  const masterBusinessId = service.xenditWebhook?.businessId
  if (provider.kind !== 'XENDIT' || !masterBusinessId) {
    return
  }

  const staleThreshold = new Date(now.getTime() - RECONCILE_MIN_INTERVAL_MS)
  const claimed = await prisma.payment.updateMany({
    where: {
      id: payment.id,
      OR: [{ lastReconciledAt: null }, { lastReconciledAt: { lt: staleThreshold } }],
    },
    data: { lastReconciledAt: now },
  })
  if (claimed.count === 0) {
    return
  }

  const businessId = payment.providerBusinessId ?? masterBusinessId
  let snapshot: PaymentSessionSnapshot
  try {
    snapshot = await provider.getSession({
      providerSessionId: payment.providerSessionId,
      providerBusinessId: businessId === masterBusinessId ? undefined : businessId,
    })
  } catch (error) {
    console.error('[payments] reconcile lookup failed', {
      paymentId: payment.id,
      code: error instanceof XenditError ? error.code : 'UNKNOWN',
    })
    if (isStrict) {
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: 'Status pembayaran belum dapat diperiksa. Coba lagi nanti.',
      })
    }

    return
  }

  const isMismatched =
    snapshot.referenceId !== payment.id ||
    snapshot.providerSessionId !== payment.providerSessionId ||
    (snapshot.amount !== null && snapshot.amount !== payment.amount) ||
    (snapshot.currency !== null && snapshot.currency !== 'IDR')
  if (isMismatched) {
    console.error('[payments] reconcile mismatch', { paymentId: payment.id })
    return
  }

  const event = eventFromSnapshot(snapshot, payment, businessId)
  if (event) {
    await applyPaymentEventTx(
      prisma,
      { provider: 'XENDIT', expectedBusinessId: masterBusinessId, now },
      event,
    )
  }
}

export async function sweepStalePayments(
  prisma: PrismaClient,
  service: Service,
  options: { limit?: number; now?: Date } = {},
): Promise<{ checked: number }> {
  const now = options.now ?? new Date()
  const liveBefore = new Date(now.getTime() - SWEEP_LIVE_AFTER_MS)
  const closedRecheckBefore = new Date(now.getTime() - SWEEP_CLOSED_RECHECK_MS)
  const closedWindowAfter = new Date(now.getTime() - SWEEP_CLOSED_WINDOW_MS)
  const payments = await prisma.payment.findMany({
    where: {
      provider: 'XENDIT',
      providerSessionId: { not: null },
      createdAt: { lt: liveBefore },
      OR: [
        {
          status: 'PENDING',
          OR: [{ lastReconciledAt: null }, { lastReconciledAt: { lt: liveBefore } }],
        },
        {
          status: { in: ['EXPIRED', 'FAILED'] },
          expiresAt: { gt: closedWindowAfter },
          OR: [{ lastReconciledAt: null }, { lastReconciledAt: { lt: closedRecheckBefore } }],
        },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: options.limit ?? DEFAULT_SWEEP_LIMIT,
  })

  for (const payment of payments) {
    try {
      await reconcileAttempt(prisma, service, { payment, now, isStrict: false })
    } catch (error) {
      console.error('[payments] sweep failed', {
        paymentId: payment.id,
        code: (error as { code?: string })?.code ?? 'UNKNOWN',
      })
    }
  }

  return { checked: payments.length }
}

export function startPaymentSweep(
  prisma: PrismaClient,
  service: Service,
  intervalMs = DEFAULT_SWEEP_INTERVAL_MS,
): StopWorker {
  const job = heartbeatJob('payments', intervalMs, () => sweepStalePayments(prisma, service))
  return startPeriodic('payments', intervalMs, job)
}
