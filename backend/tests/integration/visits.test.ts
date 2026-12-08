import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { DEMO_STUDENT_ID, callerFor, newStudent, prisma } from '../helpers.ts'

beforeEach(() => resetDb(prisma))

async function getErrorCode(promise: Promise<unknown>) {
  try {
    await promise
    return undefined
  } catch (error: unknown) {
    return (error as TRPCError).code
  }
}

function getTomorrowWib() {
  return addDays(todayWIB(new Date()), 1)
}

async function getOwnersWithKos() {
  const owners = await prisma.ownerProfile.findMany(
    { include: { kos: { orderBy: { createdAt: 'asc' } } }, orderBy: { id: 'asc' } },
  )
  const [firstOwner, secondOwner] = owners.filter((owner) => owner.kos.length > 0)
  return { firstOwner, secondOwner }
}

function buildVisitInput(kosId: string, overrides: Record<string, unknown> = {}) {
  return {
    kosId,
    date: getTomorrowWib(),
    timeSlot: 'PAGI' as const,
    notes: 'Mau cek colokan.',
    ...overrides,
  }
}

describe('visit.create', () => {
  it('schedules a visit for the signed-in student and lists it in visit.mine', async () => {
    const { firstOwner } = await getOwnersWithKos()
    const student = await newStudent()

    const createdVisit = await callerFor(student.id).visit.create(
      buildVisitInput(firstOwner.kos[0].id),
    )
    const myVisits = await callerFor(student.id).visit.mine()

    expect(myVisits).toHaveLength(1)
    expect(myVisits[0]).toMatchObject(
      {
        id: createdVisit.id,
        date: getTomorrowWib(),
        timeSlot: 'PAGI',
        status: 'SCHEDULED',
        notes: 'Mau cek colokan.',
        kos: { id: firstOwner.kos[0].id, name: firstOwner.kos[0].name },
      },
    )
  })

  it('requires a signed-in user', async () => {
    const { firstOwner } = await getOwnersWithKos()
    const { caller } = await import('../helpers.ts')
    expect(
      await getErrorCode(caller.visit.create(buildVisitInput(firstOwner.kos[0].id))),
    ).toBe('UNAUTHORIZED')
  })

  it('rejects today and past dates (WIB), accepts tomorrow', async () => {
    const { firstOwner } = await getOwnersWithKos()
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    expect(
      await getErrorCode(
        studentCaller.visit.create(
          buildVisitInput(firstOwner.kos[0].id, { date: todayWIB(new Date()) }),
        ),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(
        studentCaller.visit.create(
          buildVisitInput(firstOwner.kos[0].id, { date: addDays(todayWIB(new Date()), -3) }),
        ),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(studentCaller.visit.create(buildVisitInput(firstOwner.kos[0].id))),
    ).toBeUndefined()
  })

  it('rejects an unknown kos', async () => {
    const student = await newStudent()
    expect(
      await getErrorCode(callerFor(student.id).visit.create(buildVisitInput('kos-tidak-ada'))),
    ).toBe('NOT_FOUND')
  })

  it('allows one active visit per student per kos, but another kos is fine', async () => {
    const { firstOwner, secondOwner } = await getOwnersWithKos()
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    await studentCaller.visit.create(buildVisitInput(firstOwner.kos[0].id))

    expect(
      await getErrorCode(
        studentCaller.visit.create(buildVisitInput(firstOwner.kos[0].id, { timeSlot: 'SIANG' })),
      ),
    ).toBe('CONFLICT')
    expect(
      await getErrorCode(studentCaller.visit.create(buildVisitInput(secondOwner.kos[0].id))),
    ).toBeUndefined()
  })

  it('allows a new visit after the previous one was cancelled', async () => {
    const { firstOwner } = await getOwnersWithKos()
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    const firstVisit = await studentCaller.visit.create(buildVisitInput(firstOwner.kos[0].id))
    await studentCaller.visit.cancel({ visitId: firstVisit.id })

    expect(
      await getErrorCode(studentCaller.visit.create(buildVisitInput(firstOwner.kos[0].id))),
    ).toBeUndefined()
  })

  it('two simultaneous requests create exactly one visit', async () => {
    const { firstOwner } = await getOwnersWithKos()
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    const results = await Promise.allSettled(
      [
        studentCaller.visit.create(buildVisitInput(firstOwner.kos[0].id)),
        studentCaller.visit.create(buildVisitInput(firstOwner.kos[0].id)),
      ],
    )

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(await prisma.visit.count({ where: { userId: student.id } })).toBe(1)
  })
})

describe('visit.cancel', () => {
  it('lets the student cancel their own visit', async () => {
    const { firstOwner } = await getOwnersWithKos()
    const student = await newStudent()
    const visit = await callerFor(student.id).visit.create(buildVisitInput(firstOwner.kos[0].id))

    await callerFor(student.id).visit.cancel({ visitId: visit.id })

    const updatedVisit = await prisma.visit.findUniqueOrThrow({ where: { id: visit.id } })
    expect(updatedVisit.status).toBe('CANCELLED')
  })

  it("rejects cancelling another student's visit", async () => {
    const { firstOwner } = await getOwnersWithKos()
    const student = await newStudent()
    const otherStudent = await newStudent()
    const visit = await callerFor(student.id).visit.create(buildVisitInput(firstOwner.kos[0].id))

    const errorCode = await getErrorCode(
      callerFor(otherStudent.id).visit.cancel({ visitId: visit.id }),
    )

    expect(errorCode).toBe('FORBIDDEN')
    const savedVisit = await prisma.visit.findUniqueOrThrow({ where: { id: visit.id } })
    expect(savedVisit.status).toBe('SCHEDULED')
  })

  it('refuses to cancel a completed visit', async () => {
    const { firstOwner } = await getOwnersWithKos()
    const student = await newStudent()
    const visit = await callerFor(student.id).visit.create(buildVisitInput(firstOwner.kos[0].id))
    await prisma.visit.update({ where: { id: visit.id }, data: { status: 'COMPLETED' } })

    const errorCode = await getErrorCode(
      callerFor(student.id).visit.cancel({ visitId: visit.id }),
    )

    expect(errorCode).toBe('CONFLICT')
  })
})

describe('owner.visits and owner.visit.complete', () => {
  it("lists a kos's visits with the student's contact for its owner", async () => {
    const { firstOwner } = await getOwnersWithKos()
    const student = await newStudent()
    await prisma.user.update(
      { where: { id: student.id }, data: { phone: '0812000111', campus: 'Binus Syahdan' } },
    )
    await callerFor(student.id).visit.create(buildVisitInput(firstOwner.kos[0].id))

    const visits = await callerFor(firstOwner.userId).owner.visits({ kosId: firstOwner.kos[0].id })

    expect(visits).toHaveLength(1)
    expect(visits[0]).toMatchObject(
      {
        date: getTomorrowWib(),
        timeSlot: 'PAGI',
        status: 'SCHEDULED',
        student: { name: student.name, phone: '0812000111', campus: 'Binus Syahdan' },
      },
    )
  })

  it("rejects another owner reading or completing a kos's visits", async () => {
    const { firstOwner, secondOwner } = await getOwnersWithKos()
    const student = await newStudent()
    const visit = await callerFor(student.id).visit.create(buildVisitInput(firstOwner.kos[0].id))

    expect(
      await getErrorCode(
        callerFor(secondOwner.userId).owner.visits({ kosId: firstOwner.kos[0].id }),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await getErrorCode(
        callerFor(secondOwner.userId).owner.visit.complete(
          { kosId: firstOwner.kos[0].id, visitId: visit.id },
        ),
      ),
    ).toBe('FORBIDDEN')
    const savedVisit = await prisma.visit.findUniqueOrThrow({ where: { id: visit.id } })
    expect(savedVisit.status).toBe('SCHEDULED')
  })

  it("looks the visit up inside the given kos (a visit of someone else's kos is NOT_FOUND)", async () => {
    const { firstOwner, secondOwner } = await getOwnersWithKos()
    const student = await newStudent()
    const visit = await callerFor(student.id).visit.create(buildVisitInput(secondOwner.kos[0].id))

    const errorCode = await getErrorCode(
      callerFor(firstOwner.userId).owner.visit.complete(
        { kosId: firstOwner.kos[0].id, visitId: visit.id },
      ),
    )

    expect(errorCode).toBe('NOT_FOUND')
  })

  it('marks a scheduled visit completed, once', async () => {
    const { firstOwner } = await getOwnersWithKos()
    const student = await newStudent()
    const visit = await callerFor(student.id).visit.create(buildVisitInput(firstOwner.kos[0].id))
    const ownerCaller = callerFor(firstOwner.userId)

    await ownerCaller.owner.visit.complete({ kosId: firstOwner.kos[0].id, visitId: visit.id })

    const updatedVisit = await prisma.visit.findUniqueOrThrow({ where: { id: visit.id } })
    expect(updatedVisit.status).toBe('COMPLETED')
    expect(
      await getErrorCode(
        ownerCaller.owner.visit.complete({ kosId: firstOwner.kos[0].id, visitId: visit.id }),
      ),
    ).toBe('CONFLICT')
  })

  it('the demo student can book a visit too', async () => {
    const { firstOwner } = await getOwnersWithKos()
    await callerFor(DEMO_STUDENT_ID).visit.create(buildVisitInput(firstOwner.kos[0].id))
    expect(await prisma.visit.count({ where: { userId: DEMO_STUDENT_ID } })).toBe(1)
  })
})
