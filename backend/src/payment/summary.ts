import { formatReceiptNo } from '@kobo/shared/domain'

export const CREATING_STALE_MS = 2 * 60 * 1000

export interface PaymentSummary {
  id: string
  provider: 'XENDIT' | 'MOCK' | 'MANUAL'
  status:
    | 'CREATING'
    | 'PENDING'
    | 'PAID'
    | 'FAILED'
    | 'EXPIRED'
    | 'REFUND_PENDING'
    | 'REFUNDED'
    | 'REFUND_FAILED'
  checkoutUrl: string | null
  expiresAt: string | null
  paidAt: string | null
  receiptNumber: number | null
  receiptNo: string | null
  refundReason: string | null
}

export interface PaymentRow {
  id: string
  provider: PaymentSummary['provider']
  status: PaymentSummary['status']
  checkoutUrl: string | null
  expiresAt: Date | null
  paidAt: Date | null
  receiptNo: number
  createdAt?: Date | null
  refund?: { status?: string; reason?: string } | null
}

export const isStaleCreating = (
  payment: { provider: string; status: string; createdAt?: Date | null },
  now: Date,
) =>
  payment.provider !== 'MANUAL' &&
  payment.status === 'CREATING' &&
  Boolean(payment.createdAt) &&
  now.getTime() - (payment.createdAt?.getTime() ?? 0) >= CREATING_STALE_MS

export const isLiveAttempt = (
  payment: { provider: string; status: string; expiresAt: Date | null; createdAt?: Date | null },
  now: Date,
) =>
  payment.provider !== 'MANUAL' &&
  (payment.status === 'CREATING' || payment.status === 'PENDING') &&
  (!payment.expiresAt || payment.expiresAt > now) &&
  !isStaleCreating(payment, now)

function resolveSummaryStatus(
  status: PaymentSummary['status'],
  isStale: boolean,
  isExpired: boolean,
): PaymentSummary['status'] {
  if (isStale) {
    return 'FAILED'
  }

  if (isExpired) {
    return 'EXPIRED'
  }

  return status
}

export function toPaymentSummary(payment: PaymentRow, now: Date): PaymentSummary {
  const isStale = isStaleCreating(payment, now)
  const isPendingOnline =
    payment.provider !== 'MANUAL' &&
    (payment.status === 'PENDING' || payment.status === 'CREATING')
  const isExpired =
    !isStale &&
    isPendingOnline &&
    payment.expiresAt !== null &&
    payment.expiresAt <= now
  const paidAt = payment.status === 'PAID' ? payment.paidAt : null
  const shouldShowCheckoutUrl =
    payment.provider === 'XENDIT' &&
    payment.status === 'PENDING' &&
    payment.expiresAt !== null &&
    payment.expiresAt > now &&
    Boolean(payment.checkoutUrl?.startsWith('https://'))

  return {
    id: payment.id,
    provider: payment.provider,
    status: resolveSummaryStatus(payment.status, isStale, isExpired),
    checkoutUrl: shouldShowCheckoutUrl ? payment.checkoutUrl : null,
    expiresAt: payment.expiresAt?.toISOString() ?? null,
    paidAt: payment.paidAt?.toISOString() ?? null,
    receiptNumber: paidAt ? payment.receiptNo : null,
    receiptNo: paidAt ? formatReceiptNo(payment.receiptNo, paidAt) : null,
    refundReason: payment.refund?.reason ?? null,
  }
}
