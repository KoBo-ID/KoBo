import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import {
  acceptRequest,
  cancelRequest,
  declineRequest,
  endConnection,
  expireRequests,
  listConnections,
  listRequests,
  sendRequest,
} from '../../src/matching/requests.ts'
import { callerFor, prisma } from '../helpers.ts'
import { err } from './gap-helpers.ts'

const NOW = new Date()
const DAY_MS = 86_400_000

const offsetDays = (days: number) => new Date(NOW.getTime() + days * DAY_MS)

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

interface ParticipantOptions {
  gender?: 'LAKI_LAKI' | 'PEREMPUAN'
  active?: boolean
  paused?: boolean
  ageDays?: number
  optOut?: boolean
  verified?: boolean
  name?: string
}

interface PartnerRequestOverrides {
  createdAt?: Date
  expiresAt?: Date
  status?: 'PENDING' | 'DECLINED' | 'CANCELLED' | 'EXPIRED' | 'ACCEPTED'
  decidedAt?: Date
}

let userSequence = 0

async function createParticipant(options: ParticipantOptions = {}) {
  const sequenceNumber = ++userSequence
  const user = await prisma.user.create({
    data: {
      id: `mt-user-${sequenceNumber}`,
      name: `Mhs ${sequenceNumber}`,
      email: `mt-${sequenceNumber}@kobo.test`,
      emailVerified: true,
      campusEmailVerifiedAt: options.verified === false ? null : offsetDays(-30),
    },
  })
  const profile = await prisma.matchingProfile.create({
    data: {
      userId: user.id,
      displayName: options.name ?? `Teman ${sequenceNumber}`,
      gender: options.gender ?? 'LAKI_LAKI',
      birthYear: 1999,
      active: options.active ?? true,
      pausedAt: options.paused ? offsetDays(-1) : null,
      emailOptOut: options.optOut ?? false,
      createdAt: offsetDays(-(options.ageDays ?? 3)),
      lastActiveAt: NOW,
      budgetMin: 1_000_000,
      budgetMax: 2_000_000,
      anchorLat: -6.2,
      anchorLng: 106.8,
      anchorLabel: 'Kampus',
      moveInDate: new Date('2026-12-15'),
      smoking: 'BEBAS',
    },
  })

  return { id: user.id, profileId: profile.id }
}

const sendPartnerRequest = (
  from: { id: string },
  to: { profileId: string },
  message?: string,
  now = NOW,
) => sendRequest(prisma, from.id, { profileId: to.profileId, message }, now)

const errorCode = async (promise: Promise<unknown>) => (await err(promise))?.code

async function createPartnerRequest(
  from: { id: string },
  to: { id: string },
  overrides: PartnerRequestOverrides = {},
) {
  return prisma.partnerRequest.create({
    data: {
      fromUserId: from.id,
      toUserId: to.id,
      createdAt: overrides.createdAt ?? NOW,
      expiresAt: overrides.expiresAt ?? offsetDays(14),
      status: overrides.status ?? 'PENDING',
      decidedAt: overrides.decidedAt,
    },
  })
}

async function createConnection(firstUser: { id: string }, secondUser: { id: string }) {
  const partnerRequest = await createPartnerRequest(firstUser, secondUser, {
    status: 'ACCEPTED',
    decidedAt: NOW,
  })
  const [lowerUserId, higherUserId] =
    firstUser.id < secondUser.id ? [firstUser.id, secondUser.id] : [secondUser.id, firstUser.id]

  return prisma.partnerConnection.create({
    data: { userAId: lowerUserId, userBId: higherUserId, requestId: partnerRequest.id },
  })
}

beforeEach(async () => {
  await resetDb(prisma)
  await prisma.partnerMessage.deleteMany()
  await prisma.connectionReadState.deleteMany()
  await prisma.sharedShortlistItem.deleteMany()
  await prisma.partnerConnection.deleteMany()
  await prisma.partnerRequest.deleteMany()
})

describe('send', () => {
  it('creates a PENDING request for 14 days and queues one email without message text or sender contact', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()

    const view = await sendPartnerRequest(sender, recipient, 'Halo, kita sama-sama anak teknik.')
    const storedRequest = await prisma.partnerRequest.findUniqueOrThrow({
      where: { id: view.id },
    })
    const emails = await prisma.emailOutbox.findMany({ where: { template: 'matching-request' } })
    const [senderUser, recipientUser] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: sender.id } }),
      prisma.user.findUniqueOrThrow({ where: { id: recipient.id } }),
    ])
    const queuedEmail = requireValue(emails[0], 'queued request email')
    const payload = JSON.stringify(queuedEmail.payload)

    expect(view).toMatchObject({
      direction: 'sent',
      status: 'PENDING',
      message: 'Halo, kita sama-sama anak teknik.',
    })
    expect(storedRequest.expiresAt.getTime()).toBe(offsetDays(14).getTime())
    expect(emails).toHaveLength(1)
    expect(queuedEmail.to).toBe(recipientUser.email)
    expect(payload).not.toContain('sama-sama')
    expect(payload).not.toContain(senderUser.email)
    expect(payload).not.toContain(senderUser.name)
  })

  it('skips the email when the recipient opted out', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant({ optOut: true })

    await sendPartnerRequest(sender, recipient)

    expect(await prisma.emailOutbox.count({ where: { template: 'matching-request' } })).toBe(0)
  })

  it('refuses a profile younger than 24 hours, paused, inactive or missing', async () => {
    const recipient = await createParticipant()
    const youngSender = await createParticipant({ ageDays: 0.5 })
    const eligibleSender = await createParticipant({ ageDays: 1 })
    const pausedSender = await createParticipant({ paused: true })
    const inactiveSender = await createParticipant({ active: false })
    const noProfileUser = await prisma.user.create({
      data: {
        id: 'mt-none',
        name: 'x',
        email: 'none@kobo.test',
        emailVerified: true,
        campusEmailVerifiedAt: offsetDays(-1),
      },
    })

    const youngError = await err(sendPartnerRequest(youngSender, recipient))

    expect(youngError?.code).toBe('FORBIDDEN')
    expect(youngError?.message).toBe('Profil baru bisa mengirim permintaan 24 jam setelah dibuat.')
    await expect(sendPartnerRequest(eligibleSender, recipient)).resolves.toBeTruthy()
    expect(await errorCode(sendPartnerRequest(pausedSender, recipient))).toBe('FORBIDDEN')
    expect(await errorCode(sendPartnerRequest(inactiveSender, recipient))).toBe('FORBIDDEN')
    expect(await errorCode(sendPartnerRequest(noProfileUser, recipient))).toBe('FORBIDDEN')
  })

  it('answers NOT_FOUND for an ineligible, blocked or unknown target', async () => {
    const sender = await createParticipant()
    const otherGender = await createParticipant({ gender: 'PEREMPUAN' })
    const inactive = await createParticipant({ active: false })
    const paused = await createParticipant({ paused: true })
    const unverified = await createParticipant({ verified: false })
    const blockedBySender = await createParticipant()
    const blockedSender = await createParticipant()
    const stale = await createParticipant()
    await prisma.userBlock.create({
      data: { blockerId: sender.id, blockedId: blockedBySender.id },
    })
    await prisma.userBlock.create({
      data: { blockerId: blockedSender.id, blockedId: sender.id },
    })
    await prisma.matchingProfile.update({
      where: { id: stale.profileId },
      data: { lastActiveAt: offsetDays(-31) },
    })

    expect(await errorCode(sendPartnerRequest(sender, otherGender))).toBe('NOT_FOUND')
    expect(await errorCode(sendPartnerRequest(sender, inactive))).toBe('NOT_FOUND')
    expect(await errorCode(sendPartnerRequest(sender, paused))).toBe('NOT_FOUND')
    expect(await errorCode(sendPartnerRequest(sender, unverified))).toBe('NOT_FOUND')
    expect(await errorCode(sendPartnerRequest(sender, { profileId: 'nope' }))).toBe('NOT_FOUND')
    expect(await errorCode(sendPartnerRequest(sender, blockedBySender))).toBe('NOT_FOUND')
    expect(await errorCode(sendPartnerRequest(sender, blockedSender))).toBe('NOT_FOUND')
    expect(await errorCode(sendPartnerRequest(sender, stale))).toBe('NOT_FOUND')
    expect(await prisma.partnerRequest.count()).toBe(0)
  })

  it('refuses a request to yourself', async () => {
    const sender = await createParticipant()

    expect(await errorCode(sendPartnerRequest(sender, sender))).toBe('BAD_REQUEST')
  })

  it('refuses contact info in the message', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()

    expect(
      await errorCode(sendPartnerRequest(sender, recipient, 'WA saya 081234567890')),
    ).toBe('BAD_REQUEST')
    expect(
      await errorCode(sendPartnerRequest(sender, recipient, 'cek kontak@mail.com')),
    ).toBe('BAD_REQUEST')
    expect(await prisma.partnerRequest.count()).toBe(0)
  })

  it('refuses a duplicate PENDING either way and tells the caller to accept the incoming one', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    await sendPartnerRequest(sender, recipient)

    const duplicateCode = await errorCode(sendPartnerRequest(sender, recipient))
    const reverseError = await err(sendPartnerRequest(recipient, sender))

    expect(duplicateCode).toBe('CONFLICT')
    expect(reverseError?.code).toBe('CONFLICT')
    expect(reverseError?.message).toContain('Terima')
  })

  it('races two identical sends into one request', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()

    const results = await Promise.allSettled([
      sendPartnerRequest(sender, recipient),
      sendPartnerRequest(sender, recipient),
    ])
    const fulfilled = results.filter((outcome) => outcome.status === 'fulfilled')

    expect(fulfilled).toHaveLength(1)
    expect(await prisma.partnerRequest.count({ where: { status: 'PENDING' } })).toBe(1)
  })

  it('refuses when a live connection exists, and allows it after the connection ended', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const connection = await createConnection(sender, recipient)

    expect(await errorCode(sendPartnerRequest(sender, recipient))).toBe('CONFLICT')

    await prisma.partnerConnection.update({
      where: { id: connection.id },
      data: { endedAt: NOW, endedById: sender.id, endReason: 'ENDED_BY_USER' },
    })

    await expect(sendPartnerRequest(sender, recipient)).resolves.toBeTruthy()
  })

  it('applies a 30 day cooldown after the target declined', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const sent = await sendPartnerRequest(sender, recipient)
    await declineRequest(prisma, recipient.id, sent.id, NOW)

    expect(
      await errorCode(sendPartnerRequest(sender, recipient, undefined, offsetDays(1))),
    ).toBe('PRECONDITION_FAILED')
    expect(
      await errorCode(sendPartnerRequest(sender, recipient, undefined, offsetDays(29.9))),
    ).toBe('PRECONDITION_FAILED')

    await prisma.matchingProfile.updateMany({ data: { lastActiveAt: offsetDays(31) } })

    await expect(
      sendPartnerRequest(sender, recipient, undefined, offsetDays(30.1)),
    ).resolves.toBeTruthy()
  })

  it('caps outgoing PENDING requests at 10', async () => {
    const sender = await createParticipant()

    for (let i = 0; i < 10; i++) {
      await createPartnerRequest(sender, await createParticipant(), {
        createdAt: offsetDays(-5 - i),
      })
    }

    const limitError = await err(sendPartnerRequest(sender, await createParticipant()))
    expect(limitError?.code).toBe('TOO_MANY_REQUESTS')

    const firstRequest = await prisma.partnerRequest.findFirstOrThrow({
      where: { fromUserId: sender.id },
    })
    await cancelRequest(prisma, sender.id, firstRequest.id, NOW)

    await expect(sendPartnerRequest(sender, await createParticipant())).resolves.toBeTruthy()
  })

  it('caps new requests at 10 per rolling 24 hours', async () => {
    const sender = await createParticipant()

    for (let i = 0; i < 10; i++) {
      await createPartnerRequest(sender, await createParticipant(), {
        status: 'CANCELLED',
        createdAt: offsetDays(-1 / 24),
        decidedAt: NOW,
      })
    }

    const target = await createParticipant()

    expect(await errorCode(sendPartnerRequest(sender, target))).toBe('TOO_MANY_REQUESTS')

    await prisma.matchingProfile.updateMany({ data: { lastActiveAt: offsetDays(1) } })

    await expect(
      sendPartnerRequest(sender, target, undefined, offsetDays(1)),
    ).resolves.toBeTruthy()
  })

  it('refuses a sender who already has 3 live connections', async () => {
    const sender = await createParticipant()

    for (let i = 0; i < 3; i++) {
      await createConnection(sender, await createParticipant())
    }

    const nextTarget = await createParticipant()

    expect(await errorCode(sendPartnerRequest(sender, nextTarget))).toBe('PRECONDITION_FAILED')
  })
})

describe('cancel and decline', () => {
  it('lets only the sender cancel and only the recipient decline', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const firstRequest = await sendPartnerRequest(sender, recipient)

    expect(await errorCode(cancelRequest(prisma, recipient.id, firstRequest.id, NOW))).toBe(
      'NOT_FOUND',
    )
    expect(await errorCode(declineRequest(prisma, sender.id, firstRequest.id, NOW))).toBe(
      'NOT_FOUND',
    )
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: firstRequest.id } })).status,
    ).toBe('PENDING')

    await cancelRequest(prisma, sender.id, firstRequest.id, NOW)

    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: firstRequest.id } })).status,
    ).toBe('CANCELLED')
    expect(await errorCode(cancelRequest(prisma, sender.id, firstRequest.id, NOW))).toBe('CONFLICT')

    const secondRequest = await sendPartnerRequest(sender, recipient)
    await declineRequest(prisma, recipient.id, secondRequest.id, NOW)
    const declinedRow = await prisma.partnerRequest.findUniqueOrThrow({
      where: { id: secondRequest.id },
    })
    const sentBox = await listRequests(prisma, sender.id, { box: 'sent' }, NOW)

    expect(declinedRow.status).toBe('DECLINED')
    expect(declinedRow.decidedAt?.getTime()).toBe(NOW.getTime())
    expect(await errorCode(declineRequest(prisma, recipient.id, secondRequest.id, NOW))).toBe(
      'CONFLICT',
    )
    expect(sentBox.items.find((item) => item.id === secondRequest.id)?.status).toBe('DECLINED')
  })

  it('treats an expired request as expired and persists it', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const sentRequest = await sendPartnerRequest(sender, recipient)

    const declineError = await err(
      declineRequest(prisma, recipient.id, sentRequest.id, offsetDays(14)),
    )

    expect(declineError?.code).toBe('PRECONDITION_FAILED')
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: sentRequest.id } })).status,
    ).toBe('EXPIRED')
    expect(
      await errorCode(cancelRequest(prisma, sender.id, sentRequest.id, offsetDays(15))),
    ).toBe('PRECONDITION_FAILED')
  })

  it('answers NOT_FOUND for an outsider and for an unknown id', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const outsider = await createParticipant()
    const sentRequest = await sendPartnerRequest(sender, recipient)

    expect(await errorCode(cancelRequest(prisma, outsider.id, sentRequest.id, NOW))).toBe(
      'NOT_FOUND',
    )
    expect(await errorCode(declineRequest(prisma, outsider.id, sentRequest.id, NOW))).toBe(
      'NOT_FOUND',
    )
    expect(await errorCode(acceptRequest(prisma, outsider.id, sentRequest.id, NOW))).toBe(
      'NOT_FOUND',
    )
    expect(await errorCode(acceptRequest(prisma, sender.id, sentRequest.id, NOW))).toBe(
      'NOT_FOUND',
    )
    expect(await errorCode(cancelRequest(prisma, sender.id, 'nope', NOW))).toBe('NOT_FOUND')
  })
})

describe('accept', () => {
  it('creates one ordered connection and emails the sender', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const sentRequest = await sendPartnerRequest(sender, recipient)

    const connection = await acceptRequest(prisma, recipient.id, sentRequest.id, NOW)
    const connectionRow = await prisma.partnerConnection.findUniqueOrThrow({
      where: { requestId: sentRequest.id },
    })
    const emails = await prisma.emailOutbox.findMany({ where: { template: 'matching-accept' } })
    const senderUser = await prisma.user.findUniqueOrThrow({ where: { id: sender.id } })

    expect(connection.endedAt).toBeNull()
    expect(connection.partner.displayName).toMatch(/^Teman/)
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: sentRequest.id } })).status,
    ).toBe('ACCEPTED')
    expect(connectionRow.userAId < connectionRow.userBId).toBe(true)
    expect([connectionRow.userAId, connectionRow.userBId].sort()).toEqual(
      [sender.id, recipient.id].sort(),
    )
    expect(emails.map((email) => email.to)).toEqual([senderUser.email])

    const optedOutSender = await createParticipant({ optOut: true })
    const optedOutRequest = await sendPartnerRequest(optedOutSender, recipient)
    await acceptRequest(prisma, recipient.id, optedOutRequest.id, NOW)

    expect(await prisma.emailOutbox.count({ where: { template: 'matching-accept' } })).toBe(1)
  })

  it('applies a double accept once', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const sentRequest = await sendPartnerRequest(sender, recipient)

    await acceptRequest(prisma, recipient.id, sentRequest.id, NOW)

    expect(await errorCode(acceptRequest(prisma, recipient.id, sentRequest.id, NOW))).toBe(
      'CONFLICT',
    )
    expect(await prisma.partnerConnection.count()).toBe(1)
  })

  it('applies a racing double accept once', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const sentRequest = await sendPartnerRequest(sender, recipient)

    const results = await Promise.allSettled([
      acceptRequest(prisma, recipient.id, sentRequest.id, NOW),
      acceptRequest(prisma, recipient.id, sentRequest.id, NOW),
      acceptRequest(prisma, recipient.id, sentRequest.id, NOW),
    ])
    const fulfilled = results.filter((outcome) => outcome.status === 'fulfilled')

    expect(fulfilled).toHaveLength(1)
    expect(await prisma.partnerConnection.count()).toBe(1)
    expect(await prisma.emailOutbox.count({ where: { template: 'matching-accept' } })).toBe(1)
  })

  it('never lets a recipient exceed 3 live connections when accepting concurrently', async () => {
    const recipient = await createParticipant()
    await createConnection(recipient, await createParticipant())
    await createConnection(recipient, await createParticipant())
    const firstSender = await createParticipant()
    const secondSender = await createParticipant()
    const firstRequest = await sendPartnerRequest(firstSender, recipient)
    const secondRequest = await sendPartnerRequest(secondSender, recipient)

    const results = await Promise.allSettled([
      acceptRequest(prisma, recipient.id, firstRequest.id, NOW),
      acceptRequest(prisma, recipient.id, secondRequest.id, NOW),
    ])
    const fulfilled = results.filter((outcome) => outcome.status === 'fulfilled')

    expect(fulfilled).toHaveLength(1)
    expect(
      await prisma.partnerConnection.count({
        where: { OR: [{ userAId: recipient.id }, { userBId: recipient.id }], endedAt: null },
      }),
    ).toBe(3)
  })

  it('refuses at the cap with the exact message and leaves the request PENDING', async () => {
    const recipient = await createParticipant()

    for (let i = 0; i < 3; i++) {
      await createConnection(recipient, await createParticipant())
    }

    const sender = await createParticipant()
    const pendingRequest = await createPartnerRequest(sender, recipient)

    const capError = await err(acceptRequest(prisma, recipient.id, pendingRequest.id, NOW))
    const receivedBox = await listRequests(prisma, recipient.id, { box: 'received' }, NOW)

    expect(capError?.code).toBe('PRECONDITION_FAILED')
    expect(capError?.message).toBe('Akhiri satu koneksi dulu sebelum menerima permintaan baru.')
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: pendingRequest.id } })).status,
    ).toBe('PENDING')
    expect(receivedBox.items.find((item) => item.id === pendingRequest.id)?.blockedByCap).toBe(
      true,
    )

    const liveConnection = await prisma.partnerConnection.findFirstOrThrow({
      where: { OR: [{ userAId: recipient.id }, { userBId: recipient.id }] },
    })
    await endConnection(prisma, recipient.id, liveConnection.id, NOW)

    await expect(acceptRequest(prisma, recipient.id, pendingRequest.id, NOW)).resolves.toBeTruthy()
  })

  it('re-checks eligibility and blocks, leaving the request PENDING', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const sentRequest = await sendPartnerRequest(sender, recipient)
    await prisma.userBlock.create({ data: { blockerId: sender.id, blockedId: recipient.id } })

    expect(await errorCode(acceptRequest(prisma, recipient.id, sentRequest.id, NOW))).toBe(
      'NOT_FOUND',
    )

    await prisma.userBlock.deleteMany()
    await prisma.matchingProfile.update({
      where: { id: sender.profileId },
      data: { active: false },
    })

    expect(await errorCode(acceptRequest(prisma, recipient.id, sentRequest.id, NOW))).toBe(
      'NOT_FOUND',
    )
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: sentRequest.id } })).status,
    ).toBe('PENDING')
    expect(await prisma.partnerConnection.count()).toBe(0)
  })

  it('refuses an expired request and persists EXPIRED', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const sentRequest = await sendPartnerRequest(sender, recipient)

    expect(
      await errorCode(acceptRequest(prisma, recipient.id, sentRequest.id, offsetDays(14))),
    ).toBe('PRECONDITION_FAILED')
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: sentRequest.id } })).status,
    ).toBe('EXPIRED')
    expect(await prisma.partnerConnection.count()).toBe(0)
  })
})

describe('expiry', () => {
  it('expireRequests persists EXPIRED for due PENDING rows only', async () => {
    const sender = await createParticipant()
    const expiredTarget = await createParticipant()
    const activeTarget = await createParticipant()
    const expiredRequest = await createPartnerRequest(sender, expiredTarget, {
      expiresAt: offsetDays(-1),
    })
    const activeRequest = await createPartnerRequest(sender, activeTarget, {
      expiresAt: offsetDays(5),
    })

    const expiredCount = await expireRequests(prisma, NOW)

    expect(expiredCount).toBe(1)
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: expiredRequest.id } })).status,
    ).toBe('EXPIRED')
    expect(
      (await prisma.partnerRequest.findUniqueOrThrow({ where: { id: activeRequest.id } })).status,
    ).toBe('PENDING')
  })

  it('list expires lazily and a new request can follow', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const sentRequest = await sendPartnerRequest(sender, recipient)

    const sentBox = await listRequests(prisma, sender.id, { box: 'sent' }, offsetDays(15))
    expect(sentBox.items.find((item) => item.id === sentRequest.id)?.status).toBe('EXPIRED')

    await prisma.matchingProfile.updateMany({ data: { lastActiveAt: offsetDays(15) } })

    await expect(
      sendPartnerRequest(sender, recipient, undefined, offsetDays(15)),
    ).resolves.toBeTruthy()
  })
})

describe('list', () => {
  it('returns only the callers own rows, newest first, with display info and no PII', async () => {
    const owner = await createParticipant({ name: 'Ayu' })
    const bima = await createParticipant({ name: 'Bima' })
    const citra = await createParticipant({ name: 'Citra' })
    const outsider = await createParticipant()
    await createPartnerRequest(owner, bima, { createdAt: offsetDays(-3) })
    await createPartnerRequest(owner, citra, { createdAt: offsetDays(-0.5) })
    const dani = await createParticipant({ name: 'Dani' })
    await createPartnerRequest(dani, owner, { createdAt: offsetDays(-2) })
    await createPartnerRequest(outsider, bima)

    const sent = await listRequests(prisma, owner.id, { box: 'sent' }, NOW)
    const received = await listRequests(prisma, owner.id, { box: 'received' }, NOW)
    const json = JSON.stringify([sent, received])

    expect(sent.items.map((item) => item.partner.displayName)).toEqual(['Citra', 'Bima'])
    expect(sent.items[0]).toMatchObject({
      direction: 'sent',
      partner: { profileId: citra.profileId, ageBand: '27+', deleted: false },
    })
    expect(received.items.map((item) => item.partner.displayName)).toEqual(['Dani'])
    expect(sent.pendingSlotsLeft).toBe(8)
    expect(sent.sentTodayLeft).toBe(9)

    for (const userId of [owner.id, bima.id, citra.id, dani.id, outsider.id]) {
      expect(json).not.toContain(userId)
    }

    expect(json).not.toMatch(/birthYear|userId|email|@kobo\.test|phone/i)
  })

  it('pages at 20', async () => {
    const sender = await createParticipant()
    const target = await createParticipant()

    for (let i = 0; i < 25; i++) {
      await createPartnerRequest(sender, target, {
        status: 'CANCELLED',
        createdAt: offsetDays(-i - 1),
        decidedAt: NOW,
      })
    }

    const page = await listRequests(prisma, sender.id, { box: 'sent' }, NOW)

    expect(page.items).toHaveLength(20)
  })

  it('shows "Pengguna KoBo" when the partner profile was deleted', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    await sendPartnerRequest(sender, recipient)
    await prisma.matchingProfile.delete({ where: { id: recipient.profileId } })

    const sentBox = await listRequests(prisma, sender.id, { box: 'sent' }, NOW)
    const firstItem = requireValue(sentBox.items[0], 'deleted partner request item')

    expect(firstItem.partner).toEqual({
      profileId: null,
      displayName: 'Pengguna KoBo',
      deleted: true,
      ageBand: null,
    })
    expect(firstItem.match).toBeNull()
  })
})

describe('connections', () => {
  it('lists live first with partner display info and leaks no PII', async () => {
    const owner = await createParticipant()
    const bima = await createParticipant({ name: 'Bima' })
    const citra = await createParticipant({ name: 'Citra' })
    const endedConnection = await createConnection(owner, bima)
    await prisma.partnerConnection.update({
      where: { id: endedConnection.id },
      data: { endedAt: NOW, endedById: owner.id, endReason: 'ENDED_BY_USER' },
    })
    await createConnection(owner, citra)

    const connections = await listConnections(prisma, owner.id, NOW)
    const firstConnection = requireValue(connections[0], 'first connection')
    const secondConnection = requireValue(connections[1], 'second connection')
    const json = JSON.stringify(connections)

    const connectionSummaries = connections.map((connection) => [
      connection.partner.displayName,
      connection.endedAt === null,
    ])

    expect(connectionSummaries).toEqual([
      ['Citra', true],
      ['Bima', false],
    ])
    expect(secondConnection.endReason).toBe('ENDED_BY_USER')
    expect(firstConnection.partner.profileId).toBe(citra.profileId)

    for (const userId of [owner.id, bima.id, citra.id]) {
      expect(json).not.toContain(userId)
    }

    expect(json).not.toMatch(/birthYear|userId|email|@kobo\.test/i)
  })

  it('shows "Pengguna KoBo" for a deleted partner profile', async () => {
    const owner = await createParticipant()
    const partner = await createParticipant()
    await createConnection(owner, partner)
    await prisma.matchingProfile.delete({ where: { id: partner.profileId } })

    const connections = await listConnections(prisma, owner.id, NOW)
    const connection = requireValue(connections[0], 'deleted partner connection')

    expect(connection.partner.displayName).toBe('Pengguna KoBo')
    expect(connection.partner.deleted).toBe(true)
  })

  it('ends a connection for a participant only, recording who and why', async () => {
    const first = await createParticipant()
    const second = await createParticipant()
    const outsider = await createParticipant()
    const connection = await createConnection(first, second)

    expect(await errorCode(endConnection(prisma, outsider.id, connection.id, NOW))).toBe(
      'NOT_FOUND',
    )
    expect(await errorCode(endConnection(prisma, first.id, 'nope', NOW))).toBe('NOT_FOUND')

    await endConnection(prisma, second.id, connection.id, NOW)
    const row = await prisma.partnerConnection.findUniqueOrThrow({ where: { id: connection.id } })

    expect(row).toMatchObject({ endedById: second.id, endReason: 'ENDED_BY_USER' })
    expect(row.endedAt?.getTime()).toBe(NOW.getTime())
    expect(await errorCode(endConnection(prisma, first.id, connection.id, offsetDays(1)))).toBe(
      'CONFLICT',
    )
  })
})

describe('tRPC wiring', () => {
  it('runs the full flow through the router and refuses non-participants with NOT_FOUND', async () => {
    const sender = await createParticipant()
    const recipient = await createParticipant()
    const outsiderUser = await createParticipant()

    const sentRequest = await callerFor(sender.id).matching.request.send({
      profileId: recipient.profileId,
      message: 'Halo',
    })
    expect(sentRequest.status).toBe('PENDING')

    const outsider = callerFor(outsiderUser.id).matching
    expect((await err(outsider.request.cancel({ requestId: sentRequest.id })))?.code).toBe(
      'NOT_FOUND',
    )
    expect((await err(outsider.request.decline({ requestId: sentRequest.id })))?.code).toBe(
      'NOT_FOUND',
    )
    expect((await err(outsider.request.accept({ requestId: sentRequest.id })))?.code).toBe(
      'NOT_FOUND',
    )
    expect(
      (await callerFor(outsiderUser.id).matching.request.list({ box: 'received' })).items,
    ).toHaveLength(0)

    const connection = await callerFor(recipient.id).matching.request.accept({
      requestId: sentRequest.id,
    })
    expect((await err(outsider.connection.end({ connectionId: connection.id })))?.code).toBe(
      'NOT_FOUND',
    )
    expect(await callerFor(sender.id).matching.connection.list()).toHaveLength(1)

    await callerFor(sender.id).matching.connection.end({ connectionId: connection.id })
    const recipientConnections = await callerFor(recipient.id).matching.connection.list()
    const endedConnection = requireValue(recipientConnections[0], 'ended connection')

    expect(endedConnection.endedAt).not.toBeNull()
  })

  it('refuses an unverified student at the guard', async () => {
    const unverified = await createParticipant({ verified: false })
    const recipient = await createParticipant()

    const sendError = await err(
      callerFor(unverified.id).matching.request.send({ profileId: recipient.profileId }),
    )

    expect(sendError?.code).toBe('FORBIDDEN')
  })
})
