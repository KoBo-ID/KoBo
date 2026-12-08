import type { PrismaClient } from '../db/client.ts'
import { heartbeatJob } from '../health.ts'
import { startPeriodic, type StopWorker } from '../worker.ts'
import type { CreateRefundInput, PaymentProvider } from './provider.ts'
import type { PaymentService } from './service.ts'
import { applyRefundResult } from './settlement.ts'
import { XenditError } from './xendit.ts'

export const REFUND_MAX_ATTEMPTS = 8
export const REFUND_LEASE_SECONDS = 120

const MAX_BACKOFF_SECONDS = 21_600
const BASE_BACKOFF_SECONDS = 60
const DEFAULT_BATCH_SIZE = 10
const DEFAULT_WORKER_INTERVAL_MS = 15_000
const DEFAULT_STUCK_SUBMITTED_MS = 24 * 3600_000
const MAX_ERROR_CODE_LENGTH = 64
const MS_PER_SECOND = 1000
const IN_FLIGHT_CODES = new Set([
  'REFUND_IN_PROGRESS',
  'REFUND_AMOUNT_EXCEEDED',
  'DUPLICATE_ERROR',
])

type RefundService = Pick<PaymentService, 'defaultProvider' | 'mockProvider' | 'xenditWebhook'>

export const refundBackoffSeconds = (attempt: number) =>
  Math.min(MAX_BACKOFF_SECONDS, BASE_BACKOFF_SECONDS * 2 ** Math.max(0, attempt - 1))

export function providerRefundReason(reason: string): CreateRefundInput['reason'] {
  if (reason === 'INVOICE_ALREADY_PAID') {
    return 'DUPLICATE'
  }

  const isCancellation =
    reason === 'HOLD_EXPIRED' || reason === 'TENANCY_ENDED' || reason === 'INVOICE_WAIVED'
  if (isCancellation) {
    return 'CANCELLATION'
  }

  return 'OTHERS'
}

export interface RefundDrainResult {
  claimed: number
  submitted: number
  succeeded: number
  retried: number
  failed: number
}

interface ClaimedRefund {
  id: string
  paymentId: string
  referenceId: string
  amount: number
  reason: string
  attempts: number
}

interface ProcessRefundOptions {
  refund: ClaimedRefund
  maxAttempts: number
  now: () => Date
  result: RefundDrainResult
}

function resolveRefundProvider(
  service: RefundService,
  providerKind: string,
): PaymentProvider | null {
  if (providerKind === 'MOCK') {
    return service.mockProvider
  }

  if (service.defaultProvider.kind === providerKind) {
    return service.defaultProvider
  }

  return null
}

function extractRefundErrorCode(error: unknown): string {
  if (error instanceof XenditError) {
    return error.code
  }

  if (error instanceof Error) {
    return error.message.slice(0, MAX_ERROR_CODE_LENGTH)
  }

  return 'UNKNOWN'
}

function recordRefundOutcome(result: RefundDrainResult, outcome: string): void {
  if (outcome === 'SUBMITTED') {
    result.submitted++
  } else if (outcome === 'REFUNDED') {
    result.succeeded++
  } else if (outcome === 'REFUND_FAILED') {
    result.failed++
  }
}

async function failClaimedRefund(
  prisma: PrismaClient,
  options: { refund: ClaimedRefund; code: string; now: () => Date; result: RefundDrainResult },
): Promise<void> {
  const { refund, code, now, result } = options
  const applied = await prisma.$transaction((tx) =>
    applyRefundResult(tx, refund.id, {
      state: 'FAILED',
      providerRefundId: null,
      failureCode: code,
      at: now(),
    }),
  )

  recordRefundOutcome(result, applied.outcome)
  console.error(`[refunds] ${refund.id} failed: ${code}`)
}

async function processClaimedRefund(
  prisma: PrismaClient,
  service: RefundService,
  options: ProcessRefundOptions,
): Promise<void> {
  const { refund, maxAttempts, now, result } = options
  const payment = await prisma.payment.findUnique({
    where: { id: refund.paymentId },
    select: {
      status: true,
      provider: true,
      providerPaymentRequestId: true,
      providerBusinessId: true,
    },
  })
  if (!payment || payment.status !== 'REFUND_PENDING') {
    console.error(`[refunds] ${refund.id} skipped: payment not awaiting refund`)
    return
  }

  if (!payment.providerPaymentRequestId) {
    await failClaimedRefund(prisma, {
      refund,
      code: 'MISSING_PAYMENT_REQUEST_ID',
      now,
      result,
    })
    return
  }

  const provider = resolveRefundProvider(service, payment.provider)
  const shouldIncludeBusinessId =
    Boolean(payment.providerBusinessId) &&
    payment.providerBusinessId !== service.xenditWebhook?.businessId

  try {
    if (!provider) {
      throw new Error('PROVIDER_NOT_CONFIGURED')
    }

    const snapshot = await provider.createRefund({
      referenceId: refund.referenceId,
      providerPaymentRequestId: payment.providerPaymentRequestId,
      providerBusinessId: shouldIncludeBusinessId
        ? (payment.providerBusinessId ?? undefined)
        : undefined,
      amount: refund.amount,
      currency: 'IDR',
      reason: providerRefundReason(refund.reason),
    })
    const applied = await prisma.$transaction((tx) =>
      applyRefundResult(tx, refund.id, {
        state: snapshot.state,
        providerRefundId: snapshot.providerRefundId,
        failureCode: snapshot.state === 'FAILED' ? 'REFUND_FAILED' : null,
        at: now(),
      }),
    )
    recordRefundOutcome(result, applied.outcome)
  } catch (error) {
    const code = extractRefundErrorCode(error)
    if (error instanceof XenditError && IN_FLIGHT_CODES.has(error.code)) {
      const applied = await prisma.$transaction((tx) =>
        applyRefundResult(tx, refund.id, {
          state: 'PENDING',
          providerRefundId: null,
          at: now(),
        }),
      )
      recordRefundOutcome(result, applied.outcome)
      return
    }

    const isRetryable = !(error instanceof XenditError) || error.retryable || error.outcomeUnknown
    if (!isRetryable || refund.attempts >= maxAttempts) {
      const failureCode = isRetryable ? `GAVE_UP_${code}`.slice(0, MAX_ERROR_CODE_LENGTH) : code
      await failClaimedRefund(prisma, { refund, code: failureCode, now, result })
      return
    }

    result.retried++
    console.error(`[refunds] ${refund.id} attempt ${refund.attempts}/${maxAttempts} ${code}`)
    const nextAttemptAt = new Date(
      now().getTime() + refundBackoffSeconds(refund.attempts) * MS_PER_SECOND,
    )
    await prisma.paymentRefund.updateMany({
      where: { id: refund.id, status: 'PENDING' },
      data: { nextAttemptAt, lastError: code },
    })
  }
}

export async function drainPaymentRefunds(
  prisma: PrismaClient,
  service: RefundService,
  options: { batchSize?: number; maxAttempts?: number; now?: () => Date } = {},
): Promise<RefundDrainResult> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const maxAttempts = options.maxAttempts ?? REFUND_MAX_ATTEMPTS
  const now = options.now ?? (() => new Date())
  const claimedRefunds = await prisma.$queryRaw<ClaimedRefund[]>`
    UPDATE "PaymentRefund"
    SET attempts = attempts + 1,
        "nextAttemptAt" = now() + (${REFUND_LEASE_SECONDS}::int * interval '1 second')
    WHERE id IN (
      SELECT id FROM "PaymentRefund"
      WHERE status = 'PENDING'::"PaymentRefundStatus" AND "nextAttemptAt" <= now()
      ORDER BY "nextAttemptAt", id
      LIMIT ${batchSize}::int
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, "paymentId", "referenceId", amount, reason, attempts`

  const result: RefundDrainResult = {
    claimed: claimedRefunds.length,
    submitted: 0,
    succeeded: 0,
    retried: 0,
    failed: 0,
  }

  for (const refund of claimedRefunds) {
    await processClaimedRefund(prisma, service, { refund, maxAttempts, now, result })
  }

  return result
}

export function startRefundWorker(
  prisma: PrismaClient,
  service: RefundService,
  intervalMs = DEFAULT_WORKER_INTERVAL_MS,
): StopWorker {
  const job = heartbeatJob('refunds', intervalMs, () => drainPaymentRefunds(prisma, service))
  return startPeriodic('refunds', intervalMs, job)
}

export function listStuckRefunds(
  prisma: PrismaClient,
  now = new Date(),
  submittedOlderThanMs = DEFAULT_STUCK_SUBMITTED_MS,
) {
  const cutoff = new Date(now.getTime() - submittedOlderThanMs)
  return prisma.paymentRefund.findMany({
    where: {
      OR: [{ status: 'FAILED' }, { status: 'SUBMITTED', submittedAt: { lt: cutoff } }],
    },
    select: {
      id: true,
      paymentId: true,
      referenceId: true,
      providerRefundId: true,
      status: true,
      attempts: true,
      lastError: true,
      amount: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: 'asc' },
  })
}

export async function requeueRefund(
  prisma: PrismaClient,
  refundId: string,
  options: { confirmNotRefunded: boolean; now?: Date },
): Promise<{ referenceId: string }> {
  if (!options.confirmNotRefunded) {
    throw new Error(
      'Confirm in the provider dashboard that no refund exists for this payment (confirmNotRefunded).',
    )
  }

  const now = options.now ?? new Date()
  return prisma.$transaction(async (tx) => {
    const refund = await tx.paymentRefund.findUnique({
      where: { id: refundId },
      include: { payment: { select: { id: true, invoiceId: true, status: true } } },
    })
    if (!refund) {
      throw new Error('Refund not found')
    }

    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${refund.payment.invoiceId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${refund.payment.id} FOR UPDATE`

    const lockedRefund = await tx.paymentRefund.findUniqueOrThrow({
      where: { id: refundId },
      include: { payment: { select: { status: true } } },
    })
    if (lockedRefund.status !== 'FAILED' || lockedRefund.payment.status !== 'REFUND_FAILED') {
      throw new Error('Only a FAILED refund on a REFUND_FAILED payment can be re-queued')
    }

    const referenceId = `refund_${lockedRefund.paymentId}_${now.getTime().toString(36)}`
    await tx.paymentRefund.update({
      where: { id: refundId },
      data: {
        status: 'PENDING',
        referenceId,
        providerRefundId: null,
        attempts: 0,
        nextAttemptAt: now,
        lastError: null,
        failedAt: null,
      },
    })
    await tx.payment.update({
      where: { id: lockedRefund.paymentId },
      data: { status: 'REFUND_PENDING', failureCode: null },
    })

    return { referenceId }
  })
}

export function resolveRefund(
  prisma: PrismaClient,
  refundId: string,
  outcome: 'SUCCEEDED' | 'FAILED',
  now = new Date(),
) {
  return prisma.$transaction((tx) =>
    applyRefundResult(tx, refundId, {
      state: outcome,
      providerRefundId: null,
      failureCode: outcome === 'FAILED' ? 'OPERATOR_MARKED_FAILED' : null,
      at: now,
    }),
  )
}
