import { addMonths, clampDiscount, computeCheckoutTotal, deriveRoomStatus, formatReceiptNo, MIN_FIRST_INVOICE, todayWIB } from '@kobo/shared/domain'
export { clampDiscount, MIN_FIRST_INVOICE }
import type { InvoiceBillingState, RoomStatus } from '@kobo/shared/types'
import type { Prisma } from '../generated/prisma/client.ts'
import { isLiveAttempt, toPaymentSummary } from '../payment/summary.ts'
import type { PaymentSummary } from '../payment/summary.ts'
import { advanceWaitlist, liveOffer, lockKos } from '../waitlist.ts'
import { reviewEditable, reviewEligible } from './review.ts'
import { authedProcedure, router } from './trpc.ts'

export const HOLD_HOURS = 24
export const CONFLICT_MESSAGE = 'Kamar baru saja dibooking orang lain.'
export const OFFERED_ELSEWHERE_MESSAGE = 'Kamar ini sedang ditawarkan ke pengantre lain.'

export interface BookingBreakdown {
  rent: number
  applicationFee: number
  discount: number
  total: number
}

export interface ApprovedTenancyObligation {
  tenancyId: string
  roomId: string
  kosId: string
  expiresAt: string
  startDate: string
  durationMonths: number
  invoiceId: string
  breakdown: BookingBreakdown
}

export interface MyInvoice {
  id: string
  status: 'UNPAID' | 'PAID' | 'WAIVED'
  billingState: InvoiceBillingState
  dueDate: string
  amount: number
  waivedAt: string | null
  waiverReason: string | null
  receiptNo: string | null
  receiptNumber: number | null
  activePayment: PaymentSummary | null
  latestPayment: PaymentSummary | null
  canPay: boolean
}

export interface MyReview {
  id: string
  rating: number
  subRatings: { cleanliness: number | null; wifi: number | null; owner: number | null; quietness: number | null }
  comment: string
  createdAt: string
  editable: boolean
}

export interface MyTenancy {
  id: string
  status: 'PENDING' | 'ACTIVE' | 'ENDED'
  derivedStatus: RoomStatus
  startDate: string
  durationMonths: number
  leaseEndDate: string
  expiresAt: string | null
  endedAt: string | null
  endCause: 'HOLD_LAPSED' | 'CANCELLED_BY_OWNER' | 'MOVED_OUT' | null
  kos: { id: string; name: string; address: string; image: string | null; ownerName: string; ownerPhone: string | null }
  room: { id: string; roomNumber: string; floor: number; type: string; priceMonthly: number }
  invoices: MyInvoice[]
  canReview: boolean
  review: MyReview | null
}

function endCause(t: { status: 'PENDING' | 'ACTIVE' | 'ENDED'; expiresAt: Date | null; endedAt: Date | null }, now: Date): MyTenancy['endCause'] {
  if (t.status === 'ACTIVE') return null
  if (t.status === 'PENDING') return t.expiresAt && t.expiresAt <= now ? 'HOLD_LAPSED' : null
  if (!t.expiresAt) return 'MOVED_OUT'
  return t.endedAt && t.endedAt < t.expiresAt ? 'CANCELLED_BY_OWNER' : 'HOLD_LAPSED'
}

function deriveBillingState(
  inv: { status: 'UNPAID' | 'PAID' | 'WAIVED'; dueDate: string },
  tenancy: { status: 'PENDING' | 'ACTIVE' | 'ENDED'; cause: MyTenancy['endCause']; endedAt: Date | null },
  today: string,
): InvoiceBillingState {
  if (inv.status === 'PAID') return 'PAID'
  if (inv.status === 'WAIVED') return 'WAIVED'
  if (tenancy.cause !== null) {
    if (tenancy.cause !== 'MOVED_OUT') return 'NOT_BILLED'
    const cutoff = tenancy.endedAt ? todayWIB(tenancy.endedAt) : today
    return inv.dueDate <= cutoff ? 'OVERDUE' : 'NOT_BILLED'
  }
  if (tenancy.status === 'ACTIVE' && inv.dueDate < today) return 'OVERDUE'
  return 'OWED'
}

export const OFFERED_ELSEWHERE = Symbol('offered-elsewhere')

const dateOnly = (d: Date) => d.toISOString().slice(0, 10)

export function isRoomTakenError(e: unknown): boolean {
  const err = e as { code?: string; message?: string; meta?: { driverAdapterError?: { cause?: { kind?: string; constraint?: unknown } } } } | null
  if (!err) return false
  if (err.code === 'P2002') return true
  const text = `${err.message ?? ''} ${JSON.stringify(err.meta ?? {})}`
  return text.includes('tenancy_one_active_per_room') || text.includes('23505')
}

interface ApprovedTenancyInput {
  userId: string
  startDate: string
  durationMonths: number
  discountEligible: boolean
  room: {
    id: string
    kosId: string
    priceMonthly: number
    kos: { applicationFee: number; studentDiscountAmount: number }
  }
  now: Date
}

export async function createApprovedTenancyObligation(
  tx: Prisma.TransactionClient,
  input: ApprovedTenancyInput,
): Promise<ApprovedTenancyObligation | typeof OFFERED_ELSEWHERE> {
  const { room, now } = input
  await lockKos(tx, room.kosId)
  const breakdown = computeCheckoutTotal({
    monthlyRent: room.priceMonthly,
    applicationFee: room.kos.applicationFee,
    discountAmount: room.kos.studentDiscountAmount,
    discountEligible: input.discountEligible,
  })
  const dueDate = new Date(`${input.startDate}T00:00:00Z`)

  await tx.tenancy.updateMany({
    where: { roomId: room.id, status: 'PENDING', expiresAt: { lte: now } },
    data: { status: 'ENDED', endedAt: now },
  })
  await advanceWaitlist(tx, room.kosId, now)
  const offer = await tx.waitlistEntry.findFirst({ where: { offeredRoomId: room.id, ...liveOffer(now) }, select: { userId: true } })
  if (offer && offer.userId !== input.userId) return OFFERED_ELSEWHERE

  const tenancy = await tx.tenancy.create({
    data: {
      roomId: room.id,
      userId: input.userId,
      status: 'PENDING',
      startDate: new Date(`${input.startDate}T00:00:00+07:00`),
      durationMonths: input.durationMonths,
      agreedMonthlyRent: breakdown.rent,
      expiresAt: new Date(now.getTime() + HOLD_HOURS * 3600_000),
    },
  })
  const invoice = await tx.invoice.create({
    data: {
      tenancyId: tenancy.id,
      periodStart: dueDate,
      dueDate,
      amount: breakdown.total,
      rentAmount: breakdown.rent,
      discountAmount: breakdown.discount,
      applicationFeeAmount: breakdown.applicationFee,
      ownerReceivableAmount: breakdown.rent - breakdown.discount,
      gatewayFeeBearer: 'PLATFORM',
      status: 'UNPAID',
    },
  })

  const queued = await tx.waitlistEntry.findMany({
    where: { kosId: room.kosId, userId: input.userId, status: { in: ['WAITING', 'OFFERED'] } },
    select: { id: true, status: true, offeredRoomId: true },
  })
  if (queued.length > 0) {
    await tx.waitlistEntry.updateMany({ where: { id: { in: queued.map((q) => q.id) } }, data: { status: 'FULFILLED', resolvedAt: now } })
    if (queued.some((q) => q.status === 'OFFERED' && q.offeredRoomId !== room.id)) await advanceWaitlist(tx, room.kosId, now)
  }

  return {
    tenancyId: tenancy.id,
    roomId: room.id,
    kosId: room.kosId,
    expiresAt: tenancy.expiresAt!.toISOString(),
    startDate: input.startDate,
    durationMonths: input.durationMonths,
    invoiceId: invoice.id,
    breakdown,
  }
}

export const bookingRouter = router({
  mine: authedProcedure.query(async ({ ctx }): Promise<MyTenancy[]> => {
    const now = new Date()
    const rows = await ctx.prisma.tenancy.findMany({
      where: { userId: ctx.user.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      include: {
        room: { include: { kos: { include: { images: { orderBy: { order: 'asc' }, take: 1 }, owner: { include: { user: { select: { name: true, phone: true } } } } } } } },
        invoices: { orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], include: { payments: { orderBy: { createdAt: 'asc' }, include: { refund: { select: { status: true, reason: true } } } } } },
        review: true,
      },
    })
    const today = todayWIB(now)
    return rows.map((t): MyTenancy => {
      const oldestUnpaid = t.invoices.find((i) => i.status === 'UNPAID')
      const live = t.status === 'PENDING' && t.expiresAt !== null && t.expiresAt.getTime() > now.getTime()
      const cause = endCause(t, now)
      const img = t.room.kos.images[0]
      return {
        id: t.id,
        status: t.status,
        derivedStatus: deriveRoomStatus({
          occupancy: t.room.occupancy,
          tenancy: { status: t.status, expiresAt: t.expiresAt?.toISOString() ?? null },
          oldestUnpaidInvoice: oldestUnpaid ? { dueDate: dateOnly(oldestUnpaid.dueDate) } : null,
          now,
        }),
        startDate: todayWIB(t.startDate),
        durationMonths: t.durationMonths,
        leaseEndDate: addMonths(todayWIB(t.startDate), t.durationMonths),
        expiresAt: t.expiresAt?.toISOString() ?? null,
        endedAt: t.endedAt?.toISOString() ?? null,
        endCause: cause,
        kos: {
          id: t.room.kos.id,
          name: t.room.kos.name,
          address: t.room.kos.address,
          image: img ? (img.url ?? ctx.storage.publicUrl(img.key!)) : null,
          ownerName: t.room.kos.owner.user.name,
          ownerPhone: t.room.kos.owner.user.phone,
        },
        room: { id: t.room.id, roomNumber: t.room.roomNumber, floor: t.room.floor, type: t.room.type, priceMonthly: t.agreedMonthlyRent ?? t.room.priceMonthly },
        invoices: t.invoices.map((i) => {
          const paid = i.payments.find((p) => p.status === 'PAID')
          const active = i.payments.find((p) => isLiveAttempt(p, now))
          const latest = i.payments.at(-1)
          const due = dateOnly(i.dueDate)
          return {
            id: i.id,
            status: i.status,
            billingState: deriveBillingState({ status: i.status, dueDate: due }, { status: t.status, cause, endedAt: t.endedAt }, today),
            dueDate: due,
            amount: i.amount,
            waivedAt: i.waivedAt?.toISOString() ?? null,
            waiverReason: i.waiverReason,
            receiptNo: paid?.paidAt ? formatReceiptNo(paid.receiptNo, paid.paidAt) : null,
            receiptNumber: paid ? paid.receiptNo : null,
            activePayment: active ? toPaymentSummary(active, now) : null,
            latestPayment: latest ? toPaymentSummary(latest, now) : null,
            canPay: i.status === 'UNPAID' && !active && (t.status === 'ACTIVE' || live),
          }
        }),
        canReview: !t.review && reviewEligible(t),
        review: t.review
          ? {
              id: t.review.id,
              rating: t.review.rating,
              subRatings: { cleanliness: t.review.cleanliness, wifi: t.review.wifi, owner: t.review.ownerRating, quietness: t.review.quietness },
              comment: t.review.comment,
              createdAt: t.review.createdAt.toISOString(),
              editable: reviewEditable(t.review.createdAt, now),
            }
          : null,
      }
    })
  }),
})
