import { compareQueue, matchOffers, OFFER_HOURS } from '@kobo/shared/domain'

import type { PrismaClient } from './db/client.ts'
import type { Prisma } from './generated/prisma/client.ts'
import { heartbeatJob } from './health.ts'
import { startPeriodic, type StopWorker } from './worker.ts'

const MS_PER_HOUR = 3600_000
const DEFAULT_WORKER_INTERVAL_MS = 15_000

type Tx = Prisma.TransactionClient

export async function lockKos(tx: Tx, kosId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "Kos" WHERE id = ${kosId} FOR UPDATE`
}

export const liveOffer = (now: Date): Prisma.WaitlistEntryWhereInput => ({
  status: 'OFFERED',
  NOT: { application: { status: { in: ['REJECTED', 'WITHDRAWN'] } } },
  OR: [{ offerExpiresAt: { gte: now } }, { application: { status: 'PENDING' } }],
})

export async function roomClaims(db: Tx, kosId: string, now: Date): Promise<Map<string, string>> {
  const offers = await db.waitlistEntry.findMany({
    where: { kosId, ...liveOffer(now) },
    select: { userId: true, offeredRoomId: true },
  })
  const claims = new Map<string, string>()
  for (const offer of offers) {
    if (offer.offeredRoomId) {
      claims.set(offer.offeredRoomId, offer.userId)
    }
  }

  const waiting = await db.waitlistEntry.findMany({
    where: { kosId, status: 'WAITING', kos: { archivedAt: null } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, userId: true, roomType: true, createdAt: true },
  })
  if (waiting.length === 0) {
    return claims
  }

  const rooms = await db.room.findMany({
    where: {
      kosId,
      archivedAt: null,
      kos: { archivedAt: null },
      id: { notIn: [...claims.keys()] },
      tenancies: {
        none: {
          OR: [{ status: 'ACTIVE' }, { status: 'PENDING', expiresAt: { gt: now } }],
        },
      },
    },
    orderBy: { roomNumber: 'asc' },
    select: { id: true, type: true },
  })
  const userByEntryId = new Map(waiting.map((entry) => [entry.id, entry.userId]))
  const sortedWaiting = [...waiting].sort(compareQueue)
  const matchedOffers = matchOffers(sortedWaiting, rooms)

  for (const offer of matchedOffers) {
    const userId = userByEntryId.get(offer.entryId)
    if (userId) {
      claims.set(offer.roomId, userId)
    }
  }

  return claims
}

export async function advanceWaitlist(tx: Tx, kosId: string, now: Date): Promise<number> {
  await lockKos(tx, kosId)

  await tx.waitlistEntry.updateMany({
    where: { kosId, status: 'OFFERED', application: { status: 'APPROVED' } },
    data: { status: 'FULFILLED', resolvedAt: now },
  })
  await tx.waitlistEntry.updateMany({
    where: {
      kosId,
      status: 'OFFERED',
      OR: [
        { application: { status: { in: ['REJECTED', 'WITHDRAWN'] } } },
        { offerExpiresAt: { lt: now }, NOT: { application: { status: 'PENDING' } } },
      ],
    },
    data: { status: 'EXPIRED', resolvedAt: now },
  })

  const kos = await tx.kos.findUnique({ where: { id: kosId }, select: { archivedAt: true } })
  if (!kos || kos.archivedAt) {
    return 0
  }

  const waiting = await tx.waitlistEntry.findMany({
    where: { kosId, status: 'WAITING' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      user: { select: { name: true, email: true } },
      kos: { select: { name: true } },
    },
  })
  if (waiting.length === 0) {
    return 0
  }

  const rooms = await tx.room.findMany({
    where: {
      kosId,
      archivedAt: null,
      tenancies: {
        none: {
          OR: [{ status: 'ACTIVE' }, { status: 'PENDING', expiresAt: { gt: now } }],
        },
      },
      waitlistOffers: { none: { status: 'OFFERED' } },
    },
    orderBy: { roomNumber: 'asc' },
    select: { id: true, type: true, roomNumber: true },
  })
  const offers = matchOffers(waiting, rooms)
  if (offers.length === 0) {
    return 0
  }

  const appOrigin = (process.env.BETTER_AUTH_URL ?? '').replace(/\/+$/, '')
  const offerExpiresAt = new Date(now.getTime() + OFFER_HOURS * MS_PER_HOUR)
  const waitingById = new Map(waiting.map((entry) => [entry.id, entry]))
  const roomsById = new Map(rooms.map((room) => [room.id, room]))
  const planned = offers.map((offer) => {
    const entry = waitingById.get(offer.entryId)
    const room = roomsById.get(offer.roomId)
    if (!entry || !room) {
      throw new Error('Matched waitlist entry or room not found')
    }

    return { entry, room }
  })

  await Promise.all(
    planned.map(({ entry, room }) =>
      tx.waitlistEntry.update({
        where: { id: entry.id },
        data: { status: 'OFFERED', offeredRoomId: room.id, offerExpiresAt },
      }),
    ),
  )
  await tx.emailOutbox.createMany({
    data: planned.map(({ entry, room }) => ({
      to: entry.user.email,
      template: 'waitlist-offer',
      payload: {
        name: entry.user.name,
        kosName: entry.kos.name,
        roomNumber: room.roomNumber,
        expiresAt: offerExpiresAt.toISOString(),
        url: `${appOrigin}/kos/${kosId}`,
      },
    })),
  })

  return offers.length
}

export async function advanceAllWaitlists(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<number> {
  const kosList = await prisma.waitlistEntry.findMany({
    where: { status: { in: ['WAITING', 'OFFERED'] } },
    distinct: ['kosId'],
    select: { kosId: true },
  })
  let offered = 0

  for (const { kosId } of kosList) {
    try {
      offered += await prisma.$transaction((tx) => advanceWaitlist(tx, kosId, now))
    } catch (error) {
      console.error(
        `[waitlist] advance failed for kos ${kosId}:`,
        error instanceof Error ? error.message : error,
      )
    }
  }

  return offered
}

export function startWaitlistWorker(
  prisma: PrismaClient,
  intervalMs = DEFAULT_WORKER_INTERVAL_MS,
): StopWorker {
  const job = heartbeatJob('waitlist', intervalMs, () => advanceAllWaitlists(prisma))
  return startPeriodic('waitlist', intervalMs, job)
}
