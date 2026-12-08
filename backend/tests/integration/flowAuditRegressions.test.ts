import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { addDays, todayWIB } from '@kobo/shared/domain'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { actionReport } from '../../src/matching/safety.ts'
import {
  approveApplication,
  caller,
  callerFor,
  cash,
  newStudent,
  prisma,
  request,
  storage,
  vacantRoom,
} from '../helpers.ts'
import { err, newOwner, startIn, verifyAtCampus } from './gap-helpers.ts'

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const DEFAULT_LAT = -6.2017
const DEFAULT_LNG = 106.7819
const JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
])

beforeEach(() => resetDb(prisma))

async function errorCodeOf(promise: Promise<unknown>) {
  return (await err(promise))?.code
}

async function clearMatchingTables() {
  await prisma.partnerMessage.deleteMany()
  await prisma.connectionReadState.deleteMany()
  await prisma.sharedShortlistItem.deleteMany()
  await prisma.userReport.deleteMany()
  await prisma.userBlock.deleteMany()
  await prisma.partnerConnection.deleteMany()
  await prisma.partnerRequest.deleteMany()
  await prisma.matchingProfile.deleteMany()
}

let matchSequence = 0

async function createMatchUser(
  profileOverrides: Record<string, unknown> = {},
  options: { isDemo?: boolean; isVerified?: boolean; hasAccount?: boolean; ageDays?: number } = {},
) {
  const sequenceNumber = ++matchSequence
  const student = await newStudent()

  if (options.isVerified !== false) {
    await verifyAtCampus(student.id)
  }
  if (options.isDemo) {
    await prisma.user.update({ where: { id: student.id }, data: { isDemo: true } })
  }
  if (options.hasAccount) {
    await prisma.account.create({
      data: { userId: student.id, accountId: student.email, providerId: 'credential' },
    })
  }

  const matchingCaller = callerFor(student.id, { isDemo: options.isDemo }).matching
  const profile = await matchingCaller.profile.upsert({
    displayName: `Peserta ${sequenceNumber}`,
    gender: 'PEREMPUAN',
    birthYear: new Date().getUTCFullYear() - 22,
    budgetMin: 1_000_000,
    budgetMax: 2_000_000,
    anchorLat: DEFAULT_LAT,
    anchorLng: DEFAULT_LNG,
    anchorLabel: 'BINUS Anggrek',
    moveInDate: startIn(30),
    smoking: 'TIDAK_MEROKOK_TOLERAN',
    ...profileOverrides,
  })

  const ageDays = options.ageDays ?? 3
  if (ageDays > 0) {
    await prisma.matchingProfile.update({
      where: { id: profile.id },
      data: { createdAt: new Date(Date.now() - ageDays * DAY_MS) },
    })
  }

  return { id: student.id, profileId: profile.id, caller: matchingCaller }
}

async function connectPair(firstUserId: string, secondUserId: string) {
  const partnerRequest = await prisma.partnerRequest.create({
    data: {
      fromUserId: firstUserId,
      toUserId: secondUserId,
      status: 'ACCEPTED',
      expiresAt: new Date(Date.now() + 14 * DAY_MS),
      decidedAt: new Date(),
    },
  })
  const [userAId, userBId] = [firstUserId, secondUserId].sort() as [string, string]
  return prisma.partnerConnection.create({
    data: { userAId, userBId, requestId: partnerRequest.id },
  })
}

function createPendingRequest(fromUserId: string, toUserId: string) {
  return prisma.partnerRequest.create({
    data: {
      fromUserId,
      toUserId,
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 14 * DAY_MS),
    },
  })
}

async function makeFullOneRoomKos(district = 'Kemanggisan') {
  const owner = await newOwner()
  const kos = await prisma.kos.create({
    data: {
      slug: `regression-kos-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: 'Kos Regresi',
      gender: 'CAMPUR',
      address: 'Jl. Regresi No. 1',
      district,
      city: 'Jakarta Barat',
      lat: DEFAULT_LAT,
      lng: DEFAULT_LNG,
      electricityType: 'INCLUDED',
      ownerId: owner.ownerId,
      rooms: {
        create: [
          {
            roomNumber: 'R1',
            floor: 1,
            type: 'Standar',
            size: '3 x 3 m',
            bedType: 'Single Bed',
            priceMonthly: 1_500_000,
          },
        ],
      },
    },
    include: { rooms: true },
  })
  const room = kos.rooms[0]
  if (!room) {
    throw new Error('Expected room to be created')
  }

  const tenant = await newStudent()
  const tenancy = await prisma.tenancy.create({
    data: {
      roomId: room.id,
      userId: tenant.id,
      status: 'ACTIVE',
      startDate: new Date(),
      durationMonths: 6,
    },
  })
  await prisma.room.update({ where: { id: room.id }, data: { occupancy: 'OCCUPIED' } })

  return {
    kos,
    room,
    tenancy,
    ownerUserId: owner.userId,
    ownerId: owner.ownerId,
    ownerCaller: owner.c,
  }
}

describe('hidden/actioned matching user lock', () => {
  beforeEach(clearMatchingTables)

  it('blocks setActive(true), request.send (FORBIDDEN), and request.accept (NOT_FOUND) when hiddenByReportsAt is set', async () => {
    const hidden = await createMatchUser()
    const peer = await createMatchUser()
    const incoming = await createPendingRequest(peer.id, hidden.id)

    await prisma.matchingProfile.update({
      where: { id: hidden.profileId },
      data: { hiddenByReportsAt: new Date(), active: false },
    })

    expect(await errorCodeOf(hidden.caller.profile.setActive({ active: true }))).toBe('FORBIDDEN')

    const sendError = await err(hidden.caller.request.send({ profileId: peer.profileId }))
    expect(sendError?.code).toBe('FORBIDDEN')
    expect(sendError?.message).toContain('disembunyikan karena laporan')

    expect(await errorCodeOf(hidden.caller.request.accept({ requestId: incoming.id }))).toBe(
      'NOT_FOUND',
    )
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: incoming.id } })).status,
    ).toBe('PENDING')
  })

  it('3-report auto-hide cancels existing PENDING requests both ways', async () => {
    const target = await createMatchUser()
    const reporters = [await createMatchUser(), await createMatchUser(), await createMatchUser()]
    const bystanderIn = await createMatchUser()
    const bystanderOut = await createMatchUser()

    for (const reporter of reporters) {
      await connectPair(reporter.id, target.id)
    }
    const incomingRequest = await createPendingRequest(bystanderIn.id, target.id)
    const outgoingRequest = await createPendingRequest(target.id, bystanderOut.id)

    for (const reporter of reporters) {
      await reporter.caller.safety.report({ profileId: target.profileId, reason: 'PROFIL_PALSU' })
    }

    const targetProfile = await prisma.matchingProfile.findUniqueOrThrow({
      where: { id: target.profileId },
    })
    expect(targetProfile.active).toBe(false)
    expect(targetProfile.hiddenByReportsAt).not.toBeNull()
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: incomingRequest.id } })).status,
    ).toBe('CANCELLED')
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: outgoingRequest.id } })).status,
    ).toBe('CANCELLED')
  })

  it('actionReport cancels PENDING requests and ends live connections with endReason BLOCKED', async () => {
    const target = await createMatchUser()
    const reporter = await createMatchUser()
    const partner = await createMatchUser()
    const bystanderIn = await createMatchUser()
    const bystanderOut = await createMatchUser()

    const firstConnection = await connectPair(reporter.id, target.id)
    const secondConnection = await connectPair(partner.id, target.id)
    const incomingRequest = await createPendingRequest(bystanderIn.id, target.id)
    const outgoingRequest = await createPendingRequest(target.id, bystanderOut.id)

    await reporter.caller.safety.report({
      profileId: target.profileId,
      reason: 'KONTEN_TIDAK_PANTAS',
      detail: 'Pesan tidak pantas',
    })
    const report = await prisma.userReport.findFirstOrThrow({
      where: { reporterId: reporter.id, reportedId: target.id },
    })

    const result = await actionReport(prisma, report.id, { reviewer: 'qa', note: 'terbukti' })
    expect(result.closed).toBe(1)

    const targetProfile = await prisma.matchingProfile.findUniqueOrThrow({
      where: { id: target.profileId },
    })
    expect(targetProfile.active).toBe(false)
    expect(targetProfile.hiddenByReportsAt).not.toBeNull()
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: incomingRequest.id } })).status,
    ).toBe('CANCELLED')
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: outgoingRequest.id } })).status,
    ).toBe('CANCELLED')
    expect(
      await prisma.partnerConnection.findUniqueOrThrow({ where: { id: firstConnection.id } }),
    ).toMatchObject({
      endedAt: expect.any(Date),
      endedById: null,
      endReason: 'BLOCKED',
    })
    expect(
      await prisma.partnerConnection.findUniqueOrThrow({ where: { id: secondConnection.id } }),
    ).toMatchObject({
      endedAt: expect.any(Date),
      endedById: null,
      endReason: 'BLOCKED',
    })
  })
})

describe('real<->demo isolation and hardFilter in matching', () => {
  beforeEach(clearMatchingTables)

  it('returns NOT_FOUND when a real verified student targets a demo matching profile', async () => {
    const real = await createMatchUser()
    const demo = await createMatchUser({}, { isDemo: true })

    expect(await errorCodeOf(real.caller.detail({ profileId: demo.profileId }))).toBe('NOT_FOUND')
    expect(await errorCodeOf(real.caller.request.send({ profileId: demo.profileId }))).toBe(
      'NOT_FOUND',
    )
  })

  it('hides real signed-up users (with Account row) from demo viewers under DEMO_ISOLATION=1', async () => {
    const previousDemoIsolation = process.env.DEMO_ISOLATION
    process.env.DEMO_ISOLATION = '1'

    try {
      const demoViewer = await createMatchUser({}, { isDemo: true })
      const realSignedUp = await createMatchUser({}, { hasAccount: true })

      const discovery = await demoViewer.caller.discover()
      expect(discovery.items.some((item) => item.profileId === realSignedUp.profileId)).toBe(false)
      expect(
        await errorCodeOf(demoViewer.caller.detail({ profileId: realSignedUp.profileId })),
      ).toBe('NOT_FOUND')
      expect(
        await errorCodeOf(demoViewer.caller.request.send({ profileId: realSignedUp.profileId })),
      ).toBe('NOT_FOUND')
    } finally {
      if (previousDemoIsolation === undefined) {
        delete process.env.DEMO_ISOLATION
      } else {
        process.env.DEMO_ISOLATION = previousDemoIsolation
      }
    }
  })

  it('returns NOT_FOUND on detail and request.send when smoking, budget, or distance (> other.radiusKm) violates hardFilter', async () => {
    const viewer = await createMatchUser({
      smoking: 'MEROKOK',
      budgetMin: 1_000_000,
      budgetMax: 1_500_000,
      radiusKm: 10,
    })
    const badSmoking = await createMatchUser({ smoking: 'TIDAK_MAU_PEROKOK' })
    const badBudget = await createMatchUser({
      smoking: 'MEROKOK',
      budgetMin: 2_000_000,
      budgetMax: 3_000_000,
    })
    const badDistance = await createMatchUser({
      smoking: 'MEROKOK',
      anchorLat: DEFAULT_LAT + 0.03,
      radiusKm: 2,
    })

    for (const target of [badSmoking, badBudget, badDistance]) {
      expect(await errorCodeOf(viewer.caller.detail({ profileId: target.profileId }))).toBe(
        'NOT_FOUND',
      )
      expect(await errorCodeOf(viewer.caller.request.send({ profileId: target.profileId }))).toBe(
        'NOT_FOUND',
      )
    }
  })
})

describe('sign-up whitespace name and invalid WhatsApp', () => {
  it('rejects whitespace-only name and invalid WhatsApp with 400 INVALID_PROFILE', async () => {
    const nameResponse = await request('/api/auth/sign-up/email', {
      body: { name: '   ', email: 'ws-name@example.com', password: 'Sandi-rahasia-123' },
    })
    expect(nameResponse.status).toBe(400)
    expect((await nameResponse.json()) as { code?: string }).toMatchObject({
      code: 'INVALID_PROFILE',
    })

    const phoneResponse = await request('/api/auth/sign-up/email', {
      body: {
        name: 'Sari',
        email: 'bad-wa@example.com',
        password: 'Sandi-rahasia-123',
        phone: '123',
      },
    })
    expect(phoneResponse.status).toBe(400)
    const phoneBody = (await phoneResponse.json()) as { code?: string; message?: string }
    expect(phoneBody.code).toBe('INVALID_PROFILE')
    expect(phoneBody.message).toContain('Nomor WhatsApp tidak valid')

    expect(
      await prisma.user.count({
        where: { email: { in: ['ws-name@example.com', 'bad-wa@example.com'] } },
      }),
    ).toBe(0)
  })
})

describe('discover radius widen', () => {
  beforeEach(clearMatchingTables)

  it('returns TOO_NARROW with widenHint { radiusKm: 3, extra: 1 } and finds candidate when maxDistanceKm=3', async () => {
    const viewer = await createMatchUser({ radiusKm: 1 })
    const candidate = await createMatchUser({ anchorLat: DEFAULT_LAT + 0.02, radiusKm: 5 })

    const narrow = await viewer.caller.discover()
    expect(narrow).toMatchObject({
      items: [],
      nextCursor: null,
      emptyReason: 'TOO_NARROW',
      widenHint: { radiusKm: 3, extra: 1 },
    })

    const widened = await viewer.caller.discover({ maxDistanceKm: 3 })
    expect(widened.emptyReason).toBeNull()
    expect(widened.items.map((item) => item.profileId)).toEqual([candidate.profileId])
  })
})

describe('owner revoke clears APPROVED documents', () => {
  it('resets status to BELUM_KIRIM, attempts to 0, and marks APPROVED OwnerDocuments REJECTED', async () => {
    const owner = await newOwner()
    const user = await prisma.user.findUniqueOrThrow({ where: { id: owner.userId } })
    await prisma.ownerProfile.update({
      where: { userId: owner.userId },
      data: { verificationAttempts: 2 },
    })
    await prisma.ownerDocument.createMany({
      data: [
        {
          userId: owner.userId,
          kind: 'KTP',
          key: `private/owner-docs/${owner.userId}/ktp.jpg`,
          contentType: 'image/jpeg',
          status: 'APPROVED',
          consentAt: new Date(),
          decidedAt: new Date(),
          reviewer: 'qa',
        },
        {
          userId: owner.userId,
          kind: 'SHM',
          key: `private/owner-docs/${owner.userId}/shm.pdf`,
          contentType: 'application/pdf',
          status: 'APPROVED',
          consentAt: new Date(),
          decidedAt: new Date(),
          reviewer: 'qa',
        },
      ],
    })

    const output = execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/approve-owner.ts', 'revoke', user.email],
      {
        cwd: BACKEND_DIR,
        env: {
          ...process.env,
          DATABASE_URL:
            process.env.TEST_DATABASE_URL ?? 'postgresql://kobo:kobo@127.0.0.1:5433/kobo_test',
        },
        encoding: 'utf8',
        timeout: 60_000,
      },
    )

    expect(output).toContain(`Hidden: ${user.email}`)
    const profile = await prisma.ownerProfile.findUniqueOrThrow({ where: { userId: owner.userId } })
    expect(profile.verificationStatus).toBe('BELUM_KIRIM')
    expect(profile.verificationAttempts).toBe(0)
    expect(profile.approvedAt).toBeNull()

    const docs = await prisma.ownerDocument.findMany({ where: { userId: owner.userId } })
    expect(docs).toHaveLength(2)
    expect(docs.every((doc) => doc.status === 'REJECTED')).toBe(true)
  })
})

describe('waitlist decline/leave/remove withdraws linked PENDING application and kosQueries live offer SQL', () => {
  it('holds availableRooms=0 past offerExpiresAt while application is PENDING, and withdraws application on decline/remove/leave', async () => {
    const uniqueDistrict = 'KemanggisanWaitlistAudit'
    const fixture = await makeFullOneRoomKos(uniqueDistrict)
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    const thirdStudent = await newStudent()
    const fourthStudent = await newStudent()

    const firstEntry = await callerFor(firstStudent.id).waitlist.join({
      kosId: fixture.kos.id,
      roomType: null,
    })
    const secondEntry = await callerFor(secondStudent.id).waitlist.join({
      kosId: fixture.kos.id,
      roomType: null,
    })
    const thirdEntry = await callerFor(thirdStudent.id).waitlist.join({
      kosId: fixture.kos.id,
      roomType: null,
    })
    const fourthEntry = await callerFor(fourthStudent.id).waitlist.join({
      kosId: fixture.kos.id,
      roomType: null,
    })

    await fixture.ownerCaller.owner.tenancy.end({
      kosId: fixture.kos.id,
      tenancyId: fixture.tenancy.id,
    })

    const firstApplication = await callerFor(firstStudent.id).application.create({
      roomId: fixture.room.id,
      startDate: startIn(3),
      durationMonths: 3,
    })
    const firstStatus = await callerFor(firstStudent.id).waitlist.status({
      kosId: fixture.kos.id,
    })
    expect(firstStatus.mine).toMatchObject({
      id: firstEntry.id,
      status: 'OFFERED',
      applicationId: firstApplication.id,
      applicationStatus: 'PENDING',
    })

    await prisma.waitlistEntry.update({
      where: { id: firstEntry.id },
      data: { offerExpiresAt: new Date(Date.now() - HOUR_MS) },
    })
    const cards = await caller.kos.search({ q: uniqueDistrict })
    expect(cards.find((card) => card.id === fixture.kos.id)?.availableRooms).toBe(0)

    await callerFor(firstStudent.id).waitlist.decline({ entryId: firstEntry.id })
    expect(
      (await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: firstEntry.id } })).status,
    ).toBe('DECLINED')
    expect(
      (await prisma.rentalApplication.findUniqueOrThrow({ where: { id: firstApplication.id } }))
        .status,
    ).toBe('WITHDRAWN')
    expect(
      (await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: secondEntry.id } })).status,
    ).toBe('OFFERED')

    const secondApplication = await callerFor(secondStudent.id).application.create({
      roomId: fixture.room.id,
      startDate: startIn(3),
      durationMonths: 3,
    })
    await fixture.ownerCaller.owner.waitlist.remove({
      kosId: fixture.kos.id,
      entryId: secondEntry.id,
    })
    expect(
      (await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: secondEntry.id } })).status,
    ).toBe('REMOVED')
    expect(
      (await prisma.rentalApplication.findUniqueOrThrow({ where: { id: secondApplication.id } }))
        .status,
    ).toBe('WITHDRAWN')
    expect(
      (await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: thirdEntry.id } })).status,
    ).toBe('OFFERED')

    const thirdApplication = await callerFor(thirdStudent.id).application.create({
      roomId: fixture.room.id,
      startDate: startIn(3),
      durationMonths: 3,
    })
    await callerFor(thirdStudent.id).waitlist.leave({ entryId: thirdEntry.id })
    expect(
      (await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: thirdEntry.id } })).status,
    ).toBe('LEFT')
    expect(
      (await prisma.rentalApplication.findUniqueOrThrow({ where: { id: thirdApplication.id } }))
        .status,
    ).toBe('WITHDRAWN')
    expect(
      (await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: fourthEntry.id } })).status,
    ).toBe('OFFERED')
  })
})

describe('booking.mine returns agreedMonthlyRent', () => {
  it('preserves agreedMonthlyRent after room.priceMonthly increases', async () => {
    const owner = await newOwner()
    const kos = await prisma.kos.create({
      data: {
        slug: `locked-rent-${Date.now()}`,
        name: 'Kos Harga Terkunci',
        gender: 'CAMPUR',
        address: 'Jl. Harga',
        district: 'Palmerah',
        city: 'Jakarta Barat',
        lat: DEFAULT_LAT,
        lng: DEFAULT_LNG,
        electricityType: 'INCLUDED',
        ownerId: owner.ownerId,
        rooms: {
          create: [
            {
              roomNumber: 'H1',
              floor: 1,
              type: 'Standar',
              size: '3 x 3 m',
              bedType: 'Single Bed',
              priceMonthly: 1_500_000,
            },
          ],
        },
      },
      include: { rooms: true },
    })
    const room = kos.rooms[0]
    if (!room) {
      throw new Error('Expected room to be created')
    }
    const student = await newStudent()
    await approveApplication(student.id, room.id, { startDate: startIn(3), durationMonths: 3 })

    await prisma.room.update({ where: { id: room.id }, data: { priceMonthly: 2_200_000 } })

    const bookings = await callerFor(student.id).booking.mine()
    expect(bookings).toHaveLength(1)
    expect(bookings[0]?.room.priceMonthly).toBe(1_500_000)
  })
})

describe('owner.tenant.tenantProfile ignores lapsed holds', () => {
  it('ignores UNPAID past-due invoices on ENDED holds and counts ACTIVE overdue invoices', async () => {
    const firstRoom = await vacantRoom(0)
    const secondRoom = await vacantRoom(1)
    const firstOwner = await prisma.ownerProfile.findFirstOrThrow({
      where: { kos: { some: { id: firstRoom.kosId } } },
    })
    const secondOwner = await prisma.ownerProfile.findFirstOrThrow({
      where: { kos: { some: { id: secondRoom.kosId } } },
    })
    const student = await newStudent()
    const pastDue = new Date(`${addDays(todayWIB(new Date()), -3)}T00:00:00Z`)

    const lapsed = await prisma.tenancy.create({
      data: {
        roomId: firstRoom.id,
        userId: student.id,
        status: 'ENDED',
        startDate: new Date(),
        durationMonths: 3,
        expiresAt: new Date(Date.now() - 2 * HOUR_MS),
        endedAt: new Date(Date.now() - HOUR_MS),
      },
    })
    await prisma.invoice.create({
      data: {
        tenancyId: lapsed.id,
        periodStart: pastDue,
        dueDate: pastDue,
        amount: 1_500_000,
        rentAmount: 1_500_000,
        discountAmount: 0,
        applicationFeeAmount: 0,
        ownerReceivableAmount: 1_500_000,
        gatewayFeeBearer: 'PLATFORM',
        status: 'UNPAID',
      },
    })

    const profileBefore = await callerFor(firstOwner.userId).owner.tenant.tenantProfile({
      kosId: firstRoom.kosId,
      tenancyId: lapsed.id,
    })
    expect(profileBefore.payments.overdue).toBe(0)

    const active = await prisma.tenancy.create({
      data: {
        roomId: secondRoom.id,
        userId: student.id,
        status: 'ACTIVE',
        startDate: new Date(),
        durationMonths: 3,
      },
    })
    await prisma.invoice.create({
      data: {
        tenancyId: active.id,
        periodStart: pastDue,
        dueDate: pastDue,
        amount: 1_500_000,
        rentAmount: 1_500_000,
        discountAmount: 0,
        applicationFeeAmount: 0,
        ownerReceivableAmount: 1_500_000,
        gatewayFeeBearer: 'PLATFORM',
        status: 'UNPAID',
      },
    })

    const profileAfter = await callerFor(secondOwner.userId).owner.tenant.tenantProfile({
      kosId: secondRoom.kosId,
      tenancyId: active.id,
    })
    expect(profileAfter.payments.overdue).toBe(1)
  })
})

describe('waitlist.status hides unapproved and archived kos', () => {
  it('throws NOT_FOUND to public/students for unapproved owner kos while allowing its owner, and hides archived kos', async () => {
    const fixture = await makeFullOneRoomKos()
    const student = await newStudent()

    await prisma.ownerProfile.update({
      where: { id: fixture.ownerId },
      data: { verificationStatus: 'BELUM_KIRIM', approvedAt: null },
    })
    expect(await errorCodeOf(caller.waitlist.status({ kosId: fixture.kos.id }))).toBe('NOT_FOUND')
    expect(
      await errorCodeOf(callerFor(student.id).waitlist.status({ kosId: fixture.kos.id })),
    ).toBe('NOT_FOUND')
    expect((await fixture.ownerCaller.waitlist.status({ kosId: fixture.kos.id })).full).toBe(true)

    await prisma.ownerProfile.update({
      where: { id: fixture.ownerId },
      data: { verificationStatus: 'DISETUJUI', approvedAt: new Date() },
    })
    await prisma.kos.update({ where: { id: fixture.kos.id }, data: { archivedAt: new Date() } })
    expect(await errorCodeOf(caller.waitlist.status({ kosId: fixture.kos.id }))).toBe('NOT_FOUND')
    expect(
      await errorCodeOf(callerFor(student.id).waitlist.status({ kosId: fixture.kos.id })),
    ).toBe('NOT_FOUND')
    expect(await errorCodeOf(fixture.ownerCaller.waitlist.status({ kosId: fixture.kos.id }))).toBe(
      'NOT_FOUND',
    )
  })
})

describe('ktmConfirm deletes unowned private file on bad campus', () => {
  it('throws BAD_REQUEST and removes the private object when campusId does not exist', async () => {
    const student = await newStudent()
    const verificationCaller = callerFor(student.id).studentVerification
    const presign = await verificationCaller.ktmPresign({
      contentType: 'image/jpeg',
      contentLength: JPEG_BYTES.byteLength,
    })
    storage.putPrivate(presign.key, JPEG_BYTES, 'image/jpeg')
    expect(await storage.headPrivate(presign.key)).not.toBeNull()

    const confirmCode = await errorCodeOf(
      verificationCaller.ktmConfirm({
        key: presign.key,
        campusId: 'nope',
        nim: '2501234567',
        nameOnCard: 'Tester',
        consent: true,
      }),
    )

    expect(confirmCode).toBe('BAD_REQUEST')
    expect(await storage.headPrivate(presign.key)).toBeNull()
  })
})

describe('kuitansi.get returns viewerRole', () => {
  it('returns TENANT to the paying tenant and OWNER to the kos owner', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    const booked = await approveApplication(student.id, room.id, {
      startDate: startIn(2),
      durationMonths: 3,
    })
    const owner = await prisma.ownerProfile.findFirstOrThrow({
      where: { kos: { some: { id: room.kosId } } },
    })
    const paid = await callerFor(owner.userId).payment.recordManual(
      await cash(room.kosId, booked.invoiceId),
    )

    const tenantView = await callerFor(student.id).kuitansi.get({ receiptNo: paid.receiptNumber })
    expect(tenantView.viewerRole).toBe('TENANT')

    const ownerView = await callerFor(owner.userId).kuitansi.get({ receiptNo: paid.receiptNumber })
    expect(ownerView.viewerRole).toBe('OWNER')
  })
})
