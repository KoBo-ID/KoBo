import {
  addMonths,
  clampDiscount,
  computeCheckoutTotal,
  deriveRoomStatus,
  formatReceiptNo,
  MIN_FIRST_INVOICE,
  todayWIB,
} from '@kobo/shared/domain'
import type { InvoiceBillingState, RoomStatus } from '@kobo/shared/types'

import type { PrismaClient } from '../db/client.ts'
import type { Prisma } from '../generated/prisma/client.ts'
import { isLiveAttempt, toPaymentSummary } from '../payment/summary.ts'
import type { PaymentSummary } from '../payment/summary.ts'
import type { Storage } from '../storage.ts'
import { advanceWaitlist, liveOffer, lockKos } from '../waitlist.ts'
import { reviewEditable, reviewEligible } from './review.ts'
import { authedProcedure, router } from './trpc.ts'

export { clampDiscount, MIN_FIRST_INVOICE }

export const HOLD_HOURS = 24
const MS_PER_HOUR = 3600_000
const DATE_ONLY_LENGTH = 10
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
  subRatings: {
    cleanliness: number | null
    wifi: number | null
    owner: number | null
    quietness: number | null
  }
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
  kos: {
    id: string
    name: string
    address: string
    image: string | null
    ownerName: string
    ownerPhone: string | null
  }
  room: { id: string; roomNumber: string; floor: number; type: string; priceMonthly: number }
  invoices: MyInvoice[]
  canReview: boolean
  review: MyReview | null
}

function endCause(
  tenancy: {
    status: 'PENDING' | 'ACTIVE' | 'ENDED'
    expiresAt: Date | null
    endedAt: Date | null
  },
  now: Date,
): MyTenancy['endCause'] {
  if (tenancy.status === 'ACTIVE') {
    return null
  }
  if (tenancy.status === 'PENDING') {
    return tenancy.expiresAt && tenancy.expiresAt <= now ? 'HOLD_LAPSED' : null
  }
  if (!tenancy.expiresAt) {
    return 'MOVED_OUT'
  }
  return tenancy.endedAt && tenancy.endedAt < tenancy.expiresAt
    ? 'CANCELLED_BY_OWNER'
    : 'HOLD_LAPSED'
}

function deriveBillingState(
  invoice: { status: 'UNPAID' | 'PAID' | 'WAIVED'; dueDate: string },
  tenancy: {
    status: 'PENDING' | 'ACTIVE' | 'ENDED'
    cause: MyTenancy['endCause']
    endedAt: Date | null
  },
  today: string,
): InvoiceBillingState {
  if (invoice.status === 'PAID') {
    return 'PAID'
  }
  if (invoice.status === 'WAIVED') {
    return 'WAIVED'
  }
  if (tenancy.cause !== null) {
    if (tenancy.cause !== 'MOVED_OUT') {
      return 'NOT_BILLED'
    }
    const cutoff = tenancy.endedAt ? todayWIB(tenancy.endedAt) : today
    return invoice.dueDate <= cutoff ? 'OVERDUE' : 'NOT_BILLED'
  }
  if (tenancy.status === 'ACTIVE' && invoice.dueDate < today) {
    return 'OVERDUE'
  }
  return 'OWED'
}

export const OFFERED_ELSEWHERE = Symbol('offered-elsewhere')

const dateOnly = (date: Date) => date.toISOString().slice(0, DATE_ONLY_LENGTH)

function resolveImageUrl(
  image: { url: string | null; key: string | null } | undefined,
  storage: Storage,
): string | null {
  if (!image) {
    return null
  }
  if (image.url) {
    return image.url
  }

  return image.key ? storage.publicUrl(image.key) : null
}

export function isRoomTakenError(error: unknown): boolean {
  const failure = error as {
    code?: string
    message?: string
    meta?: { driverAdapterError?: { cause?: { kind?: string; constraint?: unknown } } }
  } | null
  if (!failure) {
    return false
  }
  if (failure.code === 'P2002') {
    return true
  }
  const text = `${failure.message ?? ''} ${JSON.stringify(failure.meta ?? {})}`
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
  const offer = await tx.waitlistEntry.findFirst({
    where: { offeredRoomId: room.id, ...liveOffer(now) },
    select: { userId: true },
  })
  if (offer && offer.userId !== input.userId) {
    return OFFERED_ELSEWHERE
  }

  const expiresAt = new Date(now.getTime() + HOLD_HOURS * MS_PER_HOUR)
  const tenancy = await tx.tenancy.create({
    data: {
      roomId: room.id,
      userId: input.userId,
      status: 'PENDING',
      startDate: new Date(`${input.startDate}T00:00:00+07:00`),
      durationMonths: input.durationMonths,
      agreedMonthlyRent: breakdown.rent,
      expiresAt,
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
    const queuedIds = queued.map((entry) => entry.id)
    await tx.waitlistEntry.updateMany({
      where: { id: { in: queuedIds } },
      data: { status: 'FULFILLED', resolvedAt: now },
    })
    const hasOfferElsewhere = queued.some(
      (entry) => entry.status === 'OFFERED' && entry.offeredRoomId !== room.id,
    )
    if (hasOfferElsewhere) {
      await advanceWaitlist(tx, room.kosId, now)
    }
  }

  return {
    tenancyId: tenancy.id,
    roomId: room.id,
    kosId: room.kosId,
    expiresAt: expiresAt.toISOString(),
    startDate: input.startDate,
    durationMonths: input.durationMonths,
    invoiceId: invoice.id,
    breakdown,
  }
}

interface InvoiceContext {
  now: Date
  today: string
  tenancyStatus: MyTenancy['status']
  cause: MyTenancy['endCause']
  endedAt: Date | null
  isHoldLive: boolean
}

type InvoiceRow = Awaited<ReturnType<typeof loadTenancies>>[number]['invoices'][number]

function toMyInvoice(invoice: InvoiceRow, context: InvoiceContext): MyInvoice {
  const { now } = context
  const paid = invoice.payments.find((payment) => payment.status === 'PAID')
  const active = invoice.payments.find((payment) => isLiveAttempt(payment, now))
  const latest = invoice.payments.at(-1)
  const due = dateOnly(invoice.dueDate)
  const billingState = deriveBillingState(
    { status: invoice.status, dueDate: due },
    { status: context.tenancyStatus, cause: context.cause, endedAt: context.endedAt },
    context.today,
  )
  return {
    id: invoice.id,
    status: invoice.status,
    billingState,
    dueDate: due,
    amount: invoice.amount,
    waivedAt: invoice.waivedAt?.toISOString() ?? null,
    waiverReason: invoice.waiverReason,
    receiptNo: paid?.paidAt ? formatReceiptNo(paid.receiptNo, paid.paidAt) : null,
    receiptNumber: paid ? paid.receiptNo : null,
    activePayment: active ? toPaymentSummary(active, now) : null,
    latestPayment: latest ? toPaymentSummary(latest, now) : null,
    canPay:
      invoice.status === 'UNPAID' &&
      !active &&
      (context.tenancyStatus === 'ACTIVE' || context.isHoldLive),
  }
}

function loadTenancies(prisma: PrismaClient, userId: string) {
  return prisma.tenancy.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    include: {
      room: {
        include: {
          kos: {
            include: {
              images: { orderBy: { order: 'asc' }, take: 1 },
              owner: { include: { user: { select: { name: true, phone: true } } } },
            },
          },
        },
      },
      invoices: {
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        include: {
          payments: {
            orderBy: { createdAt: 'asc' },
            include: { refund: { select: { status: true, reason: true } } },
          },
        },
      },
      review: true,
    },
  })
}

export const bookingRouter = router({
  mine: authedProcedure.query(async ({ ctx }): Promise<MyTenancy[]> => {
    const now = new Date()
    const rows = await loadTenancies(ctx.prisma, ctx.user.id)
    const today = todayWIB(now)
    return rows.map((tenancy): MyTenancy => {
      const oldestUnpaid = tenancy.invoices.find((invoice) => invoice.status === 'UNPAID')
      const isHoldLive =
        tenancy.status === 'PENDING' &&
        tenancy.expiresAt !== null &&
        tenancy.expiresAt.getTime() > now.getTime()
      const cause = endCause(tenancy, now)
      const image = tenancy.room.kos.images[0]
      const invoiceContext: InvoiceContext = {
        now,
        today,
        tenancyStatus: tenancy.status,
        cause,
        endedAt: tenancy.endedAt,
        isHoldLive,
      }
      return {
        id: tenancy.id,
        status: tenancy.status,
        derivedStatus: deriveRoomStatus({
          occupancy: tenancy.room.occupancy,
          tenancy: { status: tenancy.status, expiresAt: tenancy.expiresAt?.toISOString() ?? null },
          oldestUnpaidInvoice: oldestUnpaid ? { dueDate: dateOnly(oldestUnpaid.dueDate) } : null,
          now,
        }),
        startDate: todayWIB(tenancy.startDate),
        durationMonths: tenancy.durationMonths,
        leaseEndDate: addMonths(todayWIB(tenancy.startDate), tenancy.durationMonths),
        expiresAt: tenancy.expiresAt?.toISOString() ?? null,
        endedAt: tenancy.endedAt?.toISOString() ?? null,
        endCause: cause,
        kos: {
          id: tenancy.room.kos.id,
          name: tenancy.room.kos.name,
          address: tenancy.room.kos.address,
          image: resolveImageUrl(image, ctx.storage),
          ownerName: tenancy.room.kos.owner.user.name,
          ownerPhone: tenancy.room.kos.owner.user.phone,
        },
        room: {
          id: tenancy.room.id,
          roomNumber: tenancy.room.roomNumber,
          floor: tenancy.room.floor,
          type: tenancy.room.type,
          priceMonthly: tenancy.agreedMonthlyRent ?? tenancy.room.priceMonthly,
        },
        invoices: tenancy.invoices.map((invoice) => toMyInvoice(invoice, invoiceContext)),
        canReview: !tenancy.review && reviewEligible(tenancy),
        review: tenancy.review
          ? {
              id: tenancy.review.id,
              rating: tenancy.review.rating,
              subRatings: {
                cleanliness: tenancy.review.cleanliness,
                wifi: tenancy.review.wifi,
                owner: tenancy.review.ownerRating,
                quietness: tenancy.review.quietness,
              },
              comment: tenancy.review.comment,
              createdAt: tenancy.review.createdAt.toISOString(),
              editable: reviewEditable(tenancy.review.createdAt, now),
            }
          : null,
      }
    })
  }),
})
