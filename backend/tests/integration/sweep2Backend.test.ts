import { addDays, addMonths, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { callerFor, cash, newStudent, prisma, vacantRoom } from '../helpers.ts'

const DAY_MS = 86_400_000

beforeEach(() => resetDb(prisma))

async function catchTrpcError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be defined`)
  }
  return value
}

function getTodayWib() {
  return todayWIB(new Date())
}

function getStartDate() {
  return addDays(getTodayWib(), 3)
}

async function getRoomAndOwner(offset = 0) {
  const room = await vacantRoom(offset)
  const owner = await prisma.ownerProfile.findUniqueOrThrow(
    { where: { id: room.kos.ownerId }, select: { userId: true } },
  )
  return { room, ownerId: owner.userId, kosId: room.kosId }
}

function verifyStudent(userId: string) {
  return prisma.user.update(
    {
      where: { id: userId },
      data: {
        campus: 'BINUS',
        campusEmailVerifiedAt: new Date(),
        campusVerifiedUntil: new Date(Date.now() + 90 * DAY_MS),
      },
    },
  )
}

describe('an owner cannot rent, survey or review their own kos', () => {
  it('application.create is refused for the kos owner', async () => {
    const { room, ownerId } = await getRoomAndOwner()

    const error = await catchTrpcError(
      callerFor(ownerId).application.create(
        { roomId: room.id, startDate: getStartDate(), durationMonths: 3 },
      ),
    )

    expect(error?.code).toBe('FORBIDDEN')
    expect(error?.message).toBe('Anda tidak bisa menyewa kamar di kos Anda sendiri.')
    expect(await prisma.rentalApplication.count({ where: { userId: ownerId } })).toBe(0)
  })

  it('visit.create is refused for the kos owner', async () => {
    const { kosId, ownerId } = await getRoomAndOwner()

    const error = await catchTrpcError(
      callerFor(ownerId).visit.create(
        { kosId, date: addDays(getTodayWib(), 2), timeSlot: 'PAGI' },
      ),
    )

    expect(error?.code).toBe('FORBIDDEN')
    expect(error?.message).toBe('Anda tidak bisa menjadwalkan survey di kos Anda sendiri.')
  })

  it('review.create is refused for a tenancy of the owner in their own kos (legacy rows)', async () => {
    const { room, ownerId } = await getRoomAndOwner()
    const tenancy = await prisma.tenancy.create(
      {
        data: {
          roomId: room.id,
          userId: ownerId,
          status: 'ACTIVE',
          startDate: new Date(),
          durationMonths: 1,
        },
      },
    )
    await prisma.invoice.create(
      {
        data: {
          tenancyId: tenancy.id,
          periodStart: new Date(),
          dueDate: new Date(),
          amount: 1,
          rentAmount: 1,
          discountAmount: 0,
          applicationFeeAmount: 0,
          ownerReceivableAmount: 1,
          gatewayFeeBearer: 'PLATFORM',
          status: 'PAID',
        },
      },
    )

    const error = await catchTrpcError(
      callerFor(ownerId).review.create(
        {
          tenancyId: tenancy.id,
          rating: 5,
          subRatings: {},
          comment: 'Kos terbaik, pemilik sangat ramah sekali.',
        },
      ),
    )

    expect(error?.code).toBe('FORBIDDEN')
    expect(error?.message).toBe('Anda tidak bisa mengulas kos Anda sendiri.')
  })
})

describe('invoice #1 can never be Rp 0', () => {
  it('a discount at or above the rent is clamped so the first invoice stays payable, and approve -> pay works', async () => {
    const { room, ownerId, kosId } = await getRoomAndOwner()
    await prisma.kos.update(
      { where: { id: kosId }, data: { studentDiscountAmount: 5_000_000, applicationFee: 0 } },
    )
    const student = await newStudent()
    await verifyStudent(student.id)
    const application = await callerFor(student.id).application.create(
      { roomId: room.id, startDate: getStartDate(), durationMonths: 3 },
    )

    const decision = await callerFor(ownerId).application.decide(
      { kosId, applicationId: application.id, decision: 'APPROVE' },
    )
    const tenancyId = requireValue(decision.tenancyId, 'decision.tenancyId')
    const invoices = await prisma.invoice.findMany(
      { where: { tenancyId }, orderBy: { dueDate: 'asc' } },
    )

    expect(invoices[0].amount).toBeGreaterThan(0)
    expect(invoices[0].amount).toBe(
      invoices[0].ownerReceivableAmount + invoices[0].applicationFeeAmount,
    )

    const paid = await callerFor(ownerId).payment.recordManual(await cash(kosId, invoices[0].id))
    expect(paid.receiptNumber).toBeGreaterThan(0)
    const tenancy = await prisma.tenancy.findUniqueOrThrow(
      { where: { id: tenancyId }, include: { invoices: true } },
    )
    expect(tenancy.status).toBe('ACTIVE')
    expect(tenancy.invoices).toHaveLength(3)
  })
})

describe('lease end is exposed and prompts the owner', () => {
  it('booking.mine carries leaseEndDate; the owner board flags an ACTIVE tenancy whose lease ended', async () => {
    const { room, ownerId, kosId } = await getRoomAndOwner()
    const student = await newStudent()
    const start = addDays(getTodayWib(), -100)
    const tenancy = await prisma.tenancy.create(
      {
        data: {
          roomId: room.id,
          userId: student.id,
          status: 'ACTIVE',
          startDate: new Date(`${start}T00:00:00+07:00`),
          durationMonths: 3,
        },
      },
    )
    await prisma.room.update({ where: { id: room.id }, data: { occupancy: 'OCCUPIED' } })

    const bookings = await callerFor(student.id).booking.mine()
    const booking = requireValue(
      bookings.find((item) => item.id === tenancy.id),
      'student booking',
    )
    expect(booking.leaseEndDate).toBe(addMonths(start, 3))

    const board = await callerFor(ownerId).owner.board({ kosId })
    const boardRoom = requireValue(
      board.rooms.find((item) => item.id === room.id),
      'board room',
    )
    expect(boardRoom.leaseEndDate).toBe(addMonths(start, 3))
    expect(boardRoom.leaseEnded).toBe(true)
    expect(board.summary.leaseEndedCount).toBe(1)

    await callerFor(ownerId).owner.tenancy.end({ kosId, tenancyId: tenancy.id })
    const updatedBoard = await callerFor(ownerId).owner.board({ kosId })
    expect(updatedBoard.summary.leaseEndedCount).toBe(0)
  })

  it('a running lease is not flagged', async () => {
    const { room, ownerId, kosId } = await getRoomAndOwner()
    const student = await newStudent()
    await prisma.tenancy.create(
      {
        data: {
          roomId: room.id,
          userId: student.id,
          status: 'ACTIVE',
          startDate: new Date(),
          durationMonths: 6,
        },
      },
    )
    await prisma.room.update({ where: { id: room.id }, data: { occupancy: 'OCCUPIED' } })

    const board = await callerFor(ownerId).owner.board({ kosId })
    const boardRoom = requireValue(
      board.rooms.find((item) => item.id === room.id),
      'board room',
    )

    expect(boardRoom.leaseEnded).toBe(false)
    expect(board.summary.leaseEndedCount).toBe(0)
  })
})

describe('one live room per kos per student', () => {
  it('application.create is refused while the student rents (ACTIVE or live hold) another room of the same kos', async () => {
    const firstFixture = await getRoomAndOwner(0)
    const siblingRoom = await prisma.room.findFirstOrThrow(
      {
        where: {
          kosId: firstFixture.kosId,
          id: { not: firstFixture.room.id },
          tenancies: { none: { status: { in: ['ACTIVE', 'PENDING'] } } },
        },
      },
    )
    const student = await newStudent()
    await prisma.tenancy.create(
      {
        data: {
          roomId: firstFixture.room.id,
          userId: student.id,
          status: 'ACTIVE',
          startDate: new Date(),
          durationMonths: 6,
        },
      },
    )

    const error = await catchTrpcError(
      callerFor(student.id).application.create(
        { roomId: siblingRoom.id, startDate: getStartDate(), durationMonths: 3 },
      ),
    )

    expect(error?.code).toBe('BAD_REQUEST')
    expect(error?.message).toBe('Anda sudah menyewa kamar di kos ini.')
  })

  it('application.decide re-checks: the second of two pending applications cannot be approved once the first holds a room', async () => {
    const firstFixture = await getRoomAndOwner(0)
    const siblingRoom = await prisma.room.findFirstOrThrow(
      {
        where: {
          kosId: firstFixture.kosId,
          id: { not: firstFixture.room.id },
          tenancies: { none: { status: { in: ['ACTIVE', 'PENDING'] } } },
        },
      },
    )
    const student = await newStudent()
    const studentCaller = callerFor(student.id)
    const firstApplication = await studentCaller.application.create(
      { roomId: firstFixture.room.id, startDate: getStartDate(), durationMonths: 3 },
    )
    const secondApplication = await studentCaller.application.create(
      { roomId: siblingRoom.id, startDate: getStartDate(), durationMonths: 3 },
    )
    const ownerCaller = callerFor(firstFixture.ownerId)

    await ownerCaller.application.decide(
      { kosId: firstFixture.kosId, applicationId: firstApplication.id, decision: 'APPROVE' },
    )
    const error = await catchTrpcError(
      ownerCaller.application.decide(
        { kosId: firstFixture.kosId, applicationId: secondApplication.id, decision: 'APPROVE' },
      ),
    )

    expect(error?.code).toBe('BAD_REQUEST')
    expect(error?.message).toBe('Penyewa ini sudah menyewa kamar lain di kos ini.')
    expect(await prisma.tenancy.count({ where: { userId: student.id } })).toBe(1)
  })
})

describe('a stale start date cannot be approved', () => {
  it('decide(APPROVE) refuses an application whose start date has passed', async () => {
    const { room, ownerId, kosId } = await getRoomAndOwner()
    const student = await newStudent()
    const application = await callerFor(student.id).application.create(
      { roomId: room.id, startDate: getStartDate(), durationMonths: 3 },
    )
    await prisma.rentalApplication.update(
      {
        where: { id: application.id },
        data: { startDate: new Date(`${addDays(getTodayWib(), -2)}T00:00:00Z`) },
      },
    )

    const error = await catchTrpcError(
      callerFor(ownerId).application.decide(
        { kosId, applicationId: application.id, decision: 'APPROVE' },
      ),
    )

    expect(error?.code).toBe('BAD_REQUEST')
    expect(error?.message).toContain('Tanggal mulai')
    expect(await prisma.tenancy.count({ where: { userId: student.id } })).toBe(0)
    await callerFor(ownerId).application.decide(
      { kosId, applicationId: application.id, decision: 'REJECT' },
    )
  })
})

describe('a past SCHEDULED visit does not block a new survey', () => {
  it('visit.create succeeds after the earlier visit date has passed, and the stale one is closed', async () => {
    const { kosId } = await getRoomAndOwner()
    const student = await newStudent()
    const studentCaller = callerFor(student.id)
    const previousVisit = await studentCaller.visit.create(
      { kosId, date: addDays(getTodayWib(), 2), timeSlot: 'PAGI' },
    )
    await prisma.visit.update(
      {
        where: { id: previousVisit.id },
        data: { date: new Date(`${addDays(getTodayWib(), -3)}T00:00:00Z`) },
      },
    )

    const retryError = await catchTrpcError(
      studentCaller.visit.create({ kosId, date: addDays(getTodayWib(), 2), timeSlot: 'SIANG' }),
    )

    expect(retryError).toBeNull()
    const staleVisit = await prisma.visit.findUniqueOrThrow({ where: { id: previousVisit.id } })
    expect(staleVisit.status).not.toBe('SCHEDULED')
  })
})
