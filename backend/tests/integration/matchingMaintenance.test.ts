import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { renderEmail } from '../../src/emailTemplates.ts'
import { runMatchingMaintenance } from '../../src/matching/maintenance.ts'
import { prisma } from '../helpers.ts'

const NOW = new Date('2027-03-10T10:00:00Z')
const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

const offsetDate = (offsetMs: number) => new Date(NOW.getTime() + offsetMs)

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

interface MatchedUserOptions {
  verified?: boolean
  optOut?: boolean
  notifyOptOut?: boolean
  demo?: boolean
  name?: string
}

let userSequence = 0

async function createMatchedUser(options: MatchedUserOptions = {}) {
  const sequenceNumber = ++userSequence
  const user = await prisma.user.create({
    data: {
      id: `mm-user-${sequenceNumber}`,
      name: options.name ?? `Mhs ${sequenceNumber}`,
      email: `mm-${sequenceNumber}@kobo.test`,
      emailVerified: true,
      isDemo: options.demo ?? false,
      notifyOptOut: options.notifyOptOut ?? false,
      campusEmailVerifiedAt: options.verified === false ? null : offsetDate(-30 * DAY_MS),
      campusVerifiedUntil: options.verified === false ? null : offsetDate(300 * DAY_MS),
    },
  })

  await prisma.matchingProfile.create({
    data: {
      userId: user.id,
      displayName: options.name ?? `Teman ${sequenceNumber}`,
      gender: 'LAKI_LAKI',
      birthYear: 2002,
      active: true,
      emailOptOut: options.optOut ?? false,
      lastActiveAt: NOW,
      budgetMin: 1_000_000,
      budgetMax: 2_000_000,
      anchorLat: -6.2,
      anchorLng: 106.8,
      anchorLabel: 'Kampus',
      moveInDate: new Date('2027-04-01'),
      smoking: 'BEBAS',
    },
  })

  return user
}

async function createPartnerRequest(
  fromUser: { id: string },
  toUser: { id: string },
  overrides: { status?: 'PENDING' | 'ACCEPTED'; expiresAt?: Date } = {},
) {
  return prisma.partnerRequest.create({
    data: {
      fromUserId: fromUser.id,
      toUserId: toUser.id,
      status: overrides.status ?? 'PENDING',
      expiresAt: overrides.expiresAt ?? offsetDate(10 * DAY_MS),
      createdAt: offsetDate(-1 * DAY_MS),
    },
  })
}

async function createPartnerConnection(
  firstUser: { id: string },
  secondUser: { id: string },
  overrides: { endedAt?: Date; createdAt?: Date } = {},
) {
  const partnerRequest = await createPartnerRequest(firstUser, secondUser, { status: 'ACCEPTED' })
  const [lowerUserId, higherUserId] =
    firstUser.id < secondUser.id ? [firstUser.id, secondUser.id] : [secondUser.id, firstUser.id]

  return prisma.partnerConnection.create({
    data: {
      userAId: lowerUserId,
      userBId: higherUserId,
      requestId: partnerRequest.id,
      createdAt: overrides.createdAt ?? offsetDate(-10 * DAY_MS),
      endedAt: overrides.endedAt ?? null,
      endedById: overrides.endedAt ? lowerUserId : null,
      endReason: overrides.endedAt ? 'ENDED_BY_USER' : null,
    },
  })
}

const createMessage = (
  connectionId: string,
  senderId: string,
  ageMs: number,
  body = 'rahasia 081234567890',
) =>
  prisma.partnerMessage.create({
    data: { connectionId, senderId, body, createdAt: offsetDate(-ageMs) },
  })

const listDigests = () =>
  prisma.emailOutbox.findMany({
    where: { template: 'matching-digest' },
    orderBy: { createdAt: 'asc' },
  })

beforeEach(async () => {
  await resetDb(prisma)
  await prisma.emailOutbox.deleteMany({})
  await prisma.partnerConnection.deleteMany({})
  await prisma.partnerRequest.deleteMany({})
})

describe('runMatchingMaintenance: requests', () => {
  it('expires PENDING requests past expiresAt and leaves the others', async () => {
    const firstUser = await createMatchedUser()
    const secondUser = await createMatchedUser()
    const thirdUser = await createMatchedUser()
    const expiredRequest = await createPartnerRequest(firstUser, secondUser, {
      expiresAt: offsetDate(-1 * MINUTE_MS),
    })
    const activeRequest = await createPartnerRequest(firstUser, thirdUser, {
      expiresAt: offsetDate(1 * HOUR_MS),
    })

    const result = await runMatchingMaintenance(prisma, NOW)

    expect(result.expired).toBe(1)
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: expiredRequest.id } })).status,
    ).toBe('EXPIRED')
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: activeRequest.id } })).status,
    ).toBe('PENDING')
  })

  it('cancels PENDING requests when either side is no longer a verified student, but not for demo users or verified pairs', async () => {
    const firstVerified = await createMatchedUser()
    const secondVerified = await createMatchedUser()
    const lapsed = await createMatchedUser({ verified: false })
    const demo = await createMatchedUser({ verified: false, demo: true })
    const expiredLink = await createMatchedUser()
    await prisma.user.update({
      where: { id: expiredLink.id },
      data: { campusVerifiedUntil: offsetDate(-1 * DAY_MS) },
    })
    const fine = await createPartnerRequest(firstVerified, secondVerified)
    const fromLapsed = await createPartnerRequest(lapsed, firstVerified)
    const toLapsed = await createPartnerRequest(secondVerified, lapsed)
    const viaDemo = await createPartnerRequest(demo, secondVerified)
    const viaExpired = await createPartnerRequest(firstVerified, expiredLink)

    const result = await runMatchingMaintenance(prisma, NOW)
    const getRequestStatus = async (id: string) =>
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id } })).status

    expect(await getRequestStatus(fine.id)).toBe('PENDING')
    expect(await getRequestStatus(viaDemo.id)).toBe('PENDING')
    expect(await getRequestStatus(fromLapsed.id)).toBe('CANCELLED')
    expect(await getRequestStatus(toLapsed.id)).toBe('CANCELLED')
    expect(await getRequestStatus(viaExpired.id)).toBe('CANCELLED')
    expect(result.cancelled).toBe(3)
  })

  it('does not touch already decided requests', async () => {
    const unverifiedUser = await createMatchedUser({ verified: false })
    const verifiedUser = await createMatchedUser()
    const acceptedRequest = await createPartnerRequest(unverifiedUser, verifiedUser, {
      status: 'ACCEPTED',
    })

    await runMatchingMaintenance(prisma, NOW)

    const stored = await prisma.partnerRequest.findUniqueOrThrow({
      where: { id: acceptedRequest.id },
    })
    expect(stored.status).toBe('ACCEPTED')
  })
})

describe('runMatchingMaintenance: digest', () => {
  it('sends one digest with the sender name and no message text, then not again within 6 h', async () => {
    const sender = await createMatchedUser({ name: 'Andi' })
    const recipient = await createMatchedUser({ name: 'Budi' })
    const connection = await createPartnerConnection(sender, recipient)
    await createMessage(connection.id, sender.id, 30 * MINUTE_MS)

    const first = await runMatchingMaintenance(prisma, NOW)
    const digestRows = await listDigests()
    const digestRow = requireValue(digestRows[0], 'digest row')
    const renderedMail = requireValue(
      renderEmail('matching-digest', digestRow.payload),
      'rendered matching digest email',
    )

    expect(first.digests).toBe(1)
    expect(digestRow.to).toBe(recipient.email)
    expect(digestRow.payload).toMatchObject({
      from: 'Andi',
      url: expect.stringContaining(`/teman-sekamar/pesan/${connection.id}`),
    })
    expect(JSON.stringify(digestRow.payload)).not.toContain('rahasia')
    expect(JSON.stringify(digestRow.payload)).not.toContain(sender.email)
    expect(renderedMail.subject).toContain('Ada pesan baru dari Andi')
    expect(renderedMail.text + renderedMail.html).not.toContain('rahasia')

    await prisma.partnerMessage.create({
      data: {
        connectionId: connection.id,
        senderId: sender.id,
        body: 'lagi',
        createdAt: offsetDate(1 * HOUR_MS),
      },
    })

    expect(
      (await runMatchingMaintenance(prisma, offsetDate(5 * HOUR_MS + 30 * MINUTE_MS))).digests,
    ).toBe(0)
    expect(
      (await runMatchingMaintenance(prisma, offsetDate(6 * HOUR_MS + 1 * MINUTE_MS))).digests,
    ).toBe(1)
    expect(await listDigests()).toHaveLength(2)
  })

  it('waits until a message is 15 minutes old', async () => {
    const sender = await createMatchedUser()
    const recipient = await createMatchedUser()
    const connection = await createPartnerConnection(sender, recipient)
    await createMessage(connection.id, sender.id, 10 * MINUTE_MS)

    const beforeThreshold = await runMatchingMaintenance(prisma, NOW)
    const afterThreshold = await runMatchingMaintenance(prisma, offsetDate(6 * MINUTE_MS))

    expect(beforeThreshold.digests).toBe(0)
    expect(afterThreshold.digests).toBe(1)
  })

  it('does not mail about messages already read', async () => {
    const sender = await createMatchedUser()
    const recipient = await createMatchedUser()
    const connection = await createPartnerConnection(sender, recipient)
    await createMessage(connection.id, sender.id, 2 * HOUR_MS)
    await prisma.connectionReadState.create({
      data: {
        connectionId: connection.id,
        userId: recipient.id,
        lastReadAt: offsetDate(-1 * HOUR_MS),
      },
    })

    const result = await runMatchingMaintenance(prisma, NOW)

    expect(result.digests).toBe(0)
  })

  it('mails each side that has something unread', async () => {
    const firstUser = await createMatchedUser()
    const secondUser = await createMatchedUser()
    const connection = await createPartnerConnection(firstUser, secondUser)
    await createMessage(connection.id, firstUser.id, 2 * HOUR_MS)
    await createMessage(connection.id, secondUser.id, 90 * MINUTE_MS)

    const result = await runMatchingMaintenance(prisma, NOW)
    const digestRows = await listDigests()
    const recipients = digestRows.map((digest) => digest.to)

    expect(result.digests).toBe(2)
    expect(recipients.sort()).toEqual([firstUser.email, secondUser.email].sort())
  })

  it('an ignored thread is not re-mailed every 6 h: only a newer unread message triggers the next digest', async () => {
    const sender = await createMatchedUser()
    const recipient = await createMatchedUser()
    const connection = await createPartnerConnection(sender, recipient)
    await createMessage(connection.id, sender.id, 1 * HOUR_MS)

    expect((await runMatchingMaintenance(prisma, NOW)).digests).toBe(1)
    expect((await runMatchingMaintenance(prisma, offsetDate(7 * HOUR_MS))).digests).toBe(0)

    await prisma.partnerMessage.create({
      data: {
        connectionId: connection.id,
        senderId: sender.id,
        body: 'x',
        createdAt: offsetDate(8 * HOUR_MS),
      },
    })

    expect((await runMatchingMaintenance(prisma, offsetDate(9 * HOUR_MS))).digests).toBe(1)
  })

  it('respects the matching email opt-out and the account-wide notification opt-out', async () => {
    const sender = await createMatchedUser()
    const optOut = await createMatchedUser({ optOut: true })
    const notifyOptOut = await createMatchedUser({ notifyOptOut: true })

    for (const recipient of [optOut, notifyOptOut]) {
      const connection = await createPartnerConnection(sender, recipient)
      await createMessage(connection.id, sender.id, 1 * HOUR_MS)
    }

    const result = await runMatchingMaintenance(prisma, NOW)

    expect(result.digests).toBe(0)
    expect(await listDigests()).toHaveLength(0)
  })

  it('ignores ended connections', async () => {
    const sender = await createMatchedUser()
    const recipient = await createMatchedUser()
    const connection = await createPartnerConnection(sender, recipient, {
      endedAt: offsetDate(-1 * DAY_MS),
    })
    await createMessage(connection.id, sender.id, 2 * DAY_MS)

    const result = await runMatchingMaintenance(prisma, NOW)

    expect(result.digests).toBe(0)
  })

  it('creating the read state for a never-opened chat does not mark old messages read', async () => {
    const sender = await createMatchedUser()
    const recipient = await createMatchedUser()
    const connection = await createPartnerConnection(sender, recipient)
    await createMessage(connection.id, sender.id, 3 * HOUR_MS)

    await runMatchingMaintenance(prisma, NOW)

    const readState = await prisma.connectionReadState.findUniqueOrThrow({
      where: { connectionId_userId: { connectionId: connection.id, userId: recipient.id } },
    })
    expect(readState.lastDigestAt?.toISOString()).toBe(NOW.toISOString())
    expect(readState.lastReadAt.getTime()).toBeLessThan(NOW.getTime() - 3 * HOUR_MS)
  })
})

describe('runMatchingMaintenance: purge', () => {
  it('deletes messages 90 days after the connection ended, keeps younger ones and live chats', async () => {
    const firstUser = await createMatchedUser()
    const secondUser = await createMatchedUser()
    const thirdUser = await createMatchedUser()
    const fourthUser = await createMatchedUser()
    const expiredConnection = await createPartnerConnection(firstUser, secondUser, {
      endedAt: offsetDate(-91 * DAY_MS),
    })
    const recentConnection = await createPartnerConnection(firstUser, thirdUser, {
      endedAt: offsetDate(-89 * DAY_MS),
    })
    const activeConnection = await createPartnerConnection(secondUser, fourthUser)

    for (const connection of [expiredConnection, recentConnection, activeConnection]) {
      await createMessage(connection.id, connection.userAId, 100 * DAY_MS)
    }

    const result = await runMatchingMaintenance(prisma, NOW)

    expect(result.purged).toBe(1)
    expect(
      await prisma.partnerMessage.count({ where: { connectionId: expiredConnection.id } }),
    ).toBe(0)
    expect(
      await prisma.partnerMessage.count({ where: { connectionId: recentConnection.id } }),
    ).toBe(1)
    expect(
      await prisma.partnerMessage.count({ where: { connectionId: activeConnection.id } }),
    ).toBe(1)
    expect(
      await prisma.partnerConnection.count({ where: { id: expiredConnection.id } }),
    ).toBe(1)
  })

  it('returns all-zero counts on an idle database', async () => {
    const result = await runMatchingMaintenance(prisma, NOW)

    expect(result).toEqual({ expired: 0, cancelled: 0, digests: 0, purged: 0 })
  })
})

describe('matching email templates', () => {
  it.each(['matching-request', 'matching-accept'])(
    '%s renders Indonesian copy with a link',
    (template) => {
      const renderedMail = requireValue(
        renderEmail(template, {
          name: 'Budi',
          url: 'https://kobo.test/teman-sekamar/permintaan',
        }),
        `rendered ${template} email`,
      )

      expect(renderedMail.subject).toMatch(/teman sekamar/i)
      expect(renderedMail.text).toContain('https://kobo.test/teman-sekamar/permintaan')
      expect(renderedMail.text).toContain('Halo Budi')
    },
  )

  it('the request mail says there is a new request', () => {
    const renderedMail = requireValue(
      renderEmail('matching-request', { name: 'Budi', url: 'https://x.test/a' }),
      'rendered matching-request email',
    )

    expect(renderedMail.subject).toContain('Ada permintaan teman sekamar baru')
  })

  it('the digest falls back to a generic sender and returns null without a url', () => {
    const renderedMail = requireValue(
      renderEmail('matching-digest', { name: 'B', url: 'https://x.test/a' }),
      'rendered matching-digest email',
    )

    expect(renderedMail.subject).toContain('Ada pesan baru dari')
    expect(renderEmail('matching-digest', { name: 'B' })).toBeNull()
  })
})
