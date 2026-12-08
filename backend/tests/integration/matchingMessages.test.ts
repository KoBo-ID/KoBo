import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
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

async function createPerson(overrides: Record<string, unknown> = {}) {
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
    ...overrides,
  })

  return { id: student.id, profileId: profile.id, matching }
}

async function createConnection(firstUserId: string, secondUserId: string, isEnded = false) {
  const request = await prisma.partnerRequest.create({
    data: {
      fromUserId: firstUserId,
      toUserId: secondUserId,
      status: 'ACCEPTED',
      expiresAt: new Date(Date.now() + 14 * DAY_MS),
    },
  })
  const [lowerUserId, higherUserId] = [firstUserId, secondUserId].sort() as [string, string]
  const endedData = isEnded
    ? { endedAt: new Date(), endReason: 'ENDED_BY_USER' as const }
    : {}

  return prisma.partnerConnection.create({
    data: {
      userAId: lowerUserId,
      userBId: higherUserId,
      requestId: request.id,
      ...endedData,
    },
  })
}

async function createConnectedPair() {
  const first = await createPerson()
  const second = await createPerson()
  const connection = await createConnection(first.id, second.id)

  return { first, second, connection }
}

describe('messages: access', () => {
  it('a non-participant gets NOT_FOUND on every message procedure', async () => {
    const { connection } = await createConnectedPair()
    const outsider = await createPerson()

    const listError = await err(outsider.matching.message.list({ connectionId: connection.id }))
    const sendError = await err(
      outsider.matching.message.send({ connectionId: connection.id, body: 'halo' }),
    )
    const markReadError = await err(
      outsider.matching.message.markRead({ connectionId: connection.id }),
    )

    expect(listError?.code).toBe('NOT_FOUND')
    expect(sendError?.code).toBe('NOT_FOUND')
    expect(markReadError?.code).toBe('NOT_FOUND')
    expect(await prisma.partnerMessage.count()).toBe(0)
  })

  it('sends and lists, with mine flags and no ids of users', async () => {
    const { first, second, connection } = await createConnectedPair()

    const sent = await first.matching.message.send({
      connectionId: connection.id,
      body: '  Halo, kamu jadi ambil kos?  ',
    })
    const page = await second.matching.message.list({ connectionId: connection.id })
    const firstMessage = requireValue(page.items[0], 'first message')
    const json = JSON.stringify([sent, page])

    expect(sent).toMatchObject({
      sent: true,
      message: { mine: true, body: 'Halo, kamu jadi ambil kos?' },
    })
    expect(page.canSend).toBe(true)
    expect(page.items).toHaveLength(1)
    expect(firstMessage.mine).toBe(false)
    expect(json).not.toContain(first.id)
    expect(json).not.toContain(second.id)
    expect(json).not.toContain('@kobo.test')
  })

  it('rejects an over-long body', async () => {
    const { first, connection } = await createConnectedPair()

    const tooLongError = await err(
      first.matching.message.send({ connectionId: connection.id, body: 'x'.repeat(1001) }),
    )
    const maxLengthResult = await first.matching.message.send({
      connectionId: connection.id,
      body: 'x'.repeat(1000),
    })

    expect(tooLongError?.code).toBe('BAD_REQUEST')
    expect(maxLengthResult.sent).toBe(true)
  })
})

describe('messages: ended and blocked', () => {
  it('an ended connection is readable but not writable', async () => {
    const first = await createPerson()
    const second = await createPerson()
    const connection = await createConnection(first.id, second.id)
    await first.matching.message.send({ connectionId: connection.id, body: 'sebelum selesai' })
    await prisma.partnerConnection.update({
      where: { id: connection.id },
      data: { endedAt: new Date(), endReason: 'ENDED_BY_USER' },
    })

    const page = await second.matching.message.list({ connectionId: connection.id })
    const sendError = await err(
      second.matching.message.send({ connectionId: connection.id, body: 'masih bisa?' }),
    )
    await second.matching.message.markRead({ connectionId: connection.id })

    expect(page.items).toHaveLength(1)
    expect(page.canSend).toBe(false)
    expect(sendError?.code).toBe('FORBIDDEN')
    expect(await prisma.partnerMessage.count()).toBe(1)
  })

  it('a blocked user is hidden from discovery and cannot message', async () => {
    const { first, second, connection } = await createConnectedPair()
    const thirdPerson = await createPerson()

    const beforeIds = (await first.matching.discover()).items.map((item) => item.profileId)
    expect(beforeIds).toContain(thirdPerson.profileId)

    await first.matching.safety.block({ profileId: thirdPerson.profileId })
    const afterFirstIds = (await first.matching.discover()).items.map((item) => item.profileId)
    const afterThirdIds = (await thirdPerson.matching.discover()).items.map(
      (item) => item.profileId,
    )

    expect(afterFirstIds).not.toContain(thirdPerson.profileId)
    expect(afterThirdIds).not.toContain(first.profileId)

    await first.matching.safety.block({ profileId: second.profileId })
    const sendError = await err(
      second.matching.message.send({ connectionId: connection.id, body: 'halo' }),
    )
    const listPage = await first.matching.message.list({ connectionId: connection.id })

    expect(sendError?.code).toBe('FORBIDDEN')
    expect(listPage.canSend).toBe(false)
  })

  it('a block with a still-live connection row (legacy data) also refuses sending', async () => {
    const { first, second, connection } = await createConnectedPair()
    await prisma.userBlock.create({ data: { blockerId: first.id, blockedId: second.id } })

    const sendError = await err(
      first.matching.message.send({ connectionId: connection.id, body: 'halo' }),
    )

    expect(sendError?.code).toBe('FORBIDDEN')
  })
})

describe('messages: contact confirm', () => {
  it('stores nothing until confirmed, then marks hadContact', async () => {
    const { first, connection } = await createConnectedPair()

    const unconfirmed = await first.matching.message.send({
      connectionId: connection.id,
      body: 'chat ke 081234567890 ya',
    })
    expect(unconfirmed).toEqual({ sent: false, needsConfirm: true })
    expect(await prisma.partnerMessage.count()).toBe(0)

    const declinedConfirm = await first.matching.message.send({
      connectionId: connection.id,
      body: 'chat ke 081234567890 ya',
      confirmContact: false,
    })
    expect(declinedConfirm).toEqual({ sent: false, needsConfirm: true })

    const confirmed = await first.matching.message.send({
      connectionId: connection.id,
      body: 'chat ke 081234567890 ya',
      confirmContact: true,
    })
    expect(confirmed.sent).toBe(true)
    expect(await prisma.partnerMessage.findMany({ select: { hadContact: true } })).toEqual([
      { hadContact: true },
    ])

    await first.matching.message.send({ connectionId: connection.id, body: 'biasa saja' })
    expect(await prisma.partnerMessage.count({ where: { hadContact: false } })).toBe(1)
  })
})

describe('messages: paging and unread', () => {
  it('pages newest first, 30 at a time, without gaps or repeats (equal timestamps too)', async () => {
    const { first, connection } = await createConnectedPair()
    const baseTime = new Date('2026-12-01T10:00:00.000Z')
    await prisma.partnerMessage.createMany({
      data: Array.from({ length: 65 }, (_, index) => ({
        connectionId: connection.id,
        senderId: first.id,
        body: `m${index}`,
        createdAt: new Date(baseTime.getTime() + Math.floor(index / 2) * 1000),
      })),
    })

    const seenBodies: string[] = []
    let cursor: string | undefined
    let pageCount = 0

    do {
      const page = await first.matching.message.list({ connectionId: connection.id, cursor })
      expect(page.items.length).toBeLessThanOrEqual(30)
      seenBodies.push(...page.items.map((message) => message.body))
      cursor = page.nextCursor ?? undefined
      pageCount++
    } while (cursor)

    const firstPage = await first.matching.message.list({ connectionId: connection.id })
    const firstPageBodies = firstPage.items.map((message) => message.body)
    const badCursorError = await err(
      first.matching.message.list({ connectionId: connection.id, cursor: 'rusak' }),
    )

    expect(pageCount).toBe(3)
    expect(new Set(seenBodies).size).toBe(65)
    expect(firstPageBodies).toContain('m64')
    expect(firstPageBodies).not.toContain('m0')
    expect(badCursorError?.code).toBe('BAD_REQUEST')
  })

  it('counts unread per connection and clears on markRead', async () => {
    const first = await createPerson()
    const second = await createPerson()
    const third = await createPerson()
    const firstConnection = await createConnection(first.id, second.id)
    const secondConnection = await createConnection(first.id, third.id)
    await second.matching.message.send({ connectionId: firstConnection.id, body: 'satu' })
    await second.matching.message.send({ connectionId: firstConnection.id, body: 'dua' })
    await third.matching.message.send({ connectionId: secondConnection.id, body: 'tiga' })
    await first.matching.message.send({ connectionId: firstConnection.id, body: 'balasan saya' })
    const requester = await createPerson()
    await prisma.partnerRequest.create({
      data: {
        fromUserId: requester.id,
        toUserId: first.id,
        expiresAt: new Date(Date.now() + DAY_MS),
      },
    })

    const unreadBefore = await first.matching.message.unreadCount()
    expect(unreadBefore).toMatchObject({
      messages: 3,
      requests: 1,
      perConnection: { [firstConnection.id]: 2, [secondConnection.id]: 1 },
    })

    await first.matching.message.markRead({ connectionId: firstConnection.id })
    const unreadAfter = await first.matching.message.unreadCount()

    expect(unreadAfter.messages).toBe(1)
    expect(unreadAfter.perConnection).toEqual({ [secondConnection.id]: 1 })
    expect(await prisma.connectionReadState.count({ where: { userId: first.id } })).toBe(1)

    await first.matching.message.markRead({ connectionId: firstConnection.id })
    expect(await prisma.connectionReadState.count({ where: { userId: first.id } })).toBe(1)
  })
})
