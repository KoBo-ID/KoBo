import { TERMS_VERSION } from '@kobo/shared/domain'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { DEMO_EMAILS } from '../../src/demo.ts'
import { resetDemo } from '../../src/demoReset.ts'
import { isDuplicatePendingError } from '../../src/trpc/application.ts'
import { advanceAllWaitlists } from '../../src/waitlist.ts'
import {
  approveApplication,
  caller,
  callerFor,
  DEMO_STUDENT_ID,
  newStudent,
  prisma,
} from '../helpers.ts'
import { err as captureError, makeKos, occupy, startIn } from './gap-helpers.ts'

const HOUR_MS = 3600_000
const DAY_MS = 86_400_000
const WAITING_HEAD_START_MS = 60_000
const START_OFFSET_DAYS = 3
const DURATION_MONTHS = 3
const DUPLICATE_MESSAGE = 'Anda sudah memiliki pengajuan aktif untuk kamar ini.'
const ONE_PENDING_INDEX = 'rental_application_one_pending_per_user_room'

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }
  return value
}

const setSystemTime = (iso: string) => vi.setSystemTime(new Date(iso))

beforeEach(async () => {
  vi.useRealTimers()
  await resetDb(prisma)
})
afterEach(() => {
  vi.useRealTimers()
  delete process.env.REQUIRE_STUDENT_VERIFICATION
})

async function findDemoOwner() {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email: DEMO_EMAILS.owner },
    include: { ownerProfile: true },
  })
  const ownerProfile = requireValue(user.ownerProfile, 'demo ownerProfile')
  return { ...user, ownerProfile }
}

const buildRoomInput = (kosId: string, roomNumber: string) => ({
  kosId,
  roomNumber,
  floor: 1,
  type: 'Standar',
  size: '3 x 3 m',
  bedType: 'Single Bed',
  priceMonthly: 1_000_000,
})

describe('kos.delete (archive branch) closes rooms and the queue', () => {
  it('archives rooms and ends WAITING and OFFERED entries', async () => {
    const kosFixture = await makeKos([
      { n: 'A1', type: 'Standar' },
      { n: 'A2', type: 'Standar' },
    ])
    const roomId = kosFixture.room('A1').id
    const past = await newStudent()
    await prisma.tenancy.create({
      data: {
        roomId,
        userId: past.id,
        status: 'ENDED',
        startDate: new Date(),
        endedAt: new Date(),
        durationMonths: DURATION_MONTHS,
      },
    })
    const firstWaiter = await newStudent()
    const secondWaiter = await newStudent()
    const waiting = await prisma.waitlistEntry.create({
      data: { kosId: kosFixture.kos.id, userId: firstWaiter.id, roomType: null },
    })
    const offered = await prisma.waitlistEntry.create({
      data: {
        kosId: kosFixture.kos.id,
        userId: secondWaiter.id,
        roomType: null,
        status: 'OFFERED',
        offeredRoomId: kosFixture.room('A2').id,
        offerExpiresAt: new Date(Date.now() - HOUR_MS),
      },
    })

    const deleted = await kosFixture.owner.kos.delete({ kosId: kosFixture.kos.id })

    expect(deleted).toEqual({ id: kosFixture.kos.id, archived: true })
    const activeRooms = await prisma.room.count({
      where: { kosId: kosFixture.kos.id, archivedAt: null },
    })
    expect(activeRooms).toBe(0)
    for (const id of [waiting.id, offered.id]) {
      const entry = await prisma.waitlistEntry.findUniqueOrThrow({ where: { id } })
      expect(entry.status).toBe('REMOVED')
      expect(entry.resolvedAt).not.toBeNull()
    }
    await advanceAllWaitlists(prisma)
    const offers = await prisma.waitlistEntry.count({
      where: { kosId: kosFixture.kos.id, status: 'OFFERED' },
    })
    expect(offers).toBe(0)
  })
})

describe('an unapproved owner is closed to students', () => {
  async function createUnapprovedOwner() {
    const kosFixture = await makeKos([{ n: 'U1', type: 'Standar' }])
    const profile = await prisma.ownerProfile.findFirstOrThrow({
      where: { kos: { some: { id: kosFixture.kos.id } } },
    })
    await prisma.ownerProfile.update({
      where: { id: profile.id },
      data: { approvedAt: null, verificationStatus: 'BELUM_KIRIM' },
    })
    return { kosFixture, profile }
  }

  it('refuses application.create, visit.create and waitlist.join for the kos', async () => {
    const { kosFixture } = await createUnapprovedOwner()
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    const applicationError = await captureError(
      studentCaller.application.create({
        roomId: kosFixture.room('U1').id,
        startDate: startIn(START_OFFSET_DAYS),
        durationMonths: DURATION_MONTHS,
      }),
    )
    const visitError = await captureError(
      studentCaller.visit.create({
        kosId: kosFixture.kos.id,
        date: startIn(START_OFFSET_DAYS),
        timeSlot: 'PAGI',
      }),
    )
    await occupy(kosFixture.room('U1').id)
    const waitlistError = await captureError(
      studentCaller.waitlist.join({ kosId: kosFixture.kos.id, roomType: null }),
    )

    expect([applicationError?.code, visitError?.code, waitlistError?.code]).toEqual([
      'NOT_FOUND',
      'NOT_FOUND',
      'NOT_FOUND',
    ])
    expect(await prisma.rentalApplication.count()).toBe(0)
    expect(await prisma.visit.count({ where: { userId: student.id } })).toBe(0)
    expect(await prisma.waitlistEntry.count({ where: { userId: student.id } })).toBe(0)
  })

  it('works again once approved', async () => {
    const { kosFixture, profile } = await createUnapprovedOwner()
    await prisma.ownerProfile.update({
      where: { id: profile.id },
      data: { approvedAt: new Date(), verificationStatus: 'DISETUJUI' },
    })
    const student = await newStudent()

    const application = await callerFor(student.id).application.create({
      roomId: kosFixture.room('U1').id,
      startDate: startIn(START_OFFSET_DAYS),
      durationMonths: DURATION_MONTHS,
    })

    expect(application.status).toBe('PENDING')
  })

  it('owner.publicProfile is NOT_FOUND for others but open to the owner', async () => {
    const { kosFixture, profile } = await createUnapprovedOwner()
    const stranger = await newStudent()

    const anonymousError = await captureError(caller.owner.publicProfile({ id: profile.id }))
    const strangerError = await captureError(
      callerFor(stranger.id).owner.publicProfile({ id: profile.id }),
    )
    const own = await callerFor(kosFixture.ownerUserId).owner.publicProfile({ id: profile.id })

    expect(anonymousError?.code).toBe('NOT_FOUND')
    expect(strangerError?.code).toBe('NOT_FOUND')
    expect(own.owner.id).toBe(profile.id)
    expect(own.kos.map((kos) => kos.id)).toContain(kosFixture.kos.id)
  })
})

describe('owner.room.delete and demo reset', () => {
  it('refuses demo owners', async () => {
    const owner = await findDemoOwner()
    const room = await prisma.room.findFirstOrThrow({
      where: { kos: { ownerId: owner.ownerProfile.id } },
    })

    const error = await captureError(
      callerFor(owner.id).owner.room.delete({ kosId: room.kosId, roomId: room.id }),
    )

    expect(error?.code).toBe('FORBIDDEN')
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: room.id } })
    expect(stored.archivedAt).toBeNull()
  })

  it('demoReset clears Room.archivedAt on seeded rooms', async () => {
    const owner = await findDemoOwner()
    const room = await prisma.room.findFirstOrThrow({
      where: { kos: { ownerId: owner.ownerProfile.id } },
    })
    await prisma.room.update({ where: { id: room.id }, data: { archivedAt: new Date() } })

    await resetDemo(prisma)

    const stored = await prisma.room.findUniqueOrThrow({ where: { id: room.id } })
    expect(stored.archivedAt).toBeNull()
  })
})

describe('consent and notification toggles refuse demo users', () => {
  it(
    'clearEmergencyContact, acceptTerms and setNotifyOptOut are FORBIDDEN for the demo student',
    async () => {
      const demoCaller = callerFor(DEMO_STUDENT_ID)
      const before = await prisma.user.findUniqueOrThrow({ where: { id: DEMO_STUDENT_ID } })

      const codes = [
        (await captureError(demoCaller.auth.clearEmergencyContact()))?.code,
        (await captureError(demoCaller.auth.acceptTerms({ version: TERMS_VERSION })))?.code,
        (await captureError(demoCaller.auth.setNotifyOptOut({ optOut: !before.notifyOptOut })))
          ?.code,
      ]

      expect(codes).toEqual(['FORBIDDEN', 'FORBIDDEN', 'FORBIDDEN'])
      const after = await prisma.user.findUniqueOrThrow({ where: { id: DEMO_STUDENT_ID } })
      expect([after.notifyOptOut, after.termsVersion]).toEqual([
        before.notifyOptOut,
        before.termsVersion,
      ])
    },
  )

  it('still works for a normal user', async () => {
    const student = await newStudent()

    await callerFor(student.id).auth.setNotifyOptOut({ optOut: true })

    const stored = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(stored.notifyOptOut).toBe(true)
  })
})

describe('only the one-pending-per-user-room index means "duplicate application"', () => {
  it('a second pending application for the same room is the friendly CONFLICT', async () => {
    const kosFixture = await makeKos([{ n: 'P1', type: 'Standar' }])
    const student = await newStudent()
    const studentCaller = callerFor(student.id)
    const applicationInput = {
      roomId: kosFixture.room('P1').id,
      startDate: startIn(START_OFFSET_DAYS),
      durationMonths: DURATION_MONTHS,
    }
    await studentCaller.application.create(applicationInput)

    const error = await captureError(studentCaller.application.create(applicationInput))

    expect([error?.code, error?.message]).toEqual(['CONFLICT', DUPLICATE_MESSAGE])
  })

  it('other unique violations are not reported as a duplicate', () => {
    const otherUnique = {
      code: 'P2002',
      meta: { target: ['tenancyId'] },
      message: 'Unique constraint failed on the fields: (`tenancyId`)',
    }
    const driverIndex = {
      code: 'P2002',
      meta: { driverAdapterError: { cause: { constraint: { index: ONE_PENDING_INDEX } } } },
    }
    const messageOnly = {
      message: `duplicate key value violates unique constraint "${ONE_PENDING_INDEX}"`,
    }

    expect(isDuplicatePendingError(otherUnique)).toBe(false)
    expect(isDuplicatePendingError(driverIndex)).toBe(true)
    expect(isDuplicatePendingError(messageOnly)).toBe(true)
    expect(isDuplicatePendingError(null)).toBe(false)
  })
})

describe('impossible calendar dates are refused, not rolled over', () => {
  it('application.create and visit.create reject 2026-11-31', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    setSystemTime('2026-11-20T03:00:00.000Z')
    const kosFixture = await makeKos([{ n: 'B1', type: 'Standar' }])
    const student = await newStudent()
    const studentCaller = callerFor(student.id)
    const roomId = kosFixture.room('B1').id

    const applicationError = await captureError(
      studentCaller.application.create({
        roomId,
        startDate: '2026-11-31',
        durationMonths: DURATION_MONTHS,
      }),
    )
    const visitError = await captureError(
      studentCaller.visit.create({
        kosId: kosFixture.kos.id,
        date: '2026-11-31',
        timeSlot: 'PAGI',
      }),
    )

    expect(applicationError?.code).toBe('BAD_REQUEST')
    expect(visitError?.code).toBe('BAD_REQUEST')
    expect(await prisma.rentalApplication.count()).toBe(0)
    expect(await prisma.visit.count({ where: { userId: student.id } })).toBe(0)
    const valid = await studentCaller.application.create({
      roomId,
      startDate: '2026-11-30',
      durationMonths: DURATION_MONTHS,
    })
    expect(valid.status).toBe('PENDING')
  })
})

describe('demoReset keeps a room that an outside applicant applied to', () => {
  it('does not delete an owner-added room with a real application', async () => {
    const owner = await findDemoOwner()
    const kos = await prisma.kos.findFirstOrThrow({ where: { ownerId: owner.ownerProfile.id } })
    const added = await prisma.room.create({ data: buildRoomInput(kos.id, 'ZZ9') })
    const lone = await prisma.room.create({ data: buildRoomInput(kos.id, 'ZZ8') })
    const outsider = await newStudent()
    const application = await prisma.rentalApplication.create({
      data: {
        roomId: added.id,
        userId: outsider.id,
        startDate: new Date(),
        durationMonths: DURATION_MONTHS,
      },
    })

    await resetDemo(prisma)

    const keptApplication = await prisma.rentalApplication.findUnique({
      where: { id: application.id },
    })
    const keptRoom = await prisma.room.findUnique({ where: { id: added.id } })
    const removedRoom = await prisma.room.findUnique({ where: { id: lone.id } })
    expect(keptApplication).not.toBeNull()
    expect(keptRoom).not.toBeNull()
    expect(removedRoom).toBeNull()
  })
})

describe('auth.me.studentVerificationRequired', () => {
  it('follows the flag, and is false for demo users', async () => {
    const student = await newStudent()

    process.env.REQUIRE_STUDENT_VERIFICATION = '1'
    const requiredForStudent = await callerFor(student.id).auth.me()
    const requiredForDemo = await callerFor(DEMO_STUDENT_ID).auth.me()
    process.env.REQUIRE_STUDENT_VERIFICATION = '0'
    const disabledForStudent = await callerFor(student.id).auth.me()

    expect(requiredForStudent?.studentVerificationRequired).toBe(true)
    expect(requiredForDemo?.studentVerificationRequired).toBe(false)
    expect(disabledForStudent?.studentVerificationRequired).toBe(false)
  })
})

describe('a hold is expired at exactly expiresAt', () => {
  it(
    'another student can apply at the exact instant, and booking.mine no longer offers to pay',
    async () => {
      const holdStart = new Date('2026-11-10T03:00:00.000Z')
      vi.useFakeTimers({ toFake: ['Date'] })
      const kosFixture = await makeKos([{ n: 'X1', type: 'Standar' }])
      const student = await newStudent()
      setSystemTime(holdStart.toISOString())
      const approved = await approveApplication(student.id, kosFixture.room('X1').id, {
        startDate: '2026-11-12',
      })
      const expiresAt = requireValue(approved.tenancy.expiresAt, 'tenancy expiresAt')
      expect(expiresAt.getTime()).toBe(holdStart.getTime() + DAY_MS)
      const applyFor = (userId: string) =>
        callerFor(userId).application.create({
          roomId: kosFixture.room('X1').id,
          startDate: '2026-11-12',
          durationMonths: DURATION_MONTHS,
        })

      vi.setSystemTime(new Date(holdStart.getTime() + DAY_MS - 1))
      const early = await newStudent()
      const earlyError = await captureError(applyFor(early.id))
      expect(earlyError?.code).toBe('CONFLICT')

      vi.setSystemTime(new Date(holdStart.getTime() + DAY_MS))
      const mine = await callerFor(student.id).booking.mine()
      expect(mine[0]?.invoices[0]?.canPay).toBe(false)
      expect(mine[0]?.endCause).toBe('HOLD_LAPSED')
      const late = await newStudent()
      const lateApplication = await applyFor(late.id)
      expect(lateApplication.status).toBe('PENDING')
    },
  )
})

describe('booking.mine exposes why a tenancy ended', () => {
  it('endCause covers lapsed, owner-cancelled, moved-out, stale pending, live', async () => {
    const holdStart = new Date('2026-11-10T03:00:00.000Z')
    vi.useFakeTimers({ toFake: ['Date'] })
    setSystemTime(holdStart.toISOString())
    const kosFixture = await makeKos([{ n: 'E1', type: 'Standar' }])
    const student = await newStudent()
    const roomId = kosFixture.room('E1').id
    const createTenancy = (data: {
      status: 'ENDED' | 'PENDING' | 'ACTIVE'
      expiresAt: Date | null
      endedAt?: Date | null
    }) =>
      prisma.tenancy.create({
        data: {
          roomId,
          userId: student.id,
          startDate: holdStart,
          durationMonths: DURATION_MONTHS,
          ...data,
        },
      })
    const startMs = holdStart.getTime()
    const lapsed = await createTenancy({
      status: 'ENDED',
      expiresAt: new Date(startMs - 2 * HOUR_MS),
      endedAt: new Date(startMs - HOUR_MS),
    })
    const cancelled = await createTenancy({
      status: 'ENDED',
      expiresAt: new Date(startMs + 20 * HOUR_MS),
      endedAt: new Date(startMs - HOUR_MS),
    })
    const movedOut = await createTenancy({
      status: 'ENDED',
      expiresAt: null,
      endedAt: new Date(startMs - HOUR_MS),
    })
    const stale = await createTenancy({ status: 'PENDING', expiresAt: new Date(startMs - 1) })

    const mine = await callerFor(student.id).booking.mine()

    const findEndCause = (id: string) => {
      const entry = requireValue(
        mine.find((tenancy) => tenancy.id === id),
        `tenancy ${id}`,
      )
      return entry.endCause
    }
    const causes = [
      findEndCause(lapsed.id),
      findEndCause(cancelled.id),
      findEndCause(movedOut.id),
      findEndCause(stale.id),
    ]
    expect(causes).toEqual(['HOLD_LAPSED', 'CANCELLED_BY_OWNER', 'MOVED_OUT', 'HOLD_LAPSED'])
    await prisma.tenancy.update({
      where: { id: stale.id },
      data: { status: 'ACTIVE', expiresAt: null },
    })
    const afterActivation = await callerFor(student.id).booking.mine()
    const liveTenancy = requireValue(
      afterActivation.find((tenancy) => tenancy.id === stale.id),
      'live tenancy',
    )
    expect(liveTenancy.endCause).toBeNull()
  })
})

describe('refundReason reaches the tenant', () => {
  it('booking.mine and payment.status carry the refund reason', async () => {
    const kosFixture = await makeKos([{ n: 'R1', type: 'Standar' }])
    const student = await newStudent()
    const approved = await approveApplication(student.id, kosFixture.room('R1').id)
    const payment = await prisma.payment.create({
      data: {
        invoiceId: approved.invoiceId,
        provider: 'XENDIT',
        amount: approved.invoice.amount,
        status: 'REFUND_PENDING',
      },
    })
    await prisma.paymentRefund.create({
      data: {
        paymentId: payment.id,
        referenceId: `ref-${payment.id}`,
        amount: payment.amount,
        reason: 'HOLD_EXPIRED',
      },
    })
    const studentCaller = callerFor(student.id)

    const status = await studentCaller.payment.status({ paymentId: payment.id })
    const mine = await studentCaller.booking.mine()

    expect(status.refundReason).toBe('HOLD_EXPIRED')
    expect(mine[0]?.invoices[0]?.latestPayment?.refundReason).toBe('HOLD_EXPIRED')
  })
})

describe('rejecting the offeree application passes the room on at once', () => {
  it('offers the room to the next waiter inside decide', async () => {
    const kosFixture = await makeKos([{ n: 'W1', type: 'Standar' }])
    const tenancyId = await occupy(kosFixture.room('W1').id)
    const firstWaiter = await newStudent()
    const secondWaiter = await newStudent()
    const firstEntry = await callerFor(firstWaiter.id).waitlist.join({
      kosId: kosFixture.kos.id,
      roomType: null,
    })
    await prisma.waitlistEntry.update({
      where: { id: firstEntry.id },
      data: { createdAt: new Date(Date.now() - WAITING_HEAD_START_MS) },
    })
    const secondEntry = await callerFor(secondWaiter.id).waitlist.join({
      kosId: kosFixture.kos.id,
      roomType: null,
    })
    await kosFixture.owner.tenancy.end({ kosId: kosFixture.kos.id, tenancyId })
    const firstAfterEnd = await prisma.waitlistEntry.findUniqueOrThrow({
      where: { id: firstEntry.id },
    })
    expect(firstAfterEnd.status).toBe('OFFERED')
    const application = await callerFor(firstWaiter.id).application.create({
      roomId: kosFixture.room('W1').id,
      startDate: startIn(START_OFFSET_DAYS),
      durationMonths: DURATION_MONTHS,
    })

    await callerFor(kosFixture.ownerUserId).application.decide({
      kosId: kosFixture.kos.id,
      applicationId: application.id,
      decision: 'REJECT',
    })

    const secondAfter = await prisma.waitlistEntry.findUniqueOrThrow({
      where: { id: secondEntry.id },
    })
    const firstAfter = await prisma.waitlistEntry.findUniqueOrThrow({
      where: { id: firstEntry.id },
    })
    expect(secondAfter.status).toBe('OFFERED')
    expect(firstAfter.status).toBe('EXPIRED')
  })
})
