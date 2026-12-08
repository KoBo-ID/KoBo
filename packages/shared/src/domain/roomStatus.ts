import type { RoomStatus } from '../types'
import { addDays, compareDates, diffDays, todayWIB } from './wib.ts'

export type Occupancy = 'VACANT' | 'BOOKED' | 'OCCUPIED'
export type TenancyStatus = 'PENDING' | 'ACTIVE' | 'ENDED'

export interface RoomStatusInput {
  occupancy: Occupancy
  tenancy: { status: TenancyStatus; expiresAt: string | null } | null
  oldestUnpaidInvoice: { dueDate: string } | null
  now: Date
}

export const DUE_WINDOW_DAYS = 3

export function deriveRoomStatus(input: RoomStatusInput): RoomStatus {
  const { tenancy, oldestUnpaidInvoice, now } = input
  if (!tenancy || tenancy.status === 'ENDED') {
    return 'vacant'
  }

  if (tenancy.status === 'PENDING') {
    const hasExpired =
      tenancy.expiresAt !== null && new Date(tenancy.expiresAt).getTime() <= now.getTime()
    return hasExpired ? 'vacant' : 'booking'
  }

  if (!oldestUnpaidInvoice) {
    return 'paid'
  }

  const today = todayWIB(now)
  const { dueDate } = oldestUnpaidInvoice
  if (compareDates(today, dueDate) > 0) {
    return 'overdue'
  }
  if (compareDates(today, addDays(dueDate, -DUE_WINDOW_DAYS)) < 0) {
    return 'paid'
  }
  return 'due'
}

export function daysOverdue(dueDate: string, now: Date): number {
  return Math.max(0, diffDays(dueDate, todayWIB(now)))
}
