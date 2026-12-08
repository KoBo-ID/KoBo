import type { PrismaClient } from '../db/client.ts'
import type { Prisma } from '../generated/prisma/client.ts'
import { settleInvoice } from '../payments.ts'
import { liveOffer, lockKos } from '../waitlist.ts'
import type { NormalizedPaymentEvent } from './provider.ts'

type Tx = Prisma.TransactionClient

const UNSETTLED_STATUSES = new Set(['CREATING', 'PENDING', 'EXPIRED', 'FAILED'])
const REFUNDABLE_PAYMENT_STATUSES = ['REFUND_PENDING', 'REFUND_FAILED', 'REFUNDED']
const MAX_FAILURE_CODE_LENGTH = 64

export type SettlementOutcome =
  | 'SETTLED'
  | 'DUPLICATE'
  | 'REFUND_QUEUED'
  | 'REFUNDED'
  | 'REFUND_FAILED'
  | 'EXPIRED'
  | 'IGNORED'
  | 'REJECTED'
  | 'UNMATCHED'

export interface SettlementResult {
  outcome: SettlementOutcome
  paymentId: string | null
  reason?: string
}

export interface SettlementOptions {
  provider: 'MOCK' | 'XENDIT'
  expectedBusinessId: string
  now?: Date
}

export interface RefundResultInput {
  state: 'PENDING' | 'SUCCEEDED' | 'FAILED'
  providerRefundId: string | null
  failureCode?: string | null
  at: Date
}

export interface RefundApplyResult {
  outcome: 'SUBMITTED' | 'REFUNDED' | 'REFUND_FAILED' | 'DUPLICATE' | 'REJECTED'
  reason?: string
}

interface RefundReasonInput {
  invoiceStatus: string
  tenancy: { status: string; expiresAt: Date | null; roomId: string }
  isFirstInvoice: boolean
  occurredAt: Date
  now: Date
}

function rejectPayment(paymentId: string, reason: string): SettlementResult {
  return { outcome: 'REJECTED', paymentId, reason }
}

async function resolveRefundReason(tx: Tx, input: RefundReasonInput): Promise<string | null> {
  const { invoiceStatus, tenancy, isFirstInvoice, occurredAt, now } = input
  if (invoiceStatus === 'PAID') {
    return 'INVOICE_ALREADY_PAID'
  }

  if (invoiceStatus === 'WAIVED') {
    return 'INVOICE_WAIVED'
  }

  if (tenancy.status === 'ENDED') {
    return 'TENANCY_ENDED'
  }

  if (tenancy.status !== 'PENDING') {
    return null
  }

  let isHoldLive = tenancy.expiresAt !== null && tenancy.expiresAt > now
  if (!isHoldLive && tenancy.expiresAt && occurredAt <= tenancy.expiresAt) {
    const liveOfferCount = await tx.waitlistEntry.count({
      where: { offeredRoomId: tenancy.roomId, ...liveOffer(now) },
    })
    isHoldLive = liveOfferCount === 0
  }

  if (!isFirstInvoice || !isHoldLive) {
    return 'HOLD_EXPIRED'
  }

  return null
}

export async function applyPaymentEvent(
  tx: Tx,
  options: SettlementOptions,
  event: NormalizedPaymentEvent,
): Promise<SettlementResult> {
  const now = options.now ?? new Date()
  if (event.kind === 'REFUND_SUCCEEDED' || event.kind === 'REFUND_FAILED') {
    return applyRefundEvent(tx, options, event)
  }

  const paymentLookup = await tx.payment.findUnique({
    where: { id: event.referenceId },
    select: {
      invoiceId: true,
      invoice: { select: { tenancy: { select: { room: { select: { kosId: true } } } } } },
    },
  })
  if (!paymentLookup) {
    return { outcome: 'UNMATCHED', paymentId: null }
  }

  if (event.kind === 'SESSION_COMPLETED') {
    await lockKos(tx, paymentLookup.invoice.tenancy.room.kosId)
  }

  await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${paymentLookup.invoiceId} FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${event.referenceId} FOR UPDATE`

  const payment = await tx.payment.findUniqueOrThrow({ where: { id: event.referenceId } })
  if (payment.provider !== options.provider) {
    return rejectPayment(payment.id, 'PROVIDER_MISMATCH')
  }

  const expectedBusinessId = payment.providerBusinessId ?? options.expectedBusinessId
  if (event.providerBusinessId !== expectedBusinessId) {
    return rejectPayment(payment.id, 'BUSINESS_MISMATCH')
  }

  if (payment.providerSessionId && payment.providerSessionId !== event.providerSessionId) {
    return rejectPayment(payment.id, 'SESSION_MISMATCH')
  }

  if (event.kind === 'SESSION_EXPIRED') {
    const expiredResult = await tx.payment.updateMany({
      where: { id: payment.id, status: { in: ['CREATING', 'PENDING'] } },
      data: { status: 'EXPIRED' },
    })
    return { outcome: expiredResult.count ? 'EXPIRED' : 'IGNORED', paymentId: payment.id }
  }

  if (event.currency !== 'IDR') {
    return rejectPayment(payment.id, 'CURRENCY_MISMATCH')
  }

  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id: payment.invoiceId },
    include: { tenancy: { select: { id: true } } },
  })
  if (event.amount !== payment.amount || event.amount !== invoice.amount) {
    return rejectPayment(payment.id, 'AMOUNT_MISMATCH')
  }

  if (!UNSETTLED_STATUSES.has(payment.status)) {
    return { outcome: 'DUPLICATE', paymentId: payment.id }
  }

  await tx.$queryRaw`SELECT id FROM "Tenancy" WHERE id = ${invoice.tenancy.id} FOR UPDATE`
  const tenancy = await tx.tenancy.findUniqueOrThrow({
    where: { id: invoice.tenancy.id },
    include: {
      invoices: {
        select: { id: true },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        take: 1,
      },
    },
  })

  const refundReason = await resolveRefundReason(tx, {
    invoiceStatus: invoice.status,
    tenancy,
    isFirstInvoice: tenancy.invoices[0]?.id === invoice.id,
    occurredAt: event.occurredAt,
    now,
  })
  const receivedData = {
    providerSessionId: payment.providerSessionId ?? event.providerSessionId,
    providerPaymentRequestId: event.providerPaymentRequestId,
    providerPaymentId: event.providerPaymentId,
    providerBusinessId: payment.providerBusinessId ?? event.providerBusinessId,
    paidAt: event.occurredAt,
  }

  if (refundReason) {
    await tx.payment.update({
      where: { id: payment.id },
      data: { ...receivedData, status: 'REFUND_PENDING' },
    })
    await tx.paymentRefund.create({
      data: {
        paymentId: payment.id,
        referenceId: `refund_${payment.id}`,
        amount: payment.amount,
        reason: refundReason,
      },
    })
    return { outcome: 'REFUND_QUEUED', paymentId: payment.id, reason: refundReason }
  }

  await tx.payment.update({
    where: { id: payment.id },
    data: { ...receivedData, status: 'PAID' },
  })
  await settleInvoice(tx, invoice.id, payment.id)

  return { outcome: 'SETTLED', paymentId: payment.id }
}

export const applyPaymentEventTx = (
  prisma: PrismaClient,
  options: SettlementOptions,
  event: NormalizedPaymentEvent,
) => prisma.$transaction((tx) => applyPaymentEvent(tx, options, event))

export async function applyRefundResult(
  tx: Tx,
  refundId: string,
  input: RefundResultInput,
): Promise<RefundApplyResult> {
  const refundLookup = await tx.paymentRefund.findUnique({
    where: { id: refundId },
    select: { payment: { select: { id: true, invoiceId: true } } },
  })
  if (!refundLookup) {
    return { outcome: 'REJECTED', reason: 'REFUND_NOT_FOUND' }
  }

  await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${refundLookup.payment.invoiceId} FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${refundLookup.payment.id} FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM "PaymentRefund" WHERE id = ${refundId} FOR UPDATE`

  const refund = await tx.paymentRefund.findUniqueOrThrow({
    where: { id: refundId },
    include: { payment: { select: { status: true } } },
  })
  if (!REFUNDABLE_PAYMENT_STATUSES.includes(refund.payment.status)) {
    return { outcome: 'REJECTED', reason: 'PAYMENT_NOT_REFUNDING' }
  }

  const isRefundIdMismatch =
    Boolean(refund.providerRefundId) &&
    Boolean(input.providerRefundId) &&
    refund.providerRefundId !== input.providerRefundId
  if (isRefundIdMismatch) {
    return { outcome: 'REJECTED', reason: 'REFUND_ID_MISMATCH' }
  }

  const providerRefundId = refund.providerRefundId ?? input.providerRefundId
  if (input.state === 'PENDING') {
    if (refund.status !== 'PENDING') {
      return { outcome: 'DUPLICATE' }
    }

    await tx.paymentRefund.update({
      where: { id: refundId },
      data: {
        status: 'SUBMITTED',
        providerRefundId,
        submittedAt: input.at,
        lastError: null,
      },
    })
    return { outcome: 'SUBMITTED' }
  }

  if (input.state === 'SUCCEEDED') {
    if (refund.status === 'SUCCEEDED') {
      return { outcome: 'DUPLICATE' }
    }

    await tx.paymentRefund.update({
      where: { id: refundId },
      data: {
        status: 'SUCCEEDED',
        providerRefundId,
        succeededAt: input.at,
        lastError: null,
      },
    })
    await tx.payment.update({
      where: { id: refund.paymentId },
      data: { status: 'REFUNDED', refundedAt: input.at, failureCode: null },
    })
    return { outcome: 'REFUNDED' }
  }

  if (refund.status === 'SUCCEEDED') {
    return { outcome: 'REJECTED', reason: 'REFUND_ALREADY_SUCCEEDED' }
  }

  if (refund.status === 'FAILED') {
    return { outcome: 'DUPLICATE' }
  }

  const failureCode = input.failureCode ?? 'REFUND_FAILED'
  await tx.paymentRefund.update({
    where: { id: refundId },
    data: {
      status: 'FAILED',
      providerRefundId,
      failedAt: input.at,
      lastError: failureCode,
    },
  })
  await tx.payment.update({
    where: { id: refund.paymentId },
    data: { status: 'REFUND_FAILED', failureCode },
  })

  return { outcome: 'REFUND_FAILED', reason: failureCode }
}

function sanitizeRefundFailureCode(failureCode: string | null): string {
  const cleaned = failureCode?.replace(/[^A-Z0-9_]/gi, '').slice(0, MAX_FAILURE_CODE_LENGTH)
  return cleaned || 'REFUND_FAILED'
}

async function applyRefundEvent(
  tx: Tx,
  options: SettlementOptions,
  event: Extract<NormalizedPaymentEvent, { kind: 'REFUND_SUCCEEDED' | 'REFUND_FAILED' }>,
): Promise<SettlementResult> {
  const matchedRefund =
    (await tx.paymentRefund.findUnique({
      where: { referenceId: event.referenceId },
      select: { id: true },
    })) ??
    (await tx.paymentRefund.findUnique({
      where: { providerRefundId: event.providerRefundId },
      select: { id: true },
    })) ??
    (await findOriginalRefundReference(tx, event.referenceId))
  if (!matchedRefund) {
    return { outcome: 'UNMATCHED', paymentId: null }
  }

  const refund = await tx.paymentRefund.findUniqueOrThrow({
    where: { id: matchedRefund.id },
    include: { payment: true },
  })
  const { payment } = refund
  if (payment.provider !== options.provider) {
    return rejectPayment(payment.id, 'PROVIDER_MISMATCH')
  }

  const expectedBusinessId = payment.providerBusinessId ?? options.expectedBusinessId
  if (event.providerBusinessId !== expectedBusinessId) {
    return rejectPayment(payment.id, 'BUSINESS_MISMATCH')
  }

  if (event.currency !== 'IDR') {
    return rejectPayment(payment.id, 'CURRENCY_MISMATCH')
  }

  if (event.amount !== refund.amount) {
    return rejectPayment(payment.id, 'AMOUNT_MISMATCH')
  }

  if (payment.providerPaymentRequestId !== event.providerPaymentRequestId) {
    return rejectPayment(payment.id, 'PAYMENT_REQUEST_MISMATCH')
  }

  const refundResult = await applyRefundResult(tx, refund.id, {
    state: event.kind === 'REFUND_SUCCEEDED' ? 'SUCCEEDED' : 'FAILED',
    providerRefundId: event.providerRefundId,
    failureCode:
      event.kind === 'REFUND_FAILED' ? sanitizeRefundFailureCode(event.failureCode) : null,
    at: event.occurredAt,
  })
  if (refundResult.outcome === 'REJECTED') {
    return rejectPayment(payment.id, refundResult.reason ?? 'REJECTED')
  }

  if (refundResult.outcome === 'DUPLICATE') {
    return { outcome: 'DUPLICATE', paymentId: payment.id }
  }

  return {
    outcome: refundResult.outcome === 'REFUNDED' ? 'REFUNDED' : 'REFUND_FAILED',
    paymentId: payment.id,
    reason: refundResult.reason,
  }
}

async function findOriginalRefundReference(
  tx: Tx,
  referenceId: string,
): Promise<{ id: string } | null> {
  const match = /^refund_([A-Za-z0-9]+)$/.exec(referenceId)
  if (!match) {
    return null
  }

  return tx.paymentRefund.findUnique({ where: { paymentId: match[1] }, select: { id: true } })
}
