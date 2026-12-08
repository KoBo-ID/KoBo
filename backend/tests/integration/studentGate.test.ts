import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import {
  DEMO_STUDENT_ID,
  approveApplication,
  callerFor,
  newStudent,
  prisma,
  vacantRoom,
} from '../helpers.ts'
import { err, makeKos, startIn } from './gap-helpers.ts'

const GATE_MESSAGE = 'Verifikasi status mahasiswa Anda dulu di halaman Profil sebelum menyewa.'
const DAY_MS = 86_400_000
const MINUTE_MS = 60_000

beforeEach(async () => {
  process.env.REQUIRE_STUDENT_VERIFICATION = '1'
  await resetDb(prisma)
})

afterEach(() => {
  delete process.env.REQUIRE_STUDENT_VERIFICATION
  vi.useRealTimers()
})

function verifyStudent(
  id: string,
  via: 'EMAIL' | 'MICROSOFT' | 'GOOGLE' | 'KTM',
  until: Date | null = new Date(Date.now() + 30 * DAY_MS),
) {
  return prisma.user.update(
    {
      where: { id },
      data: {
        campusEmailVerifiedAt: new Date(),
        campusVerifiedVia: via,
        campusVerifiedUntil: until,
        campus: 'BINUS',
        verifiedCampusId: 'binus-syahdan',
      },
    },
  )
}

function applyToRoom(userId: string, roomId: string) {
  return callerFor(userId).application.create(
    { roomId, startDate: startIn(3), durationMonths: 3 },
  )
}

function scheduleVisit(userId: string, kosId: string) {
  return callerFor(userId).visit.create(
    { kosId, date: startIn(3), timeSlot: 'PAGI' },
  )
}

async function expectRefusedByGate(promise: Promise<unknown>) {
  const error = await err(promise)
  expect([error?.code, error?.message]).toEqual(['PRECONDITION_FAILED', GATE_MESSAGE])
  return error
}

describe('student gate', () => {
  it('refuses an unverified user on application.create, visit.create and waitlist.join', async () => {
    const room = await vacantRoom()
    const student = await newStudent()

    const error = await expectRefusedByGate(applyToRoom(student.id, room.id))
    expect((error as { cause?: Error }).cause?.message).toBe('STUDENT_VERIFICATION_REQUIRED')
    await expectRefusedByGate(scheduleVisit(student.id, room.kosId))
    await expectRefusedByGate(
      callerFor(student.id).waitlist.join({ kosId: room.kosId, roomType: null }),
    )

    expect(await prisma.rentalApplication.count({ where: { userId: student.id } })).toBe(0)
  })

  it('refuses an expired verification (pinned clock) and allows it just before expiry', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    const verifiedUntil = new Date(Date.now() + 10 * DAY_MS)
    await verifyStudent(student.id, 'EMAIL', verifiedUntil)

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(verifiedUntil.getTime() + 1000))
    await expectRefusedByGate(applyToRoom(student.id, room.id))

    vi.setSystemTime(new Date(verifiedUntil.getTime() - MINUTE_MS))
    expect((await applyToRoom(student.id, room.id)).status).toBe('PENDING')
  })

  it.each(
    ['EMAIL', 'MICROSOFT', 'GOOGLE', 'KTM'] as const,
  )('allows a student verified via %s and snapshots occupation', async (via) => {
    const room = await vacantRoom()
    const student = await newStudent()
    await verifyStudent(student.id, via)

    const created = await callerFor(student.id).application.create(
      {
        roomId: room.id,
        startDate: startIn(3),
        durationMonths: 3,
        program: 'Informatika',
        semester: 5,
      },
    )

    const applicationRow = await prisma.rentalApplication.findUniqueOrThrow(
      { where: { id: created.id } },
    )
    expect(applicationRow).toMatchObject(
      { occupation: 'Mahasiswa BINUS', program: 'Informatika', semester: 5 },
    )
    const visit = await scheduleVisit(student.id, room.kosId)
    expect(visit.id).toBeTruthy()
  })

  it('allows a legacy verification with no expiry', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    await verifyStudent(student.id, 'EMAIL', null)

    expect((await applyToRoom(student.id, room.id)).status).toBe('PENDING')
  })

  it('exempts demo users', async () => {
    const room = await vacantRoom()
    await prisma.user.update(
      {
        where: { id: DEMO_STUDENT_ID },
        data: { campusEmailVerifiedAt: null, campusVerifiedUntil: null },
      },
    )

    const error = await err(applyToRoom(DEMO_STUDENT_ID, room.id))

    expect(error?.message).not.toBe(GATE_MESSAGE)
  })

  it('is off with REQUIRE_STUDENT_VERIFICATION=0', async () => {
    process.env.REQUIRE_STUDENT_VERIFICATION = '0'
    const room = await vacantRoom()
    const student = await newStudent()

    expect((await applyToRoom(student.id, room.id)).status).toBe('PENDING')
  })

  it('lets an unverified user keep and end existing entries, and read application.mine', async () => {
    process.env.REQUIRE_STUDENT_VERIFICATION = '0'
    const room = await vacantRoom()
    const student = await newStudent()
    const studentCaller = callerFor(student.id)
    const visit = await scheduleVisit(student.id, room.kosId)
    const application = await applyToRoom(student.id, room.id)
    const kosFixture = await makeKos([{ n: 'F1', type: 'Standar' }])
    const entry = await prisma.waitlistEntry.create(
      { data: { kosId: kosFixture.kos.id, userId: student.id, roomType: null } },
    )

    process.env.REQUIRE_STUDENT_VERIFICATION = '1'
    const myApplications = await studentCaller.application.mine()
    await studentCaller.visit.cancel({ visitId: visit.id })
    await studentCaller.waitlist.leave({ entryId: entry.id })

    expect(myApplications.map((item) => item.id)).toEqual([application.id])
    const updatedEntry = await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: entry.id } })
    expect(updatedEntry.status).not.toBe('WAITING')
  })

  it('gives no student discount at decide time once the verification has expired', async () => {
    process.env.REQUIRE_STUDENT_VERIFICATION = '0'
    const kosFixture = await makeKos(
      [
        { n: 'D1', type: 'Standar', price: 1_500_000 },
        { n: 'D2', type: 'Standar', price: 1_500_000 },
      ],
      { studentDiscountAmount: 200_000 },
    )
    const freshStudent = await newStudent()
    const staleStudent = await newStudent()
    await verifyStudent(freshStudent.id, 'EMAIL', new Date(Date.now() + 30 * DAY_MS))
    await verifyStudent(staleStudent.id, 'EMAIL', new Date(Date.now() - DAY_MS))

    const freshApproval = await approveApplication(freshStudent.id, kosFixture.room('D1').id)
    const staleApproval = await approveApplication(staleStudent.id, kosFixture.room('D2').id)

    expect(freshApproval.invoice.discountAmount).toBe(200_000)
    expect(staleApproval.invoice.discountAmount).toBe(0)
  })

  it('auth.me reports campusVerified expiry-aware plus studentVerification', async () => {
    const student = await newStudent()

    expect(await callerFor(student.id).auth.me()).toMatchObject(
      { campusVerified: false, studentVerification: { state: 'NONE' } },
    )

    await verifyStudent(student.id, 'GOOGLE', new Date(Date.now() - DAY_MS))
    expect(await callerFor(student.id).auth.me()).toMatchObject(
      { campusVerified: false, studentVerification: { state: 'EXPIRED', via: 'GOOGLE' } },
    )

    await verifyStudent(student.id, 'GOOGLE')
    expect(await callerFor(student.id).auth.me()).toMatchObject(
      {
        campusVerified: true,
        studentVerification: { state: 'VERIFIED', via: 'GOOGLE', campus: 'BINUS' },
      },
    )
  })

  it('ownerList carries student, program and semester', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    await verifyStudent(student.id, 'KTM')
    await callerFor(student.id).application.create(
      { roomId: room.id, startDate: startIn(3), durationMonths: 3, program: 'Hukum', semester: 2 },
    )
    const kosRecord = await prisma.kos.findUniqueOrThrow(
      { where: { id: room.kosId }, select: { owner: { select: { userId: true } } } },
    )

    const applications = await callerFor(kosRecord.owner.userId).application.ownerList(
      { kosId: room.kosId },
    )

    expect(applications[0]).toMatchObject(
      {
        program: 'Hukum',
        semester: 2,
        occupation: 'Mahasiswa BINUS',
        student: { verified: true, via: 'KTM', campus: 'BINUS' },
      },
    )
  })
})
