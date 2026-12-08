import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { advanceAllWaitlists } from '../../src/waitlist.ts'
import { approveApplication, caller, callerFor, newStudent, prisma } from '../helpers.ts'
import { err as captureError, joinQueue, makeKos, occupy } from './gap-helpers.ts'

const ONE_DAY_MS = 86_400_000
const ONE_SECOND_MS = 1_000

function setClock(iso: string) {
  vi.setSystemTime(new Date(iso))
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`)
  }

  return value
}

beforeEach(async () => {
  vi.useRealTimers()
  await resetDb(prisma)
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => vi.useRealTimers())

async function createFreshRoom() {
  const createdKos = await makeKos([{ n: 'T1', type: 'Standar' }])
  return { ...createdKos, roomId: createdKos.room('T1').id }
}

describe('application.create startDate around WIB midnight', () => {
  it('accepts today in WIB until 23:59:59 and refuses it from 00:00:00', async () => {
    const expectedMessage = 'Tanggal mulai tidak boleh di masa lalu.'
    const applyOnDate = async (startDate: string) => {
      const freshRoom = await createFreshRoom()
      const student = await newStudent()
      return captureError(
        callerFor(student.id).application.create({
          roomId: freshRoom.roomId,
          startDate,
          durationMonths: 3,
        }),
      )
    }

    setClock('2026-11-10T16:59:59.000Z')
    const todayResult = await applyOnDate('2026-11-10')
    const yesterdayError = await applyOnDate('2026-11-09')

    expect(todayResult).toBeNull()
    expect([yesterdayError?.code, yesterdayError?.message]).toEqual([
      'BAD_REQUEST',
      expectedMessage,
    ])

    setClock('2026-11-10T17:00:00.000Z')
    const staleError = await applyOnDate('2026-11-10')
    const nextDayResult = await applyOnDate('2026-11-11')

    expect([staleError?.code, staleError?.message]).toEqual(['BAD_REQUEST', expectedMessage])
    expect(nextDayResult).toBeNull()
  })
})

describe('visit.create is strictly after today in WIB', () => {
  it('moves the cut-off exactly at WIB midnight', async () => {
    const createdKos = await makeKos([{ n: 'V1', type: 'Standar' }])
    const bookVisit = async (date: string) => {
      const student = await newStudent()
      return captureError(
        callerFor(student.id).visit.create({ kosId: createdKos.kos.id, date, timeSlot: 'PAGI' }),
      )
    }

    setClock('2026-11-10T16:59:59.000Z')
    const beforeMidnightSameDay = await bookVisit('2026-11-10')
    const beforeMidnightNextDay = await bookVisit('2026-11-11')

    expect(beforeMidnightSameDay).not.toBeNull()
    expect(beforeMidnightNextDay).toBeNull()

    setClock('2026-11-10T17:00:00.000Z')
    const afterMidnightSameDay = await bookVisit('2026-11-11')
    const afterMidnightNextDay = await bookVisit('2026-11-12')

    expect([afterMidnightSameDay?.code, afterMidnightSameDay?.message]).toEqual([
      'BAD_REQUEST',
      'Tanggal survey harus setelah hari ini.',
    ])
    expect(afterMidnightNextDay).toBeNull()
  })
})

describe('the 24-hour hold, to the millisecond', () => {
  it('sets expiresAt to approval + 24 h and flips booking -> vacant at that instant', async () => {
    const approvalTime = new Date('2026-11-10T03:00:00.000Z')
    const createdKos = await makeKos([{ n: 'H1', type: 'Standar' }])
    const student = await newStudent()
    setClock(approvalTime.toISOString())

    const approved = await approveApplication(student.id, createdKos.room('H1').id, {
      startDate: '2026-11-12',
    })
    const expiresAt = requireValue(approved.tenancy.expiresAt, 'tenancy expiresAt')

    expect(approved.tenancy.status).toBe('PENDING')
    expect(expiresAt.getTime()).toBe(approvalTime.getTime() + ONE_DAY_MS)

    const readRoomStatusAt = async (offsetMs: number) => {
      vi.setSystemTime(new Date(approvalTime.getTime() + offsetMs))
      const detail = await caller.kos.detail({ id: createdKos.kos.id })
      const room = requireValue(
        detail.rooms.find((candidate) => candidate.roomNumber === 'H1'),
        'room H1',
      )
      return room.status
    }

    expect(await readRoomStatusAt(ONE_DAY_MS - ONE_SECOND_MS)).toBe('booking')
    expect(await readRoomStatusAt(ONE_DAY_MS)).toBe('vacant')
    expect(await readRoomStatusAt(ONE_DAY_MS + 1)).toBe('vacant')
  })
})

describe('overdue flips at 00:00 WIB through owner.board and kos.detail', () => {
  it('is not overdue at 23:59:59 WIB on the due date and overdue one second later', async () => {
    const createdKos = await makeKos([{ n: 'D1', type: 'Standar' }])
    const student = await newStudent()
    setClock('2026-11-05T05:00:00.000Z')
    const approved = await approveApplication(student.id, createdKos.room('D1').id, {
      startDate: '2026-11-05',
    })
    await prisma.tenancy.update({
      where: { id: approved.tenancyId },
      data: { status: 'ACTIVE', expiresAt: null },
    })
    await prisma.invoice.update({
      where: { id: approved.invoiceId },
      data: { dueDate: new Date('2026-11-10T00:00:00Z'), status: 'UNPAID' },
    })

    const readStatusesAt = async (iso: string) => {
      setClock(iso)
      const board = await createdKos.owner.board({ kosId: createdKos.kos.id })
      const detail = await caller.kos.detail({ id: createdKos.kos.id })
      const boardRoom = requireValue(
        board.rooms.find((candidate) => candidate.roomNumber === 'D1'),
        'board room D1',
      )
      const detailRoom = requireValue(
        detail.rooms.find((candidate) => candidate.roomNumber === 'D1'),
        'detail room D1',
      )
      return [boardRoom.status, detailRoom.status]
    }

    const lastSecondStatuses = await readStatusesAt('2026-11-10T16:59:59.000Z')
    const midnightStatuses = await readStatusesAt('2026-11-10T17:00:00.000Z')

    expect(lastSecondStatuses).not.toContain('overdue')
    expect(midnightStatuses).toEqual(['overdue', 'overdue'])
  })
})

describe('receipt number uses the WIB month and year', () => {
  it('prints KB/<year>/<month>/<padded no> for instants either side of WIB midnight', async () => {
    const payments = await prisma.payment.findMany({
      where: { status: 'PAID', provider: { in: ['MANUAL', 'MOCK'] } },
      take: 3,
      orderBy: { receiptNo: 'asc' },
      include: { invoice: { include: { tenancy: true } } },
    })
    const boundaryCases = [
      { paidAt: '2026-12-31T16:59:59.000Z', prefix: 'KB/2026/12/' },
      { paidAt: '2026-12-31T17:00:00.000Z', prefix: 'KB/2027/01/' },
      { paidAt: '2026-10-31T17:00:00.000Z', prefix: 'KB/2026/11/' },
    ]

    expect(payments.length).toBe(3)

    for (const [index, boundaryCase] of boundaryCases.entries()) {
      const payment = requireValue(payments[index], `payment ${index}`)
      await prisma.payment.update({
        where: { id: payment.id },
        data: { paidAt: new Date(boundaryCase.paidAt) },
      })
      const receipt = await callerFor(payment.invoice.tenancy.userId).kuitansi.get({
        receiptNo: payment.receiptNo,
      })

      expect(receipt.receiptNo).toBe(
        `${boundaryCase.prefix}${String(payment.receiptNo).padStart(4, '0')}`,
      )
    }
  })
})

describe('the 24-hour waitlist offer, to the millisecond', () => {
  it(
    'sets offerExpiresAt to the freeing instant + 24 h; it is live at the deadline and expired 1 ms later',
    async () => {
    const releaseTime = new Date('2026-11-10T03:00:00.000Z')
    const createdKos = await makeKos([{ n: 'S1', type: 'Standar' }])
    const tenancyId = await occupy(createdKos.room('S1').id)
    const firstWaiter = await joinQueue(createdKos.kos.id)
    vi.setSystemTime(new Date(Date.now() + ONE_SECOND_MS))
    const secondWaiter = await joinQueue(createdKos.kos.id)
    setClock(releaseTime.toISOString())

    await createdKos.owner.tenancy.end({ kosId: createdKos.kos.id, tenancyId })

    const offeredEntry = await prisma.waitlistEntry.findUniqueOrThrow({
      where: { id: firstWaiter.entry.id },
    })
    const offerExpiresAt = requireValue(offeredEntry.offerExpiresAt, 'offerExpiresAt')

    expect(offeredEntry.status).toBe('OFFERED')
    expect(offerExpiresAt.getTime()).toBe(releaseTime.getTime() + ONE_DAY_MS)

    vi.setSystemTime(new Date(releaseTime.getTime() + ONE_DAY_MS))
    const stranger = await newStudent()
    const conflictError = await captureError(
      callerFor(stranger.id).application.create({
        roomId: createdKos.room('S1').id,
        startDate: '2026-11-13',
        durationMonths: 3,
      }),
    )

    expect(conflictError?.code).toBe('CONFLICT')

    vi.setSystemTime(new Date(releaseTime.getTime() + ONE_DAY_MS + 1))
    await advanceAllWaitlists(prisma, new Date())
    const expiredFirstEntry = await prisma.waitlistEntry.findUniqueOrThrow({
      where: { id: firstWaiter.entry.id },
    })
    const promotedSecondEntry = await prisma.waitlistEntry.findUniqueOrThrow({
      where: { id: secondWaiter.entry.id },
    })

    expect(expiredFirstEntry.status).toBe('EXPIRED')
    expect(promotedSecondEntry).toMatchObject({
      status: 'OFFERED',
      offeredRoomId: createdKos.room('S1').id,
    })
  })
})
