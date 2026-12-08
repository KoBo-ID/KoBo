import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { callerFor, newStudent, prisma } from '../helpers.ts'
import { err, startIn, verifyAtCampus } from './gap-helpers.ts'

const DAY_MS = 86_400_000
const ANCHOR_LAT = -6.2017
const ANCHOR_LNG = 106.7819

beforeEach(async () => {
  await resetDb(prisma)
  await prisma.matchingProfile.deleteMany()
})

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

const buildCoreProfile = (overrides: Record<string, unknown> = {}) => ({
  displayName: 'Rani',
  gender: 'PEREMPUAN' as const,
  birthYear: 2004,
  budgetMin: 1_000_000,
  budgetMax: 2_000_000,
  anchorLat: ANCHOR_LAT,
  anchorLng: ANCHOR_LNG,
  anchorLabel: 'BINUS Anggrek',
  moveInDate: startIn(30),
  smoking: 'TIDAK_MEROKOK_TOLERAN' as const,
  ...overrides,
})

let personSequence = 0

async function createPerson(
  overrides: Record<string, unknown> = {},
  options: { isDemo?: boolean; verified?: boolean } = {},
) {
  const student = await newStudent()

  if (options.verified !== false) {
    await verifyAtCampus(student.id)
  }

  if (options.isDemo) {
    await prisma.user.update({ where: { id: student.id }, data: { isDemo: true } })
  }

  const matching = callerFor(student.id, { isDemo: options.isDemo }).matching
  const profile = await matching.profile.upsert(
    buildCoreProfile({ displayName: `Teman ${++personSequence}`, ...overrides }),
  )

  return { id: student.id, profileId: profile.id, matching }
}

const createPendingRequest = (fromUserId: string, toUserId: string) =>
  prisma.partnerRequest.create({
    data: {
      fromUserId,
      toUserId,
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 14 * DAY_MS),
    },
  })

async function createConnection(firstUserId: string, secondUserId: string) {
  const request = await prisma.partnerRequest.create({
    data: {
      fromUserId: firstUserId,
      toUserId: secondUserId,
      status: 'ACCEPTED',
      expiresAt: new Date(Date.now() + 14 * DAY_MS),
    },
  })
  const [lowerUserId, higherUserId] = [firstUserId, secondUserId].sort() as [string, string]

  return prisma.partnerConnection.create({
    data: { userAId: lowerUserId, userBId: higherUserId, requestId: request.id },
  })
}

describe('discover eligibility', () => {
  it('never returns self, blocked, other gender, idle, past move-in, hidden, paused, unverified, or an existing request or connection', async () => {
    const viewer = await createPerson()
    const eligible = await createPerson()
    const blockedByViewer = await createPerson()
    const blockedViewer = await createPerson()
    const maleCandidate = await createPerson({ gender: 'LAKI_LAKI' })
    const idleCandidate = await createPerson()
    const pastCandidate = await createPerson()
    const hiddenCandidate = await createPerson()
    const pausedCandidate = await createPerson()
    const inactiveCandidate = await createPerson()
    const pendingOutgoing = await createPerson()
    const pendingIncoming = await createPerson()
    const connectedCandidate = await createPerson()
    const lostVerification = await createPerson()
    const demoCandidate = await createPerson({}, { isDemo: true })

    await prisma.userBlock.create({
      data: { blockerId: viewer.id, blockedId: blockedByViewer.id },
    })
    await prisma.userBlock.create({
      data: { blockerId: blockedViewer.id, blockedId: viewer.id },
    })
    await prisma.matchingProfile.update({
      where: { id: idleCandidate.profileId },
      data: { lastActiveAt: new Date(Date.now() - 31 * DAY_MS) },
    })
    await prisma.matchingProfile.update({
      where: { id: pastCandidate.profileId },
      data: { moveInDate: new Date(Date.now() - 3 * DAY_MS) },
    })
    await prisma.matchingProfile.update({
      where: { id: hiddenCandidate.profileId },
      data: { hiddenByReportsAt: new Date() },
    })
    await prisma.matchingProfile.update({
      where: { id: pausedCandidate.profileId },
      data: { pausedAt: new Date() },
    })
    await prisma.matchingProfile.update({
      where: { id: inactiveCandidate.profileId },
      data: { active: false },
    })
    await prisma.user.update({
      where: { id: lostVerification.id },
      data: { campusVerifiedUntil: new Date(Date.now() - 1000) },
    })
    await createPendingRequest(viewer.id, pendingOutgoing.id)
    await createPendingRequest(pendingIncoming.id, viewer.id)
    await createConnection(viewer.id, connectedCandidate.id)

    const result = await viewer.matching.discover()

    expect(result.emptyReason).toBeNull()
    expect(result.items.map((item) => item.profileId)).toEqual([eligible.profileId])

    for (const excluded of [maleCandidate, demoCandidate]) {
      expect(result.items.some((item) => item.profileId === excluded.profileId)).toBe(false)
    }
  })

  it('shows an idle profile again after 29 days, and a move-in of today', async () => {
    const viewer = await createPerson()
    const idleCandidate = await createPerson()
    const todayCandidate = await createPerson({ moveInDate: startIn(0) })
    await prisma.matchingProfile.update({
      where: { id: idleCandidate.profileId },
      data: { lastActiveAt: new Date(Date.now() - 29 * DAY_MS) },
    })

    const discovered = await viewer.matching.discover()
    const profileIds = discovered.items.map((item) => item.profileId)

    expect(profileIds.sort()).toEqual([idleCandidate.profileId, todayCandidate.profileId].sort())
  })

  it('applies the hard filters (budget, mutual radius, smoking conflict)', async () => {
    const viewer = await createPerson({ smoking: 'MEROKOK' })
    await createPerson({ budgetMin: 2_500_000, budgetMax: 3_500_000 })
    await createPerson({ anchorLat: ANCHOR_LAT + 0.1 })
    await createPerson({ smoking: 'TIDAK_MAU_PEROKOK' })
    const compatible = await createPerson({ smoking: 'MEROKOK' })

    const discovered = await viewer.matching.discover()

    expect(discovered.items.map((item) => item.profileId)).toEqual([compatible.profileId])
  })

  it('demo profiles are visible only to demo users', async () => {
    const realUser = await createPerson()
    const firstDemo = await createPerson({}, { isDemo: true })
    const secondDemo = await createPerson({}, { isDemo: true })

    const realResult = await realUser.matching.discover()
    const demoResult = await firstDemo.matching.discover()
    const demoProfileIds = demoResult.items.map((item) => item.profileId)

    expect(realResult.emptyReason).toBe('COLD_START')
    expect(demoProfileIds.sort()).toEqual([secondDemo.profileId, realUser.profileId].sort())
  })

  it('sorts by score then distance, and filters', async () => {
    const viewer = await createPerson()
    const farCandidate = await createPerson({
      anchorLat: ANCHOR_LAT + 0.02,
      budgetMin: 1_900_000,
      budgetMax: 2_000_000,
      moveInDate: startIn(80),
    })
    const closeCandidate = await createPerson()
    const midCandidate = await createPerson({ anchorLat: ANCHOR_LAT + 0.01 })

    const sortedByScore = await viewer.matching.discover({ sort: 'skor' })
    const topScoreItem = requireValue(sortedByScore.items[0], 'top score item')
    const scores = sortedByScore.items.map((item) => item.match.score)
    const descendingScores = [...scores].sort((first, second) => second - first)

    expect(topScoreItem.profileId).toBe(closeCandidate.profileId)
    expect(scores).toEqual(descendingScores)

    const sortedByDistance = await viewer.matching.discover({ sort: 'jarak' })

    expect(sortedByDistance.items.map((item) => item.profileId)).toEqual([
      closeCandidate.profileId,
      midCandidate.profileId,
      farCandidate.profileId,
    ])

    const nearbyResult = await viewer.matching.discover({ maxDistanceKm: 1.5 })
    const nearbyIds = nearbyResult.items.map((item) => item.profileId)

    expect(nearbyIds.sort()).toEqual([closeCandidate.profileId, midCandidate.profileId].sort())

    const soonResult = await viewer.matching.discover({ moveInBefore: startIn(40) })
    const soonIds = soonResult.items.map((item) => item.profileId)

    expect(soonIds.sort()).toEqual([closeCandidate.profileId, midCandidate.profileId].sort())
    expect((await viewer.matching.discover({ budgetMin: 1_950_000 })).items).toHaveLength(3)
  })

  it('rounds distances to 0.5 km', async () => {
    const viewer = await createPerson()
    await createPerson({ anchorLat: ANCHOR_LAT + 0.0137 })

    const discovered = await viewer.matching.discover()
    const firstItem = requireValue(discovered.items[0], 'discovered item')

    expect((firstItem.distanceKm * 2) % 1).toBe(0)
  })
})

describe('discover empty reasons', () => {
  it('NO_PROFILE when the caller has no profile', async () => {
    const student = await newStudent()
    await verifyAtCampus(student.id)

    const result = await callerFor(student.id).matching.discover()

    expect(result).toEqual({ items: [], nextCursor: null, emptyReason: 'NO_PROFILE' })
  })

  it('INACTIVE when the caller profile is inactive or paused', async () => {
    const viewer = await createPerson()
    await createPerson()

    await viewer.matching.profile.setActive({ active: false })
    expect((await viewer.matching.discover()).emptyReason).toBe('INACTIVE')

    await viewer.matching.profile.setActive({ active: true })
    await viewer.matching.profile.markFound()
    expect((await viewer.matching.discover()).emptyReason).toBe('INACTIVE')
  })

  it('COLD_START when nobody is eligible before filters', async () => {
    const viewer = await createPerson()
    await createPerson({ gender: 'LAKI_LAKI' })

    const result = await viewer.matching.discover()

    expect(result).toMatchObject({ items: [], emptyReason: 'COLD_START' })
  })

  it('TOO_NARROW with a widen hint of +2 km and the extra count', async () => {
    const viewer = await createPerson()
    await createPerson({ anchorLat: ANCHOR_LAT + 0.038, radiusKm: 6 })
    await createPerson({ anchorLat: ANCHOR_LAT + 0.038, radiusKm: 6 })
    await createPerson({ anchorLat: ANCHOR_LAT + 0.18, radiusKm: 15 })

    const result = await viewer.matching.discover()

    expect(result).toMatchObject({
      items: [],
      nextCursor: null,
      emptyReason: 'TOO_NARROW',
      widenHint: { radiusKm: 5, extra: 2 },
    })
    expect(JSON.stringify(result)).not.toMatch(/profileId/)
  })

  it('TOO_NARROW when only the user filters exclude everyone', async () => {
    const viewer = await createPerson()
    await createPerson()

    const result = await viewer.matching.discover({ budgetMin: 3_500_000 })

    expect(result.emptyReason).toBe('TOO_NARROW')
    expect(result.widenHint?.extra).toBe(0)
  })
})

describe('discover pagination', () => {
  it('pages by 20 and caps the computed list at 100', async () => {
    const viewer = await createPerson()
    const userIds: string[] = []

    for (let i = 0; i < 110; i++) {
      userIds.push(`pg-${String(i).padStart(3, '0')}`)
    }

    await prisma.user.createMany({
      data: userIds.map((id) => ({
        id,
        name: id,
        email: `${id}@kobo.test`,
        emailVerified: true,
        campusEmailVerifiedAt: new Date(),
        campusVerifiedVia: 'EMAIL' as const,
        campusVerifiedUntil: new Date(Date.now() + 30 * DAY_MS),
      })),
    })
    await prisma.matchingProfile.createMany({
      data: userIds.map((id) => ({
        userId: id,
        displayName: id,
        gender: 'PEREMPUAN' as const,
        birthYear: 2004,
        budgetMin: 1_000_000,
        budgetMax: 2_000_000,
        anchorLat: ANCHOR_LAT,
        anchorLng: ANCHOR_LNG,
        anchorLabel: 'BINUS',
        moveInDate: new Date(`${startIn(30)}T00:00:00.000Z`),
        smoking: 'TIDAK_MEROKOK_TOLERAN' as const,
        active: true,
      })),
    })

    const seenProfileIds = new Set<string>()
    let cursor: string | undefined
    let pageCount = 0

    do {
      const page = await viewer.matching.discover({ cursor })
      expect(page.items.length).toBeLessThanOrEqual(20)

      for (const item of page.items) {
        seenProfileIds.add(item.profileId)
      }

      cursor = page.nextCursor ?? undefined
      pageCount += 1
    } while (cursor)

    expect(pageCount).toBe(5)
    expect(seenProfileIds.size).toBe(100)
  })
})

describe('detail', () => {
  it('returns the candidate with the score breakdown for an eligible pair', async () => {
    const viewer = await createPerson()
    const candidate = await createPerson()

    const detail = await viewer.matching.detail({ profileId: candidate.profileId })
    const totalPoints = detail.match.parts.reduce((total, part) => total + part.points, 0)

    expect(detail).toMatchObject({
      profileId: candidate.profileId,
      relation: 'NONE',
      ageBand: '21-23',
    })
    expect(detail.match.parts).toHaveLength(6)
    expect(totalPoints).toBe(detail.match.score)
  })

  it('is NOT_FOUND for self, unknown ids, other gender, idle, blocked either way', async () => {
    const viewer = await createPerson()
    const maleCandidate = await createPerson({ gender: 'LAKI_LAKI' })
    const idleCandidate = await createPerson()
    const blockedByViewer = await createPerson()
    const blockedViewer = await createPerson()
    await prisma.matchingProfile.update({
      where: { id: idleCandidate.profileId },
      data: { lastActiveAt: new Date(Date.now() - 40 * DAY_MS) },
    })
    await prisma.userBlock.create({
      data: { blockerId: viewer.id, blockedId: blockedByViewer.id },
    })
    await prisma.userBlock.create({
      data: { blockerId: blockedViewer.id, blockedId: viewer.id },
    })

    const hiddenIds = [
      viewer.profileId,
      'nope',
      maleCandidate.profileId,
      idleCandidate.profileId,
      blockedByViewer.profileId,
      blockedViewer.profileId,
    ]

    for (const profileId of hiddenIds) {
      const error = await err(viewer.matching.detail({ profileId }))
      expect(error?.code, profileId).toBe('NOT_FOUND')
    }
  })

  it('shows a paired profile even when it is no longer eligible, with the relation, but not when blocked', async () => {
    const viewer = await createPerson()
    const sentCandidate = await createPerson()
    const receivedCandidate = await createPerson()
    const connectedCandidate = await createPerson()
    const blockedCandidate = await createPerson()
    const sentRequest = await createPendingRequest(viewer.id, sentCandidate.id)
    const receivedRequest = await createPendingRequest(receivedCandidate.id, viewer.id)
    const connection = await createConnection(viewer.id, connectedCandidate.id)
    await createConnection(viewer.id, blockedCandidate.id)
    await prisma.userBlock.create({
      data: { blockerId: blockedCandidate.id, blockedId: viewer.id },
    })

    const pausedCandidates = [
      sentCandidate,
      receivedCandidate,
      connectedCandidate,
      blockedCandidate,
    ]

    for (const candidate of pausedCandidates) {
      await prisma.matchingProfile.update({
        where: { id: candidate.profileId },
        data: { pausedAt: new Date() },
      })
    }

    const sentDetail = await viewer.matching.detail({ profileId: sentCandidate.profileId })
    const receivedDetail = await viewer.matching.detail({ profileId: receivedCandidate.profileId })
    const connectedDetail = await viewer.matching.detail({
      profileId: connectedCandidate.profileId,
    })
    const blockedError = await err(
      viewer.matching.detail({ profileId: blockedCandidate.profileId }),
    )

    expect(sentDetail).toMatchObject({ relation: 'REQUEST_SENT', requestId: sentRequest.id })
    expect(receivedDetail).toMatchObject({
      relation: 'REQUEST_RECEIVED',
      requestId: receivedRequest.id,
    })
    expect(connectedDetail).toMatchObject({ relation: 'CONNECTED', connectionId: connection.id })
    expect(blockedError?.code).toBe('NOT_FOUND')
  })

  it('a declined pair stays viewable', async () => {
    const viewer = await createPerson()
    const candidate = await createPerson()
    await prisma.matchingProfile.update({
      where: { id: candidate.profileId },
      data: { pausedAt: new Date() },
    })

    const beforeError = await err(viewer.matching.detail({ profileId: candidate.profileId }))
    expect(beforeError?.code).toBe('NOT_FOUND')

    await prisma.partnerRequest.create({
      data: {
        fromUserId: viewer.id,
        toUserId: candidate.id,
        status: 'DECLINED',
        expiresAt: new Date(Date.now() + DAY_MS),
        decidedAt: new Date(),
      },
    })

    const afterDetail = await viewer.matching.detail({ profileId: candidate.profileId })
    expect(afterDetail).toMatchObject({ relation: 'NONE' })
  })
})

describe('privacy of responses', () => {
  it('discover and detail JSON carry no email, phone pattern, userId or birth year', async () => {
    const viewer = await createPerson()
    const candidates = [
      await createPerson(),
      await createPerson({ intro: 'Suka belajar di perpustakaan' }),
    ]
    const candidateIds = candidates.map((candidate) => candidate.id)
    await prisma.user.updateMany({
      where: { id: { in: candidateIds } },
      data: { phone: '+6281234567890' },
    })

    const discovered = await viewer.matching.discover()
    const firstCandidate = requireValue(candidates[0], 'first candidate')
    const detailed = await viewer.matching.detail({ profileId: firstCandidate.profileId })
    const json = JSON.stringify([discovered, detailed])

    expect(discovered.items).toHaveLength(2)
    expect(json).not.toContain('@')
    expect(json).not.toMatch(/(\+62|\b0)8\d{7,}/)
    expect(json).not.toMatch(/\d{10,}/)

    for (const userId of [viewer.id, ...candidateIds]) {
      expect(json).not.toContain(userId)
    }

    expect(json).not.toMatch(/birthYear|userId|"phone"|"email"|anchorLat|anchorLng/)
  })
})
