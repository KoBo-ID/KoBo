import { isStudentVerified } from '@kobo/shared/domain'
import { Cron } from 'croner'

import type { PrismaClient } from '../db/client.ts'
import { beat, registerWorker } from '../health.ts'
import { expireRequests } from './requests.ts'

const MS_PER_MINUTE = 60_000
const MS_PER_HOUR = 3_600_000
const MS_PER_DAY = 86_400_000

export const DIGEST_MIN_AGE_MS = 15 * MS_PER_MINUTE
export const DIGEST_GAP_MS = 6 * MS_PER_HOUR
export const MESSAGE_RETENTION_DAYS = 90
export const MATCHING_MAINTENANCE_CRON = '17 * * * *'

const HOURLY_STALE_MS = 3 * MS_PER_HOUR + 30 * MS_PER_MINUTE

export interface MatchingMaintenanceResult {
  expired: number
  cancelled: number
  digests: number
  purged: number
}

interface DigestConnection {
  id: string
  createdAt: Date
  userAId: string
  userBId: string
  readStates: { userId: string; lastReadAt: Date; lastDigestAt: Date | null }[]
}

const originUrl = () => (process.env.BETTER_AUTH_URL ?? '').replace(/\/+$/, '')

async function cancelUnverified(prisma: PrismaClient, now: Date): Promise<number> {
  const pendingRequests = await prisma.partnerRequest.findMany({
    where: { status: 'PENDING' },
    select: {
      id: true,
      from: { select: { isDemo: true, campusEmailVerifiedAt: true, campusVerifiedUntil: true } },
      to: { select: { isDemo: true, campusEmailVerifiedAt: true, campusVerifiedUntil: true } },
    },
  })
  const isVerifiedUser = (user: {
    isDemo: boolean
    campusEmailVerifiedAt: Date | null
    campusVerifiedUntil: Date | null
  }) => user.isDemo || isStudentVerified(user, now)
  const unverifiedRequests = pendingRequests.filter(
    (request) => !isVerifiedUser(request.from) || !isVerifiedUser(request.to),
  )
  const requestIds = unverifiedRequests.map((request) => request.id)

  if (requestIds.length === 0) {
    return 0
  }

  const result = await prisma.partnerRequest.updateMany({
    where: { id: { in: requestIds }, status: 'PENDING' },
    data: { status: 'CANCELLED', decidedAt: now },
  })
  return result.count
}

async function sendDigestForParticipant(
  prisma: PrismaClient,
  connection: DigestConnection,
  userId: string,
  partnerId: string,
  now: Date,
): Promise<boolean> {
  const readState = connection.readStates.find((state) => state.userId === userId)
  const lastReadAt = readState?.lastReadAt ?? connection.createdAt
  const lastDigestAt = readState?.lastDigestAt ?? null
  if (lastDigestAt && now.getTime() - lastDigestAt.getTime() < DIGEST_GAP_MS) {
    return false
  }

  const unreadCutoff = new Date(now.getTime() - DIGEST_MIN_AGE_MS)
  const unreadMessages = await prisma.partnerMessage.findMany({
    where: {
      connectionId: connection.id,
      senderId: partnerId,
      createdAt: { gt: lastReadAt, lte: unreadCutoff },
    },
    select: { createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: 1,
  })
  const latestUnread = unreadMessages[0]
  if (!latestUnread) {
    return false
  }
  if (lastDigestAt && latestUnread.createdAt <= lastDigestAt) {
    return false
  }

  const [recipient, sender] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        name: true,
        notifyOptOut: true,
        matchingProfile: { select: { emailOptOut: true } },
      },
    }),
    prisma.matchingProfile.findUnique({
      where: { userId: partnerId },
      select: { displayName: true },
    }),
  ])
  if (!recipient || recipient.notifyOptOut || recipient.matchingProfile?.emailOptOut) {
    return false
  }

  await prisma.$transaction([
    prisma.connectionReadState.upsert({
      where: { connectionId_userId: { connectionId: connection.id, userId } },
      create: { connectionId: connection.id, userId, lastReadAt, lastDigestAt: now },
      update: { lastDigestAt: now },
    }),
    prisma.emailOutbox.create({
      data: {
        to: recipient.email,
        template: 'matching-digest',
        payload: {
          name: recipient.name,
          from: sender?.displayName ?? 'Teman sekamar',
          url: `${originUrl()}/teman-sekamar/pesan/${connection.id}`,
        },
      },
    }),
  ])

  return true
}

async function sendDigests(prisma: PrismaClient, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - DIGEST_MIN_AGE_MS)
  const connections = await prisma.partnerConnection.findMany({
    where: { endedAt: null, messages: { some: { createdAt: { lte: cutoff } } } },
    select: {
      id: true,
      createdAt: true,
      userAId: true,
      userBId: true,
      readStates: { select: { userId: true, lastReadAt: true, lastDigestAt: true } },
    },
  })
  let sentCount = 0

  for (const connection of connections) {
    const pairs = [
      [connection.userAId, connection.userBId],
      [connection.userBId, connection.userAId],
    ] as const
    for (const [userId, partnerId] of pairs) {
      if (await sendDigestForParticipant(prisma, connection, userId, partnerId, now)) {
        sentCount++
      }
    }
  }

  return sentCount
}

async function purgeMessages(prisma: PrismaClient, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - MESSAGE_RETENTION_DAYS * MS_PER_DAY)
  const result = await prisma.partnerMessage.deleteMany({
    where: { connection: { endedAt: { lt: cutoff } } },
  })
  return result.count
}

export async function runMatchingMaintenance(
  prisma: PrismaClient,
  now: Date,
): Promise<MatchingMaintenanceResult> {
  const expired = await expireRequests(prisma, now)
  const cancelled = await cancelUnverified(prisma, now)
  const digests = await sendDigests(prisma, now)
  const purged = await purgeMessages(prisma, now)

  return { expired, cancelled, digests, purged }
}

export function startMatchingMaintenance(prisma: PrismaClient): () => void {
  registerWorker('matching-maintenance', HOURLY_STALE_MS)
  const job = new Cron(
    MATCHING_MAINTENANCE_CRON,
    { timezone: 'Asia/Jakarta', protect: true },
    async () => {
      try {
        const result = await runMatchingMaintenance(prisma, new Date())
        console.log(
          `[matching] maintenance: ${result.expired} expired, ${result.cancelled} cancelled, ${result.digests} digest(s), ${result.purged} message(s) purged`,
        )
        beat('matching-maintenance')
      } catch (error) {
        const message = error instanceof Error ? error.message : error
        console.error('[matching] maintenance failed:', message)
      }
    },
  )
  return () => job.stop()
}
