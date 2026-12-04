import { addMonths, daysOverdue, deriveRoomStatus, formatReceiptNo, todayWIB } from '@kobo/shared/domain'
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
  payment: { state: 'AWAITING_ONLINE' | 'VERIFIED' | 'MANUAL' | 'REFUND_PENDING' | 'REFUNDED' | 'NEEDS_REVIEW'; expiresAt: string | null } | null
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

const dateOnly = (d: Date) => d.toISOString().slice(0, 10)

export async function loadBoardRooms(prisma: PrismaClient, kosIds: string[], now = new Date()): Promise<Map<string, BoardRoom[]>> {
  const rooms = await prisma.room.findMany({
    where: { kosId: { in: kosIds }, archivedAt: null },
    orderBy: [{ floor: 'asc' }, { roomNumber: 'asc' }],
    include: {
      tenancies: {
        where: { status: { in: ['ACTIVE', 'PENDING'] } },
        include: {
          user: { select: { name: true, phone: true, campus: true } },
          invoices: { orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], include: {
              payments: {
                where: { status: { in: ['PAID', 'CREATING', 'PENDING', 'REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED'] } },
                select: { id: true, provider: true, status: true, expiresAt: true, paidAt: true, receiptNo: true, createdAt: true },
                orderBy: { paidAt: 'desc' },
              },
            },
          },
        },
      },
    },
  })
  const refundSince = new Date(now.getTime() - REFUND_VISIBLE_MS)
  const refundRows = await prisma.payment.findMany({
    where: {
      invoice: { tenancy: { roomId: { in: rooms.map((r) => r.id) } } },
      OR: [{ status: { in: ['REFUND_PENDING', 'REFUND_FAILED'] } }, { status: 'REFUNDED', refundedAt: { gte: refundSince } }],
    },
    select: { id: true, status: true, invoice: { select: { tenancy: { select: { roomId: true } } } } },
  })
  const refundsByRoom = new Map<string, { status: string }[]>()
  for (const p of refundRows) {
    const rid = p.invoice.tenancy.roomId
    refundsByRoom.set(rid, [...(refundsByRoom.get(rid) ?? []), { status: p.status }])
  }
  const out = new Map<string, BoardRoom[]>(kosIds.map((id) => [id, []]))
  for (const r of rooms) {
    const t = r.tenancies[0] ?? null
    const status = deriveRoomStatus({
      occupancy: r.occupancy,
      tenancy: t ? { status: t.status, expiresAt: t.expiresAt?.toISOString() ?? null } : null,
      oldestUnpaidInvoice: t?.invoices.find((i) => i.status === 'UNPAID') ? { dueDate: dateOnly(t.invoices.find((i) => i.status === 'UNPAID')!.dueDate) } : null,
      now,
    })
    const live = t && status !== 'vacant' ? t : null
    const unpaid = live?.invoices.find((i) => i.status === 'UNPAID') ?? null
    const allPayments = live ? live.invoices.flatMap((i) => i.payments) : []
    const receipts = allPayments.filter((p) => p.status === 'PAID' && p.paidAt)
    receipts.sort((a, b) => b.paidAt!.getTime() - a.paidAt!.getTime())
    const last = receipts[0]
    const leaseEndDate = live ? addMonths(todayWIB(live.startDate), live.durationMonths) : null
    out.get(r.kosId)!.push({
      id: r.id,
      roomNumber: r.roomNumber,
      floor: r.floor,
      type: r.type,
      size: r.size,
      bedType: r.bedType,
      priceMonthly: r.priceMonthly,
      maxOccupants: r.maxOccupants,
      pricePerPersonMonthly: r.pricePerPersonMonthly,
      status,
      tenancyId: live?.id ?? null,
      leaseEndDate,
      leaseEnded: live?.status === 'ACTIVE' && leaseEndDate !== null && leaseEndDate <= todayWIB(now),
      tenant: live ? { name: live.user.name, phone: live.user.phone, campus: live.user.campus } : null,
      invoice: unpaid ? { id: unpaid.id, dueDate: dateOnly(unpaid.dueDate), amount: unpaid.amount } : null,
      daysOverdue: unpaid ? daysOverdue(dateOnly(unpaid.dueDate), now) : 0,
      lastReceipt: last ? { receiptNumber: last.receiptNo, receiptNo: formatReceiptNo(last.receiptNo, last.paidAt!) } : null,
      payment: boardPayment(unpaid?.payments ?? [], refundsByRoom.get(r.id) ?? [], status === 'paid' ? last?.provider : undefined, now),
    })
  }
  return out
}

export async function loadBoardSummary(prisma: PrismaClient, kosId: string, rooms: BoardRoom[], now = new Date()): Promise<BoardSummary> {
  const today = todayWIB(now)
  const monthStart = `${today.slice(0, 7)}-01`
  const monthEnd = addMonths(monthStart, 1)
  const todayDate = new Date(`${today}T00:00:00Z`)
  const [month, overdue, waitlistCount, formerInvoices] = await Promise.all([
    prisma.invoice.findMany({
      where: {
        dueDate: { gte: new Date(`${monthStart}T00:00:00Z`), lt: new Date(`${monthEnd}T00:00:00Z`) },
        tenancy: { room: { kosId } },
        OR: [{ status: 'PAID' }, { status: 'UNPAID', tenancy: { status: 'ACTIVE' } }],
      },
      select: { amount: true, status: true },
    }),
    prisma.invoice.aggregate({
      _sum: { amount: true },
      where: { status: 'UNPAID', dueDate: { lt: todayDate }, tenancy: { status: 'ACTIVE', room: { kosId } } },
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
        tenancy: { select: { endedAt: true, room: { select: { roomNumber: true } }, user: { select: { name: true } } } },
      },
    }),
  ])
  const byTenancy = new Map<string, FormerTenantArrear>()
  for (const inv of formerInvoices) {
    const due = dateOnly(inv.dueDate)
    const cutoff = inv.tenancy.endedAt ? todayWIB(inv.tenancy.endedAt) : today
    if (due > cutoff) continue
    const item = { invoiceId: inv.id, periodStart: dateOnly(inv.periodStart), dueDate: due, amount: inv.amount }
    const existing = byTenancy.get(inv.tenancyId)
    if (existing) {
      existing.amount += inv.amount
      existing.invoices.push(item)
    } else {
      byTenancy.set(inv.tenancyId, {
        tenancyId: inv.tenancyId,
        roomNumber: inv.tenancy.room.roomNumber,
        tenantName: inv.tenancy.user.name,
        amount: inv.amount,
        oldestDueDate: due,
        invoices: [item],
      })
    }
  }
  const formerTenantArrears = [...byTenancy.values()]
  const formerTenantArrearsTotal = formerTenantArrears.reduce((s, a) => s + a.amount, 0)
  const counts: Record<RoomStatus, number> = { paid: 0, due: 0, overdue: 0, vacant: 0, booking: 0 }
  for (const r of rooms) counts[r.status]++
  return {
    counts,
    totalRooms: rooms.length,
    occupiedRooms: rooms.length - counts.vacant,
    expectedThisMonth: month.reduce((s, i) => s + i.amount, 0),
    collectedThisMonth: month.filter((i) => i.status === 'PAID').reduce((s, i) => s + i.amount, 0),
    overdueAmount: overdue._sum.amount ?? 0,
    waitlistCount,
    leaseEndedCount: rooms.filter((r) => r.leaseEnded).length,
    formerTenantArrears,
    formerTenantArrearsTotal,
  }
}

type BoardPayment = BoardRoom['payment']

function boardPayment(payments: { provider: 'XENDIT' | 'MOCK' | 'MANUAL'; status: string; expiresAt: Date | null; createdAt: Date }[], roomRefunds: { status: string }[], lastPaidBy: 'XENDIT' | 'MOCK' | 'MANUAL' | undefined, now: Date): BoardPayment {
  const live = payments.find((p) => isLiveAttempt(p, now))
  if (live) return { state: 'AWAITING_ONLINE', expiresAt: live.expiresAt?.toISOString() ?? null }
  const refunds = [...payments, ...roomRefunds]
  if (refunds.some((p) => p.status === 'REFUND_FAILED')) return { state: 'NEEDS_REVIEW', expiresAt: null }
  if (refunds.some((p) => p.status === 'REFUND_PENDING')) return { state: 'REFUND_PENDING', expiresAt: null }
  if (refunds.some((p) => p.status === 'REFUNDED')) return { state: 'REFUNDED', expiresAt: null }
  if (lastPaidBy === 'XENDIT') return { state: 'VERIFIED', expiresAt: null }
  if (lastPaidBy === 'MANUAL') return { state: 'MANUAL', expiresAt: null }
  return null
}
