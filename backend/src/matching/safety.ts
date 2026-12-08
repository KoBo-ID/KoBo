import type { MatchBlockView } from '@kobo/shared/types'
import { TRPCError } from '@trpc/server'

import type { PrismaClient } from '../db/client.ts'
import { DELETED_PARTNER_NAME, loadMyConnection } from './messages.ts'
import type { Db } from './profiles.ts'

export const HIDE_THRESHOLD = 3
export const SNAPSHOT_MESSAGES = 50
export const PROFIL_PALSU_HINT = 'Gender tidak sesuai'

const MAX_REVIEWER_LABEL_LENGTH = 500

const pairWhere = (firstUserId: string, secondUserId: string) => [
  { userAId: firstUserId, userBId: secondUserId },
  { userAId: secondUserId, userBId: firstUserId },
]

async function cancelPendingForUser(tx: Db, userId: string, now: Date): Promise<void> {
  await tx.partnerRequest.updateMany({
    where: { status: 'PENDING', OR: [{ fromUserId: userId }, { toUserId: userId }] },
    data: { status: 'CANCELLED', decidedAt: now },
  })
}

export async function blockInTx(
  tx: Db,
  blockerId: string,
  blockedId: string,
  now = new Date(),
): Promise<void> {
  await tx.userBlock.upsert({
    where: { blockerId_blockedId: { blockerId, blockedId } },
    create: { blockerId, blockedId },
    update: {},
  })
  await tx.partnerConnection.updateMany({
    where: { endedAt: null, OR: pairWhere(blockerId, blockedId) },
    data: { endedAt: now, endedById: blockerId, endReason: 'BLOCKED' },
  })
  await tx.partnerRequest.updateMany({
    where: {
      status: 'PENDING',
      OR: [
        { fromUserId: blockerId, toUserId: blockedId },
        { fromUserId: blockedId, toUserId: blockerId },
      ],
    },
    data: { status: 'CANCELLED', decidedAt: now },
  })
}

async function profileOrThrow(db: Db, userId: string, profileId: string) {
  const profile = await db.matchingProfile.findUnique({
    where: { id: profileId },
    select: { id: true, userId: true },
  })
  if (!profile) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Profil tidak ditemukan.' })
  }
  if (profile.userId === userId) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Kamu tidak bisa melakukan ini pada dirimu sendiri.',
    })
  }

  return profile
}

export async function blockProfile(
  prisma: PrismaClient,
  userId: string,
  profileId: string,
  now = new Date(),
): Promise<{ ok: true }> {
  const profile = await profileOrThrow(prisma, userId, profileId)
  await prisma.$transaction((tx) => blockInTx(tx, userId, profile.userId, now))
  return { ok: true }
}

export async function unblock(db: Db, userId: string, blockId: string): Promise<{ ok: true }> {
  const result = await db.userBlock.deleteMany({ where: { id: blockId, blockerId: userId } })
  if (result.count === 0) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Blokir tidak ditemukan.' })
  }
  return { ok: true }
}

export async function listBlocks(db: Db, userId: string): Promise<MatchBlockView[]> {
  const rows = await db.userBlock.findMany({
    where: { blockerId: userId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: {
      blocked: { select: { matchingProfile: { select: { id: true, displayName: true } } } },
    },
  })
  return rows.map((row) => ({
    id: row.id,
    profileId: row.blocked.matchingProfile?.id ?? null,
    displayName: row.blocked.matchingProfile?.displayName ?? DELETED_PARTNER_NAME,
    createdAt: row.createdAt.toISOString(),
  }))
}

export interface ReportArgs {
  profileId: string
  reason: 'PELECEHAN' | 'SPAM_PENIPUAN' | 'PROFIL_PALSU' | 'KONTEN_TIDAK_PANTAS' | 'LAINNYA'
  detail?: string
  connectionId?: string
  messageId?: string
}

async function hideCount(db: Db, reportedId: string): Promise<number> {
  const rows = await db.userReport.findMany({
    where: { reportedId, status: 'OPEN', countsForHide: true },
    select: { reporterId: true },
    distinct: ['reporterId'],
  })
  return rows.length
}

type SnapshotMessage = {
  id: string
  from: 'pelapor' | 'terlapor'
  body: string
  hadContact: boolean
  createdAt: string
}

export async function reportProfile(
  prisma: PrismaClient,
  userId: string,
  input: ReportArgs,
  now = new Date(),
): Promise<{ ok: true }> {
  const target = await profileOrThrow(prisma, userId, input.profileId)
  const conversationNotFound = () =>
    new TRPCError({ code: 'NOT_FOUND', message: 'Percakapan tidak ditemukan.' })

  let connectionId = input.connectionId ?? null
  if (input.messageId) {
    const message = await prisma.partnerMessage.findUnique({
      where: { id: input.messageId },
      select: { connectionId: true },
    })
    if (!message || (connectionId && message.connectionId !== connectionId)) {
      throw conversationNotFound()
    }
    connectionId = message.connectionId
  }
  if (connectionId) {
    const connection = await loadMyConnection(prisma, userId, connectionId)
    const isTargetInConnection =
      connection &&
      (connection.userAId === target.userId || connection.userBId === target.userId)
    if (!isTargetInConnection) {
      throw conversationNotFound()
    }
  }

  const [requestCount, connectionCount, duplicateCount] = await Promise.all([
    prisma.partnerRequest.count({
      where: {
        OR: [
          { fromUserId: userId, toUserId: target.userId },
          { fromUserId: target.userId, toUserId: userId },
        ],
      },
    }),
    prisma.partnerConnection.count({ where: { OR: pairWhere(userId, target.userId) } }),
    prisma.userReport.count({
      where: { reporterId: userId, reportedId: target.userId, status: 'OPEN' },
    }),
  ])
  if (duplicateCount > 0) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'Kamu sudah melaporkan pengguna ini. Laporanmu sedang ditinjau.',
    })
  }
  const isRelated = requestCount + connectionCount > 0

  let snapshot: SnapshotMessage[] | null = null
  if (!connectionId) {
    const connection = await prisma.partnerConnection.findFirst({
      where: { OR: pairWhere(userId, target.userId) },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    })
    connectionId = connection?.id ?? null
  }
  if (connectionId) {
    const messages = await prisma.partnerMessage.findMany({
      where: { connectionId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: SNAPSHOT_MESSAGES,
    })
    const chronological = messages.reverse()
    snapshot = chronological.map((message) => ({
      id: message.id,
      from: message.senderId === userId ? 'pelapor' : 'terlapor',
      body: message.body,
      hadContact: message.hadContact,
      createdAt: message.createdAt.toISOString(),
    }))
  }

  await prisma.$transaction(async (tx) => {
    await tx.userReport.create({
      data: {
        reporterId: userId,
        reportedId: target.userId,
        reason: input.reason,
        detail: input.detail ?? '',
        connectionId,
        messageId: input.messageId ?? null,
        snapshot: snapshot ?? undefined,
        countsForHide: isRelated,
        createdAt: now,
      },
    })
    if (isRelated && input.reason === 'PELECEHAN') {
      await blockInTx(tx, userId, target.userId, now)
    }
    if ((await hideCount(tx, target.userId)) >= HIDE_THRESHOLD) {
      await tx.matchingProfile.updateMany({
        where: { id: target.id, hiddenByReportsAt: null },
        data: { hiddenByReportsAt: now, active: false },
      })
      await cancelPendingForUser(tx, target.userId, now)
    }
  })

  return { ok: true }
}

export class ReportReviewError extends Error {}

export interface OpenReportRow {
  id: string
  createdAt: Date
  reason: string
  reporter: string
  reported: string
  openAgainstReported: number
  countsForHide: boolean
}

const nameOf = (user: { name: string; matchingProfile: { displayName: string } | null }) =>
  user.matchingProfile?.displayName ?? user.name

export async function listOpenReports(db: Db): Promise<OpenReportRow[]> {
  const rows = await db.userReport.findMany({
    where: { status: 'OPEN' },
    orderBy: { createdAt: 'asc' },
    include: {
      reporter: { select: { name: true, matchingProfile: { select: { displayName: true } } } },
      reported: { select: { name: true, matchingProfile: { select: { displayName: true } } } },
    },
  })
  const counts = new Map<string, number>()

  for (const row of rows) {
    counts.set(row.reportedId, (counts.get(row.reportedId) ?? 0) + 1)
  }

  return rows.map((row) => ({
    id: row.id,
    createdAt: row.createdAt,
    reason: row.reason,
    reporter: nameOf(row.reporter),
    reported: nameOf(row.reported),
    openAgainstReported: counts.get(row.reportedId) ?? 0,
    countsForHide: row.countsForHide,
  }))
}

export async function showReport(db: Db, id: string) {
  const report = await db.userReport.findUnique({
    where: { id },
    include: {
      reporter: {
        select: {
          id: true,
          name: true,
          email: true,
          matchingProfile: { select: { displayName: true } },
        },
      },
      reported: {
        select: {
          id: true,
          name: true,
          email: true,
          matchingProfile: {
            select: {
              id: true,
              displayName: true,
              gender: true,
              birthYear: true,
              active: true,
              hiddenByReportsAt: true,
            },
          },
        },
      },
    },
  })
  if (!report) {
    throw new ReportReviewError('Laporan tidak ditemukan.')
  }
  return report
}

async function closeAndLoad(tx: Db, id: string) {
  const report = await tx.userReport.findUnique({ where: { id } })
  if (!report) {
    throw new ReportReviewError('Laporan tidak ditemukan.')
  }
  if (report.status !== 'OPEN') {
    throw new ReportReviewError(`Laporan ini sudah ditutup (${report.status}).`)
  }
  return report
}

const reviewerLabel = (reviewer: string, note?: string) =>
  (note ? `${reviewer}: ${note}` : reviewer).slice(0, MAX_REVIEWER_LABEL_LENGTH)

export async function actionReport(
  prisma: PrismaClient,
  id: string,
  options: { reviewer: string; note?: string },
  now = new Date(),
): Promise<{ closed: number }> {
  return prisma.$transaction(async (tx) => {
    const report = await closeAndLoad(tx, id)
    const result = await tx.userReport.updateMany({
      where: { reportedId: report.reportedId, status: 'OPEN' },
      data: {
        status: 'ACTIONED',
        reviewer: reviewerLabel(options.reviewer, options.note),
        decidedAt: now,
      },
    })
    await tx.matchingProfile.updateMany({
      where: { userId: report.reportedId },
      data: { active: false, hiddenByReportsAt: now },
    })
    await cancelPendingForUser(tx, report.reportedId, now)
    await tx.partnerConnection.updateMany({
      where: {
        endedAt: null,
        OR: [{ userAId: report.reportedId }, { userBId: report.reportedId }],
      },
      data: { endedAt: now, endedById: null, endReason: 'BLOCKED' },
    })

    return { closed: result.count }
  })
}

export async function dismissReport(
  prisma: PrismaClient,
  id: string,
  options: { reviewer: string; note?: string },
  now = new Date(),
): Promise<{ cleared: boolean }> {
  return prisma.$transaction(async (tx) => {
    const report = await closeAndLoad(tx, id)
    await tx.userReport.update({
      where: { id },
      data: {
        status: 'DISMISSED',
        reviewer: reviewerLabel(options.reviewer, options.note),
        decidedAt: now,
      },
    })

    if ((await hideCount(tx, report.reportedId)) < HIDE_THRESHOLD) {
      const updated = await tx.matchingProfile.updateMany({
        where: { userId: report.reportedId, hiddenByReportsAt: { not: null } },
        data: { hiddenByReportsAt: null },
      })
      return { cleared: updated.count > 0 }
    }

    return { cleared: false }
  })
}
