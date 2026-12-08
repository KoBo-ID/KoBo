import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import {
  actionReport,
  dismissReport,
  listOpenReports,
  ReportReviewError,
  showReport,
} from '../../src/matching/safety.ts'
import { callerFor, newStudent, prisma } from '../helpers.ts'
import { err, startIn, verifyAtCampus } from './gap-helpers.ts'

const DAY_MS = 86_400_000

beforeEach(async () => {
  await resetDb(prisma)
  await prisma.partnerMessage.deleteMany()
  await prisma.connectionReadState.deleteMany()
  await prisma.sharedShortlistItem.deleteMany()
  await prisma.userReport.deleteMany()
  await prisma.userBlock.deleteMany()
  await prisma.partnerConnection.deleteMany()
  await prisma.partnerRequest.deleteMany()
  await prisma.matchingProfile.deleteMany()
})

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

let personSequence = 0

async function createPerson() {
  const student = await newStudent()
  await verifyAtCampus(student.id)
  const matching = callerFor(student.id).matching
  const profile = await matching.profile.upsert({
    displayName: `Teman ${++personSequence}`,
    gender: 'PEREMPUAN',
    birthYear: 2004,
    budgetMin: 1_000_000,
    budgetMax: 2_000_000,
    anchorLat: -6.2017,
    anchorLng: 106.7819,
    anchorLabel: 'BINUS Anggrek',
    moveInDate: startIn(30),
    smoking: 'TIDAK_MEROKOK_TOLERAN',
  })

  return { id: student.id, profileId: profile.id, matching }
}

type PersonFixture = Awaited<ReturnType<typeof createPerson>>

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

const createPendingRequest = (fromUserId: string, toUserId: string) =>
  prisma.partnerRequest.create({
    data: { fromUserId, toUserId, expiresAt: new Date(Date.now() + DAY_MS) },
  })

const findProfile = (person: PersonFixture) =>
  prisma.matchingProfile.findUniqueOrThrow({ where: { id: person.profileId } })

describe('block', () => {
  it('blocks in one step: ends the live connection, cancels pending requests both ways, and unblock removes only the block', async () => {
    const blocker = await createPerson()
    const connectedTarget = await createPerson()
    const pendingTarget = await createPerson()
    const connection = await createConnection(blocker.id, connectedTarget.id)
    await createPendingRequest(blocker.id, pendingTarget.id)
    try {
      await createPendingRequest(pendingTarget.id, blocker.id)
    } catch {}

    await blocker.matching.safety.block({ profileId: connectedTarget.profileId })
    expect(
      await prisma.partnerConnection.findUniqueOrThrow({ where: { id: connection.id } }),
    ).toMatchObject({ endReason: 'BLOCKED', endedById: blocker.id })

    await blocker.matching.safety.block({ profileId: pendingTarget.profileId })
    expect(await prisma.partnerRequest.count({ where: { status: 'PENDING' } })).toBe(0)

    await blocker.matching.safety.block({ profileId: pendingTarget.profileId })
    expect(await prisma.userBlock.count({ where: { blockerId: blocker.id } })).toBe(2)

    const blocks = await blocker.matching.safety.blocks()
    const blockedProfileIds = blocks.map((block) => block.profileId)
    expect(blockedProfileIds.sort()).toEqual(
      [connectedTarget.profileId, pendingTarget.profileId].sort(),
    )
    expect(JSON.stringify(blocks)).not.toContain(connectedTarget.id)

    const firstBlock = requireValue(blocks[0], 'first block')
    const secondBlock = requireValue(blocks[1], 'second block')

    await blocker.matching.safety.unblock({ blockId: firstBlock.id })
    expect(await prisma.userBlock.count()).toBe(1)
    expect(
      (await err(connectedTarget.matching.safety.unblock({ blockId: secondBlock.id })))?.code,
    ).toBe('NOT_FOUND')
    expect((await err(blocker.matching.safety.block({ profileId: blocker.profileId })))?.code).toBe(
      'BAD_REQUEST',
    )
    expect((await err(blocker.matching.safety.block({ profileId: 'nope' })))?.code).toBe(
      'NOT_FOUND',
    )
  })

  it('shows a deleted profile as "Pengguna KoBo"', async () => {
    const blocker = await createPerson()
    const target = await createPerson()

    await blocker.matching.safety.block({ profileId: target.profileId })
    await prisma.matchingProfile.delete({ where: { id: target.profileId } })

    expect(await blocker.matching.safety.blocks()).toMatchObject([
      { profileId: null, displayName: 'Pengguna KoBo' },
    ])
  })
})

describe('report', () => {
  it('validates self, unknown target and foreign context ids', async () => {
    const reporter = await createPerson()
    const target = await createPerson()
    const outsider = await createPerson()
    const connection = await createConnection(reporter.id, target.id)
    const message = await prisma.partnerMessage.create({
      data: { connectionId: connection.id, senderId: target.id, body: 'halo' },
    })

    expect(
      (
        await err(
          reporter.matching.safety.report({
            profileId: reporter.profileId,
            reason: 'SPAM_PENIPUAN',
          }),
        )
      )?.code,
    ).toBe('BAD_REQUEST')
    expect(
      (await err(reporter.matching.safety.report({ profileId: 'nope', reason: 'SPAM_PENIPUAN' })))
        ?.code,
    ).toBe('NOT_FOUND')
    expect(
      (
        await err(
          outsider.matching.safety.report({
            profileId: target.profileId,
            reason: 'LAINNYA',
            connectionId: connection.id,
          }),
        )
      )?.code,
    ).toBe('NOT_FOUND')
    expect(
      (
        await err(
          outsider.matching.safety.report({
            profileId: target.profileId,
            reason: 'LAINNYA',
            messageId: message.id,
          }),
        )
      )?.code,
    ).toBe('NOT_FOUND')
    expect(
      (
        await err(
          reporter.matching.safety.report({
            profileId: outsider.profileId,
            reason: 'LAINNYA',
            connectionId: connection.id,
          }),
        )
      )?.code,
    ).toBe('NOT_FOUND')
    expect(await prisma.userReport.count()).toBe(0)

    await reporter.matching.safety.report({
      profileId: target.profileId,
      reason: 'KONTEN_TIDAK_PANTAS',
      detail: 'pesan kasar',
      messageId: message.id,
    })
    const reportRow = await prisma.userReport.findFirstOrThrow()

    expect(reportRow).toMatchObject({
      connectionId: connection.id,
      messageId: message.id,
      countsForHide: true,
      status: 'OPEN',
    })
    expect(reportRow.snapshot).toMatchObject([{ body: 'halo', from: 'terlapor' }])
  })

  it('refuses a second OPEN report by the same reporter, but allows it after closing', async () => {
    const reporter = await createPerson()
    const target = await createPerson()

    await reporter.matching.safety.report({ profileId: target.profileId, reason: 'SPAM_PENIPUAN' })
    const duplicateError = await err(
      reporter.matching.safety.report({ profileId: target.profileId, reason: 'LAINNYA' }),
    )
    expect(duplicateError?.code).toBe('CONFLICT')

    const openReport = await prisma.userReport.findFirstOrThrow()
    await dismissReport(prisma, openReport.id, { reviewer: 'qa' })
    await reporter.matching.safety.report({ profileId: target.profileId, reason: 'LAINNYA' })

    expect(await prisma.userReport.count()).toBe(2)
  })

  it('PELECEHAN from a connected person also blocks the target for them', async () => {
    const reporter = await createPerson()
    const target = await createPerson()
    const connection = await createConnection(reporter.id, target.id)

    await reporter.matching.safety.report({ profileId: target.profileId, reason: 'PELECEHAN' })

    expect(
      await prisma.userBlock.count({ where: { blockerId: reporter.id, blockedId: target.id } }),
    ).toBe(1)
    expect(
      (await prisma.partnerConnection.findUniqueOrThrow({ where: { id: connection.id } }))
        .endReason,
    ).toBe('BLOCKED')
  })

  it('hides a profile at 3 distinct reporters who dealt with it, not before and not for strangers', async () => {
    const target = await createPerson()
    const firstReporter = await createPerson()
    const secondReporter = await createPerson()
    const thirdReporter = await createPerson()
    const stranger = await createPerson()

    for (const reporter of [firstReporter, secondReporter]) {
      await createConnection(reporter.id, target.id)
      await reporter.matching.safety.report({
        profileId: target.profileId,
        reason: 'PROFIL_PALSU',
        detail: 'Gender tidak sesuai',
      })
    }

    await stranger.matching.safety.report({ profileId: target.profileId, reason: 'LAINNYA' })
    expect((await findProfile(target)).hiddenByReportsAt).toBeNull()

    await createConnection(thirdReporter.id, target.id)
    await thirdReporter.matching.safety.report({
      profileId: target.profileId,
      reason: 'SPAM_PENIPUAN',
    })

    expect(await findProfile(target)).toMatchObject({
      active: false,
      hiddenByReportsAt: expect.any(Date),
    })
  })
})

describe('reports CLI functions', () => {
  async function createHiddenTarget() {
    const target = await createPerson()
    const reporters = [await createPerson(), await createPerson(), await createPerson()]

    for (const reporter of reporters) {
      await createConnection(reporter.id, target.id)
      await reporter.matching.safety.report({
        profileId: target.profileId,
        reason: 'PROFIL_PALSU',
      })
    }

    return { target, reporters }
  }

  it('lists and shows open reports', async () => {
    const { target } = await createHiddenTarget()

    const rows = await listOpenReports(prisma)
    const firstRow = requireValue(rows[0], 'first open report')
    const detail = await showReport(prisma, firstRow.id)

    expect(rows).toHaveLength(3)
    expect(firstRow).toMatchObject({ reason: 'PROFIL_PALSU', openAgainstReported: 3 })
    expect(detail.reported.matchingProfile).toMatchObject({
      id: target.profileId,
      gender: 'PEREMPUAN',
    })
    await expect(showReport(prisma, 'nope')).rejects.toBeInstanceOf(ReportReviewError)
  })

  it('action closes every OPEN report against the profile and keeps it deactivated and hidden', async () => {
    const { target } = await createHiddenTarget()
    const openReports = await listOpenReports(prisma)
    const firstReport = requireValue(openReports[0], 'first open report')

    const result = await actionReport(prisma, firstReport.id, { reviewer: 'qa', note: 'terbukti' })

    expect(result).toEqual({ closed: 3 })
    expect(await prisma.userReport.count({ where: { status: 'ACTIONED' } })).toBe(3)
    expect(await findProfile(target)).toMatchObject({
      active: false,
      hiddenByReportsAt: expect.any(Date),
    })
    await expect(
      actionReport(prisma, firstReport.id, { reviewer: 'qa', note: 'lagi' }),
    ).rejects.toBeInstanceOf(ReportReviewError)
  })

  it('dismiss clears the hide once fewer than 3 remain, without reactivating', async () => {
    const { target } = await createHiddenTarget()
    expect((await findProfile(target)).hiddenByReportsAt).not.toBeNull()

    const rows = await listOpenReports(prisma)
    const firstRow = requireValue(rows[0], 'first open report')
    const result = await dismissReport(prisma, firstRow.id, { reviewer: 'qa' })

    expect(result).toEqual({ cleared: true })
    expect(await findProfile(target)).toMatchObject({ active: false, hiddenByReportsAt: null })
    expect(await prisma.userReport.count({ where: { status: 'DISMISSED' } })).toBe(1)
    expect(await prisma.userReport.count({ where: { status: 'OPEN' } })).toBe(2)
  })

  it('dismiss with 3 other counting reports left keeps the profile hidden', async () => {
    const { target } = await createHiddenTarget()
    const extraReporter = await createPerson()
    await createConnection(extraReporter.id, target.id)
    await extraReporter.matching.safety.report({ profileId: target.profileId, reason: 'LAINNYA' })

    const rows = await listOpenReports(prisma)
    const firstRow = requireValue(rows[0], 'first open report')
    const result = await dismissReport(prisma, firstRow.id, { reviewer: 'qa' })

    expect(result).toEqual({ cleared: false })
    expect((await findProfile(target)).hiddenByReportsAt).not.toBeNull()
  })
})
