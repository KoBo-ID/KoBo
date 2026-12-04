import { compareQueue, matchOffers, OFFER_HOURS } from '@kobo/shared/domain'
import type { PrismaClient } from './db/client.ts'
import type { Prisma } from './generated/prisma/client.ts'
import { heartbeatJob } from './health.ts'
import { startPeriodic, type StopWorker } from './worker.ts'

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
  const offers = await db.waitlistEntry.findMany({ where: { kosId, ...liveOffer(now) }, select: { userId: true, offeredRoomId: true } })
  const claims = new Map<string, string>()
  for (const o of offers) if (o.offeredRoomId) claims.set(o.offeredRoomId, o.userId)

  const waiting = await db.waitlistEntry.findMany({
    where: { kosId, status: 'WAITING', kos: { archivedAt: null } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, userId: true, roomType: true, createdAt: true },
  })
  if (waiting.length === 0) return claims
  const rooms = await db.room.findMany({
    where: {
      kosId,
      archivedAt: null,
      kos: { archivedAt: null },
      id: { notIn: [...claims.keys()] },
      tenancies: { none: { OR: [{ status: 'ACTIVE' }, { status: 'PENDING', expiresAt: { gt: now } }] } },
    },
    orderBy: { roomNumber: 'asc' },
    select: { id: true, type: true },
  })
  const userOf = new Map(waiting.map((w) => [w.id, w.userId]))
  for (const o of matchOffers([...waiting].sort(compareQueue), rooms)) claims.set(o.roomId, userOf.get(o.entryId)!)
  return claims
}

export async function advanceWaitlist(tx: Tx, kosId: string, now: Date): Promise<number> {
  await lockKos(tx, kosId)

  await tx.waitlistEntry.updateMany({ where: { kosId, status: 'OFFERED', application: { status: 'APPROVED' } }, data: { status: 'FULFILLED', resolvedAt: now } })
  await tx.waitlistEntry.updateMany({
    where: {
      kosId,
      status: 'OFFERED',
      OR: [{ application: { status: { in: ['REJECTED', 'WITHDRAWN'] } } }, { offerExpiresAt: { lt: now }, NOT: { application: { status: 'PENDING' } } }],
    },
    data: { status: 'EXPIRED', resolvedAt: now },
  })

  const kos = await tx.kos.findUnique({ where: { id: kosId }, select: { archivedAt: true } })
  if (!kos || kos.archivedAt) return 0

  const waiting = await tx.waitlistEntry.findMany({
    where: { kosId, status: 'WAITING' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { user: { select: { name: true, email: true } }, kos: { select: { name: true } } },
  })
  if (waiting.length === 0) return 0

  const rooms = await tx.room.findMany({
    where: {
      kosId,
      archivedAt: null,
      tenancies: { none: { OR: [{ status: 'ACTIVE' }, { status: 'PENDING', expiresAt: { gt: now } }] } },
      waitlistOffers: { none: { status: 'OFFERED' } },
    },
    orderBy: { roomNumber: 'asc' },
    select: { id: true, type: true, roomNumber: true },
  })
  const offers = matchOffers(waiting, rooms)
  if (offers.length === 0) return 0

  const origin = (process.env.BETTER_AUTH_URL ?? '').replace(/\/+$/, '')
  const offerExpiresAt = new Date(now.getTime() + OFFER_HOURS * 3600_000)
  const planned = offers.map((o) => ({ entry: waiting.find((w) => w.id === o.entryId)!, room: rooms.find((r) => r.id === o.roomId)! }))
  await Promise.all(planned.map(({ entry, room }) => tx.waitlistEntry.update({ where: { id: entry.id }, data: { status: 'OFFERED', offeredRoomId: room.id, offerExpiresAt } })))
  await tx.emailOutbox.createMany({
    data: planned.map(({ entry, room }) => ({
      to: entry.user.email,
      template: 'waitlist-offer',
      payload: { name: entry.user.name, kosName: entry.kos.name, roomNumber: room.roomNumber, expiresAt: offerExpiresAt.toISOString(), url: `${origin}/kos/${kosId}` },
    })),
  })
  return offers.length
}

export async function advanceAllWaitlists(prisma: PrismaClient, now: Date = new Date()): Promise<number> {
  const kos = await prisma.waitlistEntry.findMany({ where: { status: { in: ['WAITING', 'OFFERED'] } }, distinct: ['kosId'], select: { kosId: true } })
  let offered = 0
  for (const { kosId } of kos) {
    try {
      offered += await prisma.$transaction((tx) => advanceWaitlist(tx, kosId, now))
    } catch (err) {
      console.error(`[waitlist] advance failed for kos ${kosId}:`, err instanceof Error ? err.message : err)
    }
  }
  return offered
}

export function startWaitlistWorker(prisma: PrismaClient, intervalMs = 15_000): StopWorker {
  return startPeriodic('waitlist', intervalMs, heartbeatJob('waitlist', intervalMs, () => advanceAllWaitlists(prisma)))
}
