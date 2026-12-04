import { formatReceiptNo } from '@kobo/shared/domain'

export interface PaymentSummary {
  id: string
  provider: 'XENDIT' | 'MOCK' | 'MANUAL'
  status: 'CREATING' | 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REFUND_PENDING' | 'REFUNDED' | 'REFUND_FAILED'
  checkoutUrl: string | null
  expiresAt: string | null
  paidAt: string | null
  receiptNumber: number | null
  receiptNo: string | null
  refundReason: string | null
}

export const CREATING_STALE_MS = 2 * 60 * 1000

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

export const isStaleCreating = (p: { provider: string; status: string; createdAt?: Date | null }, now: Date) =>
  p.provider !== 'MANUAL' && p.status === 'CREATING' && !!p.createdAt && now.getTime() - p.createdAt.getTime() >= CREATING_STALE_MS

export const isLiveAttempt = (p: { provider: string; status: string; expiresAt: Date | null; createdAt?: Date | null }, now: Date) =>
  p.provider !== 'MANUAL' && (p.status === 'CREATING' || p.status === 'PENDING') && (!p.expiresAt || p.expiresAt > now) && !isStaleCreating(p, now)

export function toPaymentSummary(p: PaymentRow, now: Date): PaymentSummary {
  const staleCreating = isStaleCreating(p, now)
  const expired = !staleCreating && p.provider !== 'MANUAL' && (p.status === 'PENDING' || p.status === 'CREATING') && !!p.expiresAt && p.expiresAt <= now
  const paid = p.status === 'PAID' && p.paidAt
  const showUrl = p.provider === 'XENDIT' && p.status === 'PENDING' && !!p.expiresAt && p.expiresAt > now && !!p.checkoutUrl?.startsWith('https://')
  return {
    id: p.id,
    provider: p.provider,
    status: staleCreating ? 'FAILED' : expired ? 'EXPIRED' : p.status,
    checkoutUrl: showUrl ? p.checkoutUrl : null,
    expiresAt: p.expiresAt?.toISOString() ?? null,
    paidAt: p.paidAt?.toISOString() ?? null,
    receiptNumber: paid ? p.receiptNo : null,
    receiptNo: paid ? formatReceiptNo(p.receiptNo, p.paidAt!) : null,
    refundReason: p.refund?.reason ?? null,
  }
}
