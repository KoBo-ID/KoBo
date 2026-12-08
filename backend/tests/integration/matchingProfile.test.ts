import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { callerFor, newStudent, prisma } from '../helpers.ts'
import { err, newOwner, startIn, verifyAtCampus } from './gap-helpers.ts'

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

const CORE_PROFILE = {
  displayName: 'Rani',
  gender: 'PEREMPUAN' as const,
  birthYear: 2004,
  budgetMin: 1_000_000,
  budgetMax: 2_000_000,
  anchorLat: -6.2017,
  anchorLng: 106.7819,
  anchorLabel: 'BINUS Anggrek',
  moveInDate: startIn(30),
  smoking: 'TIDAK_MEROKOK_TOLERAN' as const,
}

beforeEach(async () => {
  await resetDb(prisma)
  await prisma.matchingProfile.deleteMany()
})

const canSendRequests = (profile: unknown) =>
  (profile as { canSendRequests: boolean }).canSendRequests

async function createVerifiedStudent(overrides: { isDemo?: boolean } = {}) {
  const student = await newStudent()
  await verifyAtCampus(student.id)

  if (overrides.isDemo) {
    await prisma.user.update({ where: { id: student.id }, data: { isDemo: true } })
  }

  return { id: student.id, matching: callerFor(student.id, { isDemo: overrides.isDemo }).matching }
}

describe('matching guard', () => {
  it('refuses an unverified student with FORBIDDEN', async () => {
    const student = await newStudent()
    const matching = callerFor(student.id).matching

    const getError = await err(matching.profile.get())
    const upsertError = await err(matching.profile.upsert(CORE_PROFILE))
    const discoverError = await err(matching.discover())

    expect(getError?.code).toBe('FORBIDDEN')
    expect(upsertError?.code).toBe('FORBIDDEN')
    expect(discoverError?.code).toBe('FORBIDDEN')
    expect(await prisma.matchingProfile.count()).toBe(0)
  })

  it('refuses an owner who is not a verified student', async () => {
    const owner = await newOwner()

    const getError = await err(owner.c.matching.profile.get())
    const detailError = await err(owner.c.matching.detail({ profileId: 'x' }))

    expect(getError?.code).toBe('FORBIDDEN')
    expect(detailError?.code).toBe('FORBIDDEN')
  })

  it('refuses a student whose verification has expired', async () => {
    const student = await newStudent()
    await verifyAtCampus(student.id, 'binus-syahdan', new Date(Date.now() - 1000))

    const getError = await err(callerFor(student.id).matching.profile.get())

    expect(getError?.code).toBe('FORBIDDEN')
  })

  it('lets a demo account in without verification', async () => {
    const student = await newStudent()
    await prisma.user.update({ where: { id: student.id }, data: { isDemo: true } })

    const profile = await callerFor(student.id, { isDemo: true }).matching.profile.get()

    expect(profile).toBeNull()
  })
})

describe('profile CRUD (own row only)', () => {
  it('get is null before a profile exists', async () => {
    const student = await createVerifiedStudent()

    const profile = await student.matching.profile.get()

    expect(profile).toBeNull()
  })

  it('upsert creates an active profile from the core fields with defaults and copies the verified campus', async () => {
    const student = await createVerifiedStudent()

    const profile = await student.matching.profile.upsert(CORE_PROFILE)

    expect(profile).toMatchObject({
      active: true,
      campusId: 'binus-syahdan',
      radiusKm: 3,
      durationMonths: 12,
      roomShare: 2,
      kosType: 'PUTRI',
      sleep: 'BEBAS',
      intro: '',
      pausedAt: null,
    })
    expect(canSendRequests(profile)).toBe(false)
    expect(await student.matching.profile.get()).toMatchObject({
      id: profile.id,
      displayName: 'Rani',
    })
  })

  it('upsert again updates the same row and keeps an explicit kosType', async () => {
    const student = await createVerifiedStudent()

    const first = await student.matching.profile.upsert({ ...CORE_PROFILE, kosType: 'CAMPUR' })
    const second = await student.matching.profile.upsert({
      ...CORE_PROFILE,
      displayName: 'Rani B',
      radiusKm: 5,
    })

    expect(second.id).toBe(first.id)
    expect(second).toMatchObject({ displayName: 'Rani B', radiusKm: 5, kosType: 'CAMPUR' })
    expect(await prisma.matchingProfile.count()).toBe(1)
  })

  it('refuses contact info in the intro and under-18 birth years', async () => {
    const student = await createVerifiedStudent()

    const phoneError = await err(
      student.matching.profile.upsert({ ...CORE_PROFILE, intro: 'WA saya 081234567890' }),
    )
    const emailError = await err(
      student.matching.profile.upsert({ ...CORE_PROFILE, intro: 'email rani@kampus.ac.id' }),
    )
    const underageError = await err(
      student.matching.profile.upsert({
        ...CORE_PROFILE,
        birthYear: new Date().getUTCFullYear() - 17,
      }),
    )

    expect(phoneError?.code).toBe('BAD_REQUEST')
    expect(emailError?.code).toBe('BAD_REQUEST')
    expect(underageError?.code).toBe('BAD_REQUEST')
    expect(await prisma.matchingProfile.count()).toBe(0)
  })

  it('acts on the caller row only', async () => {
    const firstStudent = await createVerifiedStudent()
    const secondStudent = await createVerifiedStudent()
    const firstProfile = await firstStudent.matching.profile.upsert(CORE_PROFILE)
    const secondProfile = await secondStudent.matching.profile.upsert({
      ...CORE_PROFILE,
      displayName: 'Budi',
      gender: 'LAKI_LAKI',
    })

    await firstStudent.matching.profile.setActive({ active: false })
    await firstStudent.matching.profile.setEmailOptOut({ emailOptOut: true })
    await firstStudent.matching.profile.markFound()
    await firstStudent.matching.profile.delete()

    expect(await prisma.matchingProfile.findUnique({ where: { id: firstProfile.id } })).toBeNull()
    const kept = await prisma.matchingProfile.findUniqueOrThrow({
      where: { id: secondProfile.id },
    })
    expect(kept).toMatchObject({
      active: true,
      emailOptOut: false,
      pausedAt: null,
      displayName: 'Budi',
    })
  })

  it('setActive toggles, resuming clears the pause; setEmailOptOut stores the flag', async () => {
    const student = await createVerifiedStudent()
    await student.matching.profile.upsert(CORE_PROFILE)

    const paused = await student.matching.profile.markFound()
    const deactivated = await student.matching.profile.setActive({ active: false })
    const resumed = await student.matching.profile.setActive({ active: true })
    const optedOut = await student.matching.profile.setEmailOptOut({ emailOptOut: true })

    expect(paused.pausedAt).not.toBeNull()
    expect(deactivated).toMatchObject({ active: false })
    expect(resumed).toMatchObject({ active: true, pausedAt: null })
    expect(optedOut.emailOptOut).toBe(true)
  })

  it('mutations without a profile are NOT_FOUND', async () => {
    const student = await createVerifiedStudent()

    const setActiveError = await err(student.matching.profile.setActive({ active: true }))
    const markFoundError = await err(student.matching.profile.markFound())
    const optOutError = await err(student.matching.profile.setEmailOptOut({ emailOptOut: true }))

    expect(setActiveError?.code).toBe('NOT_FOUND')
    expect(markFoundError?.code).toBe('NOT_FOUND')
    expect(optOutError?.code).toBe('NOT_FOUND')
  })

  it('a profile younger than 24 hours cannot send requests, an older one can', async () => {
    const student = await createVerifiedStudent()
    const profile = await student.matching.profile.upsert(CORE_PROFILE)

    expect(canSendRequests(profile)).toBe(false)

    await prisma.matchingProfile.update({
      where: { id: profile.id },
      data: { createdAt: new Date(Date.now() - 25 * HOUR_MS) },
    })

    expect(canSendRequests(await student.matching.profile.get())).toBe(true)
  })

  it('lastActiveAt is bumped at most once per hour', async () => {
    const student = await createVerifiedStudent()
    const profile = await student.matching.profile.upsert(CORE_PROFILE)
    const staleTimestamp = new Date(Date.now() - 2 * HOUR_MS)
    await prisma.matchingProfile.update({
      where: { id: profile.id },
      data: { lastActiveAt: staleTimestamp },
    })

    await student.matching.profile.get()
    const bumpedProfile = await prisma.matchingProfile.findUniqueOrThrow({
      where: { id: profile.id },
    })
    expect(bumpedProfile.lastActiveAt.getTime()).toBeGreaterThan(Date.now() - MINUTE_MS)

    const recentTimestamp = new Date(Date.now() - 10 * MINUTE_MS)
    await prisma.matchingProfile.update({
      where: { id: profile.id },
      data: { lastActiveAt: recentTimestamp },
    })

    await student.matching.profile.get()
    const unchangedProfile = await prisma.matchingProfile.findUniqueOrThrow({
      where: { id: profile.id },
    })
    expect(unchangedProfile.lastActiveAt.getTime()).toBe(recentTimestamp.getTime())
  })
})

describe('profile.delete and markFound cascades', () => {
  const createPartnerRequest = (
    fromUserId: string,
    toUserId: string,
    status: 'PENDING' | 'ACCEPTED' = 'PENDING',
  ) =>
    prisma.partnerRequest.create({
      data: {
        fromUserId,
        toUserId,
        status,
        expiresAt: new Date(Date.now() + 14 * DAY_MS),
      },
    })

  it('delete cancels pending requests both ways, ends live connections with PROFILE_DELETED, keeps messages', async () => {
    const primary = await createVerifiedStudent()
    const partner = await createVerifiedStudent()
    const outgoingTarget = await createVerifiedStudent()
    const incomingSender = await createVerifiedStudent()

    for (const participant of [primary, partner, outgoingTarget, incomingSender]) {
      await participant.matching.profile.upsert(CORE_PROFILE)
    }

    const accepted = await createPartnerRequest(partner.id, primary.id, 'ACCEPTED')
    const [lowerUserId, higherUserId] = [primary.id, partner.id].sort() as [string, string]
    const connection = await prisma.partnerConnection.create({
      data: { userAId: lowerUserId, userBId: higherUserId, requestId: accepted.id },
    })
    await prisma.partnerMessage.create({
      data: { connectionId: connection.id, senderId: partner.id, body: 'Halo' },
    })
    const outgoingRequest = await createPartnerRequest(primary.id, outgoingTarget.id)
    const incomingRequest = await createPartnerRequest(incomingSender.id, primary.id)
    const unrelatedRequest = await createPartnerRequest(outgoingTarget.id, incomingSender.id)

    const deleteResult = await primary.matching.profile.delete()

    expect(deleteResult).toEqual({ ok: true })
    expect(await prisma.matchingProfile.findUnique({ where: { userId: primary.id } })).toBeNull()
    expect(await prisma.matchingProfile.count()).toBe(3)
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: outgoingRequest.id } })).status,
    ).toBe('CANCELLED')
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: incomingRequest.id } })).status,
    ).toBe('CANCELLED')
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: unrelatedRequest.id } }))
        .status,
    ).toBe('PENDING')

    const ended = await prisma.partnerConnection.findUniqueOrThrow({
      where: { id: connection.id },
    })
    expect(ended).toMatchObject({ endReason: 'PROFILE_DELETED', endedById: primary.id })
    expect(ended.endedAt).not.toBeNull()
    expect(await prisma.partnerMessage.count({ where: { connectionId: connection.id } })).toBe(1)
  })

  it('markFound pauses the profile and cancels pending requests but keeps connections', async () => {
    const primary = await createVerifiedStudent()
    const partner = await createVerifiedStudent()
    const requester = await createVerifiedStudent()

    for (const participant of [primary, partner, requester]) {
      await participant.matching.profile.upsert(CORE_PROFILE)
    }

    const accepted = await createPartnerRequest(partner.id, primary.id, 'ACCEPTED')
    const [lowerUserId, higherUserId] = [primary.id, partner.id].sort() as [string, string]
    const connection = await prisma.partnerConnection.create({
      data: { userAId: lowerUserId, userBId: higherUserId, requestId: accepted.id },
    })
    const pendingRequest = await createPartnerRequest(requester.id, primary.id)

    const pausedProfile = await primary.matching.profile.markFound()

    expect(pausedProfile.pausedAt).not.toBeNull()
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: pendingRequest.id } })).status,
    ).toBe('CANCELLED')
    expect(
      (await prisma.partnerConnection.findUniqueOrThrow({ where: { id: connection.id } })).endedAt,
    ).toBeNull()
  })
})
