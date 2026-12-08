import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { studentVerificationRequired } from '../../src/studentGate.ts'
import { callerFor, newStudent, prisma, vacantRoom } from '../helpers.ts'
import { err, startIn } from './gap-helpers.ts'

const DAY_MS = 86_400_000
const MINUTE_MS = 60_000
const GATE_MESSAGE = 'Verifikasi status mahasiswa Anda dulu di halaman Profil sebelum menyewa.'

beforeEach(async () => {
  delete process.env.REQUIRE_STUDENT_VERIFICATION
  await resetDb(prisma)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  delete process.env.REQUIRE_STUDENT_VERIFICATION
})

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be defined`)
  }
  return value
}

describe('studentVerificationRequired default', () => {
  it('is off outside production, on in production, and the explicit flag wins either way', () => {
    expect(studentVerificationRequired()).toBe(false)

    vi.stubEnv('NODE_ENV', 'production')
    expect(studentVerificationRequired()).toBe(true)

    vi.stubEnv('REQUIRE_STUDENT_VERIFICATION', '0')
    expect(studentVerificationRequired()).toBe(false)

    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('REQUIRE_STUDENT_VERIFICATION', '1')
    expect(studentVerificationRequired()).toBe(true)

    vi.stubEnv('REQUIRE_STUDENT_VERIFICATION', '')
    expect(studentVerificationRequired()).toBe(false)
  })

  it('refuses an unverified student on application.create, visit.create and waitlist.join with the flag unset in production', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    vi.stubEnv('NODE_ENV', 'production')
    const studentCaller = callerFor(student.id)

    const attempts = [
      studentCaller.application.create(
        { roomId: room.id, startDate: startIn(3), durationMonths: 3 },
      ),
      studentCaller.visit.create({ kosId: room.kosId, date: startIn(3), timeSlot: 'PAGI' }),
      studentCaller.waitlist.join({ kosId: room.kosId, roomType: null }),
    ]
    for (const attempt of attempts) {
      const error = await err(attempt)
      expect([error?.code, error?.message]).toEqual(['PRECONDITION_FAILED', GATE_MESSAGE])
    }

    expect(await prisma.rentalApplication.count({ where: { userId: student.id } })).toBe(0)
  })

  it('lets a verified student through in production with the flag unset', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    await prisma.user.update(
      {
        where: { id: student.id },
        data: {
          campusEmailVerifiedAt: new Date(),
          campusVerifiedVia: 'EMAIL',
          campusVerifiedUntil: new Date(Date.now() + 30 * DAY_MS),
          campus: 'BINUS',
        },
      },
    )
    vi.stubEnv('NODE_ENV', 'production')

    const visit = await callerFor(student.id).visit.create(
      { kosId: room.kosId, date: startIn(3), timeSlot: 'PAGI' },
    )

    expect(visit.id).toBeTruthy()
  })
})

describe('verification that expires after the application was filed', () => {
  it('still lets the owner decide, with no student discount, and blocks the student from filing again', async () => {
    process.env.REQUIRE_STUDENT_VERIFICATION = '1'
    const room = await vacantRoom()
    await prisma.kos.update({ where: { id: room.kosId }, data: { studentDiscountAmount: 150_000 } })
    const kosRecord = await prisma.kos.findUniqueOrThrow(
      { where: { id: room.kosId }, select: { owner: { select: { userId: true } } } },
    )
    const student = await newStudent()
    const verifiedUntil = new Date(Date.now() + 2 * DAY_MS)
    await prisma.user.update(
      {
        where: { id: student.id },
        data: {
          campusEmailVerifiedAt: new Date(),
          campusVerifiedVia: 'EMAIL',
          campusVerifiedUntil: verifiedUntil,
          campus: 'BINUS',
        },
      },
    )

    const created = await callerFor(student.id).application.create(
      { roomId: room.id, startDate: startIn(4), durationMonths: 3 },
    )

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(verifiedUntil.getTime() + MINUTE_MS))

    const secondAttemptError = await err(
      callerFor(student.id).application.create(
        { roomId: room.id, startDate: startIn(4), durationMonths: 3 },
      ),
    )
    expect([secondAttemptError?.code, secondAttemptError?.message]).toEqual(
      ['PRECONDITION_FAILED', GATE_MESSAGE],
    )

    const decision = await callerFor(kosRecord.owner.userId).application.decide(
      { kosId: room.kosId, applicationId: created.id, decision: 'APPROVE' },
    )
    const tenancyId = requireValue(decision.tenancyId, 'decision.tenancyId')
    const invoice = await prisma.invoice.findFirstOrThrow({ where: { tenancyId } })
    expect(invoice.discountAmount).toBe(0)
  })
})
