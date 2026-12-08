import {
  addMonths,
  daysOverdue,
  deriveRoomStatus,
  formatReceiptNo,
  todayWIB,
} from '@kobo/shared/domain'
import type { RoomStatus } from '@kobo/shared/types'

import type { PrismaClient } from './db/client.ts'
import { isLiveAttempt } from './payment/summary.ts'

export interface BoardRoom {
  id: string
  roomNumber: string
  floor: number
  type: string
  size: string
  bedType: string
  priceMonthly: number
  maxOccupants: number
  pricePerPersonMonthly: number | null
  status: RoomStatus
  tenancyId: string | null
  leaseEndDate: string | null
  leaseEnded: boolean
  tenant: { name: string; phone: string | null; campus: string | null } | null
  invoice: { id: string; dueDate: string; amount: number } | null
  daysOverdue: number
  lastReceipt: { receiptNumber: number; receiptNo: string } | null
  payment: {
    state:
      | 'AWAITING_ONLINE'
      | 'VERIFIED'
      | 'MANUAL'
      | 'REFUND_PENDING'
      | 'REFUNDED'
      | 'NEEDS_REVIEW'
    expiresAt: string | null
  } | null
}

export interface FormerTenantArrear {
  tenancyId: string
  roomNumber: string
  tenantName: string
  amount: number
  oldestDueDate: string
  invoices: { invoiceId: string; periodStart: string; dueDate: string; amount: number }[]
}

export interface BoardSummary {
  counts: Record<RoomStatus, number>
  totalRooms: number
  occupiedRooms: number
  expectedThisMonth: number
  collectedThisMonth: number
  overdueAmount: number
  waitlistCount: number
  leaseEndedCount: number
  formerTenantArrears: FormerTenantArrear[]
  formerTenantArrearsTotal: number
}

const REFUND_VISIBLE_MS = 14 * 86_400_000

const dateOnly = (date: Date) => date.toISOString().slice(0, 10)

export async function loadBoardRooms(
  prisma: PrismaClient,
  kosIds: string[],
  now = new Date(),
): Promise<Map<string, BoardRoom[]>> {
  const rooms = await prisma.room.findMany({
    where: { kosId: { in: kosIds }, archivedAt: null },
    orderBy: [{ floor: 'asc' }, { roomNumber: 'asc' }],
    include: {
      tenancies: {
        where: { status: { in: ['ACTIVE', 'PENDING'] } },
        include: {
          user: { select: { name: true, phone: true, campus: true } },
          invoices: {
            orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
            include: {
              payments: {
                where: {
                  status: {
                    in: [
                      'PAID',
                      'CREATING',
                      'PENDING',
                      'REFUND_PENDING',
                      'REFUNDED',
                      'REFUND_FAILED',
                    ],
                  },
                },
                select: {
                  id: true,
                  provider: true,
                  status: true,
                  expiresAt: true,
                  paidAt: true,
                  receiptNo: true,
                  createdAt: true,
                },
                orderBy: { paidAt: 'desc' },
              },
            },
          },
        },
      },
    },
  })

  const refundSince = new Date(now.getTime() - REFUND_VISIBLE_MS)
  const roomIds = rooms.map((room) => room.id)
  const refundRows = await prisma.payment.findMany({
    where: {
      invoice: { tenancy: { roomId: { in: roomIds } } },
      OR: [
        { status: { in: ['REFUND_PENDING', 'REFUND_FAILED'] } },
        { status: 'REFUNDED', refundedAt: { gte: refundSince } },
      ],
    },
    select: {
      id: true,
      status: true,
      invoice: { select: { tenancy: { select: { roomId: true } } } },
    },
  })

  const refundsByRoom = new Map<string, { status: string }[]>()
  for (const payment of refundRows) {
    const roomId = payment.invoice.tenancy.roomId
    refundsByRoom.set(roomId, [...(refundsByRoom.get(roomId) ?? []), { status: payment.status }])
  }

  const roomsByKos = new Map<string, BoardRoom[]>(kosIds.map((id) => [id, []]))
  const today = todayWIB(now)

  for (const room of rooms) {
    const tenancy = room.tenancies[0] ?? null
    const oldestUnpaid =
      tenancy?.invoices.find((invoice) => invoice.status === 'UNPAID') ?? null
    const status = deriveRoomStatus({
      occupancy: room.occupancy,
      tenancy: tenancy
        ? { status: tenancy.status, expiresAt: tenancy.expiresAt?.toISOString() ?? null }
        : null,
      oldestUnpaidInvoice: oldestUnpaid ? { dueDate: dateOnly(oldestUnpaid.dueDate) } : null,
      now,
    })

    const liveTenancy = tenancy && status !== 'vacant' ? tenancy : null
    const unpaid = liveTenancy?.invoices.find((invoice) => invoice.status === 'UNPAID') ?? null
    const allPayments = liveTenancy
      ? liveTenancy.invoices.flatMap((invoice) => invoice.payments)
      : []
    const receipts = allPayments.filter(
      (payment): payment is typeof payment & { paidAt: Date } =>
        payment.status === 'PAID' && payment.paidAt !== null,
    )
    receipts.sort((first, second) => second.paidAt.getTime() - first.paidAt.getTime())
    const lastPayment = receipts[0]
    const leaseEndDate = liveTenancy
      ? addMonths(todayWIB(liveTenancy.startDate), liveTenancy.durationMonths)
      : null
    const isLeaseEnded =
      liveTenancy?.status === 'ACTIVE' && leaseEndDate !== null && leaseEndDate <= today

    const kosRooms = roomsByKos.get(room.kosId)
    if (!kosRooms) {
      continue
    }

    kosRooms.push({
      id: room.id,
      roomNumber: room.roomNumber,
      floor: room.floor,
      type: room.type,
      size: room.size,
      bedType: room.bedType,
      priceMonthly: room.priceMonthly,
      maxOccupants: room.maxOccupants,
      pricePerPersonMonthly: room.pricePerPersonMonthly,
      status,
      tenancyId: liveTenancy?.id ?? null,
      leaseEndDate,
      leaseEnded: isLeaseEnded,
      tenant: liveTenancy
        ? {
            name: liveTenancy.user.name,
            phone: liveTenancy.user.phone,
            campus: liveTenancy.user.campus,
          }
        : null,
      invoice: unpaid
        ? { id: unpaid.id, dueDate: dateOnly(unpaid.dueDate), amount: unpaid.amount }
        : null,
      daysOverdue: unpaid ? daysOverdue(dateOnly(unpaid.dueDate), now) : 0,
      lastReceipt: lastPayment
        ? {
            receiptNumber: lastPayment.receiptNo,
            receiptNo: formatReceiptNo(lastPayment.receiptNo, lastPayment.paidAt),
          }
        : null,
      payment: boardPayment(
        unpaid?.payments ?? [],
        refundsByRoom.get(room.id) ?? [],
        status === 'paid' ? lastPayment?.provider : undefined,
        now,
      ),
    })
  }

  return roomsByKos
}

export async function loadBoardSummary(
  prisma: PrismaClient,
  kosId: string,
  rooms: BoardRoom[],
  now = new Date(),
): Promise<BoardSummary> {
  const today = todayWIB(now)
  const monthStart = `${today.slice(0, 7)}-01`
  const monthEnd = addMonths(monthStart, 1)
  const todayDate = new Date(`${today}T00:00:00Z`)

  const [monthInvoices, overdue, waitlistCount, formerInvoices] = await Promise.all([
    prisma.invoice.findMany({
      where: {
        dueDate: {
          gte: new Date(`${monthStart}T00:00:00Z`),
          lt: new Date(`${monthEnd}T00:00:00Z`),
        },
        tenancy: { room: { kosId } },
        OR: [{ status: 'PAID' }, { status: 'UNPAID', tenancy: { status: 'ACTIVE' } }],
      },
      select: { amount: true, status: true },
    }),
    prisma.invoice.aggregate({
      _sum: { amount: true },
      where: {
        status: 'UNPAID',
        dueDate: { lt: todayDate },
        tenancy: { status: 'ACTIVE', room: { kosId } },
      },
    }),
    prisma.waitlistEntry.count({ where: { kosId, status: { in: ['WAITING', 'OFFERED'] } } }),
    prisma.invoice.findMany({
      where: {
        status: 'UNPAID',
        dueDate: { lte: todayDate },
        tenancy: { status: 'ENDED', expiresAt: null, room: { kosId } },
      },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        tenancyId: true,
        periodStart: true,
        dueDate: true,
        amount: true,
        tenancy: {
          select: {
            endedAt: true,
            room: { select: { roomNumber: true } },
            user: { select: { name: true } },
          },
        },
      },
    }),
  ])

  const arrearsByTenancy = new Map<string, FormerTenantArrear>()
  for (const invoice of formerInvoices) {
    const due = dateOnly(invoice.dueDate)
    const cutoff = invoice.tenancy.endedAt ? todayWIB(invoice.tenancy.endedAt) : today
    if (due > cutoff) {
      continue
    }

    const item = {
      invoiceId: invoice.id,
      periodStart: dateOnly(invoice.periodStart),
      dueDate: due,
      amount: invoice.amount,
    }
    const existing = arrearsByTenancy.get(invoice.tenancyId)
    if (existing) {
      existing.amount += invoice.amount
      existing.invoices.push(item)
    } else {
      arrearsByTenancy.set(invoice.tenancyId, {
        tenancyId: invoice.tenancyId,
        roomNumber: invoice.tenancy.room.roomNumber,
        tenantName: invoice.tenancy.user.name,
        amount: invoice.amount,
        oldestDueDate: due,
        invoices: [item],
      })
    }
  }

  const formerTenantArrears = [...arrearsByTenancy.values()]
  const formerTenantArrearsTotal = formerTenantArrears.reduce(
    (total, arrear) => total + arrear.amount,
    0,
  )
  const counts: Record<RoomStatus, number> = {
    paid: 0,
    due: 0,
    overdue: 0,
    vacant: 0,
    booking: 0,
  }
  for (const room of rooms) {
    counts[room.status]++
  }

  const paidMonthInvoices = monthInvoices.filter((invoice) => invoice.status === 'PAID')
  const collectedThisMonth = paidMonthInvoices.reduce((total, invoice) => total + invoice.amount, 0)
  const expectedThisMonth = monthInvoices.reduce((total, invoice) => total + invoice.amount, 0)
  const leaseEndedCount = rooms.filter((room) => room.leaseEnded).length

  return {
    counts,
    totalRooms: rooms.length,
    occupiedRooms: rooms.length - counts.vacant,
    expectedThisMonth,
    collectedThisMonth,
    overdueAmount: overdue._sum.amount ?? 0,
    waitlistCount,
    leaseEndedCount,
    formerTenantArrears,
    formerTenantArrearsTotal,
  }
}

type BoardPayment = BoardRoom['payment']

function boardPayment(
  payments: {
    provider: 'XENDIT' | 'MOCK' | 'MANUAL'
    status: string
    expiresAt: Date | null
    createdAt: Date
  }[],
  roomRefunds: { status: string }[],
  lastPaidBy: 'XENDIT' | 'MOCK' | 'MANUAL' | undefined,
  now: Date,
): BoardPayment {
  const live = payments.find((payment) => isLiveAttempt(payment, now))
  if (live) {
    return { state: 'AWAITING_ONLINE', expiresAt: live.expiresAt?.toISOString() ?? null }
  }

  const refunds = [...payments, ...roomRefunds]
  if (refunds.some((payment) => payment.status === 'REFUND_FAILED')) {
    return { state: 'NEEDS_REVIEW', expiresAt: null }
  }
  if (refunds.some((payment) => payment.status === 'REFUND_PENDING')) {
    return { state: 'REFUND_PENDING', expiresAt: null }
  }
  if (refunds.some((payment) => payment.status === 'REFUNDED')) {
    return { state: 'REFUNDED', expiresAt: null }
  }
  if (lastPaidBy === 'XENDIT') {
    return { state: 'VERIFIED', expiresAt: null }
  }
  if (lastPaidBy === 'MANUAL') {
    return { state: 'MANUAL', expiresAt: null }
  }

  return null
}
