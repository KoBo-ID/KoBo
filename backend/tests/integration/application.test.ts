import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { caller, callerFor, newStudent, prisma, vacantRoom } from '../helpers.ts'
import { verifyAtCampus } from './gap-helpers.ts'

const START_OFFSET_DAYS = 7
const DURATION_MONTHS = 6
const HOLD_MIN_HOURS = 23
const HOUR_MS = 3600_000

beforeEach(() => resetDb(prisma))

async function captureError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error) {
    return error as TRPCError
  }
}

const getStartDate = () => addDays(todayWIB(new Date()), START_OFFSET_DAYS)
const buildApplicationInput = (roomId: string) => ({
  roomId,
  startDate: getStartDate(),
  durationMonths: DURATION_MONTHS,
  program: 'Teknik Informatika',
  semester: 3,
  note: 'Berencana tinggal sampai lulus.',
})

async function findOwnerForRoom(room: Awaited<ReturnType<typeof vacantRoom>>) {
  const owner = await prisma.ownerProfile.findUniqueOrThrow({
    where: { id: room.kos.ownerId },
    select: { userId: true },
  })
  return callerFor(owner.userId)
}

describe('application.create and mine', () => {
  it('requires authentication', async () => {
    const room = await vacantRoom()

    const error = await captureError(caller.application.create(buildApplicationInput(room.id)))

    expect(error?.code).toBe('UNAUTHORIZED')
  })

  it('creates only a pending application and exposes it only to its renter', async () => {
    const room = await vacantRoom()
    const renter = await newStudent()
    const other = await newStudent()
    const before = await prisma.tenancy.count()

    const created = await callerFor(renter.id).application.create(buildApplicationInput(room.id))

    expect(created).toMatchObject({ status: 'PENDING' })
    expect(await prisma.tenancy.count()).toBe(before)
    expect(await callerFor(other.id).application.mine()).toEqual([])
    expect(await callerFor(renter.id).application.mine()).toEqual([
      expect.objectContaining({
        id: created.id,
        status: 'PENDING',
        startDate: getStartDate(),
        durationMonths: DURATION_MONTHS,
        occupation: 'Mahasiswa',
        tenancyId: null,
      }),
    ])
  })

  it('refuses duplicate pending applications and invalid dates', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    const renter = callerFor(student.id)
    await renter.application.create(buildApplicationInput(room.id))

    const duplicateError = await captureError(
      renter.application.create(buildApplicationInput(room.id)),
    )
    const pastDateError = await captureError(
      renter.application.create({
        ...buildApplicationInput(room.id),
        startDate: addDays(todayWIB(new Date()), -1),
      }),
    )

    expect(duplicateError?.code).toBe('CONFLICT')
    expect(pastDateError?.code).toBe('BAD_REQUEST')
  })
})

describe('application owner decisions', () => {
  it('lists only applications for the owned kos', async () => {
    const room = await vacantRoom()
    const renter = await newStudent()
    const created = await callerFor(renter.id).application.create(buildApplicationInput(room.id))
    const owner = await findOwnerForRoom(room)

    expect(await owner.application.ownerList({ kosId: room.kosId })).toEqual([
      expect.objectContaining({
        id: created.id,
        status: 'PENDING',
        applicant: expect.objectContaining({ name: renter.name }),
        room: expect.objectContaining({ id: room.id }),
      }),
    ])
    const renterError = await captureError(
      callerFor(renter.id).application.ownerList({ kosId: room.kosId }),
    )
    expect(renterError?.code).toBe('FORBIDDEN')
  })

  it('rejects without creating a tenancy', async () => {
    const room = await vacantRoom()
    const renter = await newStudent()
    const created = await callerFor(renter.id).application.create(buildApplicationInput(room.id))
    const owner = await findOwnerForRoom(room)
    const before = await prisma.tenancy.count()

    const decided = await owner.application.decide({
      kosId: room.kosId,
      applicationId: created.id,
      decision: 'REJECT',
    })

    expect(decided).toEqual({ id: created.id, status: 'REJECTED', tenancyId: null })
    expect(await prisma.tenancy.count()).toBe(before)
  })

  it('approves into a 24-hour payment hold with an immutable invoice and no payment attempt', async () => {
    const room = await vacantRoom()
    const winner = await newStudent()
    await verifyAtCampus(winner.id)
    const loser = await newStudent()
    const winningApplication = await callerFor(winner.id).application.create(
      buildApplicationInput(room.id),
    )
    const losingApplication = await callerFor(loser.id).application.create({
      ...buildApplicationInput(room.id),
      program: 'Hukum',
    })
    const owner = await findOwnerForRoom(room)

    const decided = await owner.application.decide({
      kosId: room.kosId,
      applicationId: winningApplication.id,
      decision: 'APPROVE',
    })

    expect(decided.status).toBe('APPROVED')
    expect(decided.tenancyId).toBeTruthy()
    if (!decided.tenancyId) {
      throw new Error('Expected approved application to create a tenancy')
    }
    const tenancy = await prisma.tenancy.findUniqueOrThrow({
      where: { id: decided.tenancyId },
      include: { invoices: { include: { payments: true } } },
    })
    expect(tenancy).toMatchObject({
      roomId: room.id,
      userId: winner.id,
      status: 'PENDING',
      durationMonths: DURATION_MONTHS,
    })
    if (!tenancy.expiresAt) {
      throw new Error('Expected pending tenancy to have expiresAt')
    }
    expect(tenancy.expiresAt.getTime()).toBeGreaterThan(Date.now() + HOLD_MIN_HOURS * HOUR_MS)
    expect(tenancy.invoices).toHaveLength(1)
    expect(tenancy.agreedMonthlyRent).toBe(tenancy.invoices[0].rentAmount)
    const discount = Math.min(
      room.kos.studentDiscountAmount,
      room.priceMonthly + room.kos.applicationFee,
    )
    expect(tenancy.invoices[0]).toMatchObject({
      rentAmount: room.priceMonthly,
      discountAmount: discount,
      applicationFeeAmount: room.kos.applicationFee,
      ownerReceivableAmount: room.priceMonthly - discount,
      amount: room.priceMonthly + room.kos.applicationFee - discount,
      gatewayFeeBearer: 'PLATFORM',
      status: 'UNPAID',
      payments: [],
    })
    const loserApplications = await callerFor(loser.id).application.mine()
    const loserOutcome = loserApplications.find(
      (application) => application.id === losingApplication.id,
    )
    expect(loserOutcome?.status).toBe('REJECTED')
  })

  it('refuses a second decision', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    const created = await callerFor(student.id).application.create(buildApplicationInput(room.id))
    const owner = await findOwnerForRoom(room)
    await owner.application.decide({
      kosId: room.kosId,
      applicationId: created.id,
      decision: 'REJECT',
    })

    const error = await captureError(
      owner.application.decide({
        kosId: room.kosId,
        applicationId: created.id,
        decision: 'APPROVE',
      }),
    )

    expect(error?.code).toBe('CONFLICT')
  })
})
