import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { callerFor, newStudent, prisma, vacantRoom } from '../helpers.ts'

const RACE_ROUNDS = 3
const START_DATE_OFFSET_DAYS = 3
const DURATION_MONTHS = 6
const PARALLEL_STUDENTS = 5
const EXPIRED_HOLD_OFFSET_MS = 1000

beforeEach(() => resetDb(prisma))

async function settle(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error) {
    return error as TRPCError
  }
}

const getStartDate = () => addDays(todayWIB(new Date()), START_DATE_OFFSET_DAYS)

describe('booking race', () => {
  const apply = (userId: string, roomId: string) =>
    callerFor(userId).application.create({
      roomId,
      startDate: getStartDate(),
      durationMonths: DURATION_MONTHS,
    })
  const getOwnerCaller = async (room: Awaited<ReturnType<typeof vacantRoom>>) => {
    const owner = await prisma.ownerProfile.findUniqueOrThrow({
      where: { id: room.kos.ownerId },
      select: { userId: true },
    })
    return callerFor(owner.userId)
  }

  it('two simultaneous approvals for one room: exactly one wins', async () => {
    for (let round = 0; round < RACE_ROUNDS; round++) {
      const room = await vacantRoom(round)
      const [firstStudent, secondStudent] = [await newStudent(), await newStudent()]
      const applications = await Promise.all([
        apply(firstStudent.id, room.id),
        apply(secondStudent.id, room.id),
      ])
      const owner = await getOwnerCaller(room)

      const results = await Promise.all([
        settle(
          owner.application.decide({
            kosId: room.kosId,
            applicationId: applications[0].id,
            decision: 'APPROVE',
          }),
        ),
        settle(
          owner.application.decide({
            kosId: room.kosId,
            applicationId: applications[1].id,
            decision: 'APPROVE',
          }),
        ),
      ])

      const losers = results.filter((result) => result !== null)
      expect(losers).toHaveLength(1)
      expect(losers[0]?.code).toBe('CONFLICT')
      const holdingTenancies = await prisma.tenancy.count({
        where: { roomId: room.id, status: { in: ['PENDING', 'ACTIVE'] } },
      })
      expect(holdingTenancies).toBe(1)
      const invoices = await prisma.invoice.count({ where: { tenancy: { roomId: room.id } } })
      expect(invoices).toBe(1)
    }
  })

  it('many simultaneous approvals still produce one winner', async () => {
    const room = await vacantRoom()
    const students = await Promise.all(
      Array.from({ length: PARALLEL_STUDENTS }, () => newStudent()),
    )
    const applications = await Promise.all(students.map((student) => apply(student.id, room.id)))
    const owner = await getOwnerCaller(room)

    const results = await Promise.all(
      applications.map((application) =>
        settle(
          owner.application.decide({
            kosId: room.kosId,
            applicationId: application.id,
            decision: 'APPROVE',
          }),
        ),
      ),
    )

    const winners = results.filter((result) => result === null)
    const conflicts = results.filter((result) => result?.code === 'CONFLICT')
    expect(winners).toHaveLength(1)
    expect(conflicts).toHaveLength(PARALLEL_STUDENTS - 1)
  })

  it('an expired PENDING hold no longer blocks a new booking', async () => {
    const room = await vacantRoom()
    await prisma.tenancy.create({
      data: {
        roomId: room.id,
        userId: 'user-student-2',
        status: 'PENDING',
        startDate: new Date(),
        durationMonths: DURATION_MONTHS,
        expiresAt: new Date(Date.now() - EXPIRED_HOLD_OFFSET_MS),
      },
    })
    const student = await newStudent()
    const application = await apply(student.id, room.id)
    const owner = await getOwnerCaller(room)

    const decision = await owner.application.decide({
      kosId: room.kosId,
      applicationId: application.id,
      decision: 'APPROVE',
    })

    expect(decision.tenancyId).toBeTruthy()
  })
})
