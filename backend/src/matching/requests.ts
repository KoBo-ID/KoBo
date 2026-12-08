import {
  ageBand,
  containsContactInfo,
  hardFilter,
  isStudentVerified,
  matchBand,
  matchScore,
} from '@kobo/shared/domain'
import type {
  MatchScoreView,
  PartnerConnectionView,
  PartnerRef,
  PartnerRequestList,
  PartnerRequestView,
} from '@kobo/shared/types'
import { TRPCError } from '@trpc/server'

import type { PrismaClient } from '../db/client.ts'
import { demoIsolationOn } from '../demoIsolation.ts'
import type { Prisma } from '../generated/prisma/client.ts'
import { MAX_RADIUS_KM, toMatchInput } from './profiles.ts'

type Tx = Prisma.TransactionClient
type Db = PrismaClient | Tx

const MS_PER_HOUR = 3_600_000
const MS_PER_DAY = 86_400_000
const SEEN_DAYS = 30
const MAX_CONNECTIONS_LIST = 50

export const REQUEST_TTL_DAYS = 14
export const COOLDOWN_DAYS = 30
export const MAX_PENDING_OUT = 10
export const MAX_SENT_PER_DAY = 10
export const MAX_LIVE_CONNECTIONS = 3
export const MIN_PROFILE_AGE_HOURS = 24
export const LIST_PAGE = 20

export const CAP_MESSAGE = 'Akhiri satu koneksi dulu sebelum menerima permintaan baru.'
export const YOUNG_PROFILE_MESSAGE =
  'Profil baru bisa mengirim permintaan 24 jam setelah dibuat.'

const pairOf = (firstUserId: string, secondUserId: string): [string, string] =>
  firstUserId < secondUserId ? [firstUserId, secondUserId] : [secondUserId, firstUserId]

const originUrl = () => (process.env.BETTER_AUTH_URL ?? '').replace(/\/+$/, '')

export async function expireRequests(
  db: Db,
  now: Date,
  userIds?: string[],
): Promise<number> {
  const where: Prisma.PartnerRequestWhereInput = { status: 'PENDING', expiresAt: { lte: now } }
  if (userIds) {
    where.OR = [{ fromUserId: { in: userIds } }, { toUserId: { in: userIds } }]
  }
  const result = await db.partnerRequest.updateMany({
    where,
    data: { status: 'EXPIRED', decidedAt: now },
  })
  return result.count
}

const liveWhere = (userId: string): Prisma.PartnerConnectionWhereInput => ({
  endedAt: null,
  OR: [{ userAId: userId }, { userBId: userId }],
})

const liveCount = (db: Db, userId: string) =>
  db.partnerConnection.count({ where: liveWhere(userId) })

async function isBlockedEither(
  db: Db,
  firstUserId: string,
  secondUserId: string,
): Promise<boolean> {
  const count = await db.userBlock.count({
    where: {
      OR: [
        { blockerId: firstUserId, blockedId: secondUserId },
        { blockerId: secondUserId, blockedId: firstUserId },
      ],
    },
  })
  return count > 0
}

type ProfileRow = Prisma.MatchingProfileGetPayload<object>
type MineWithUser = Prisma.MatchingProfileGetPayload<{
  include: { user: { select: { isDemo: true } } }
}>
type ProfileWithUser = Prisma.MatchingProfileGetPayload<{
  include: {
    user: {
      select: {
        email: true
        isDemo: true
        campusEmailVerifiedAt: true
        campusVerifiedUntil: true
        name: true
        accounts: { select: { id: true }; take: 1 }
      }
    }
  }
}>

const userSelect = {
  email: true,
  isDemo: true,
  campusEmailVerifiedAt: true,
  campusVerifiedUntil: true,
  name: true,
  accounts: { select: { id: true }, take: 1 },
} as const

async function isEligible(
  db: Db,
  mine: MineWithUser,
  other: ProfileWithUser,
  now: Date,
  mode: 'send' | 'accept',
): Promise<boolean> {
  if (other.userId === mine.userId) {
    return false
  }
  if (!other.active || other.pausedAt || other.hiddenByReportsAt) {
    return false
  }
  if (other.gender !== mine.gender) {
    return false
  }
  if (other.lastActiveAt.getTime() < now.getTime() - SEEN_DAYS * MS_PER_DAY) {
    return false
  }
  if (!other.user.isDemo && !isStudentVerified(other.user, now)) {
    return false
  }
  if (!mine.user.isDemo && other.user.isDemo) {
    return false
  }
  const isIsolatedRealAccount =
    mine.user.isDemo &&
    demoIsolationOn() &&
    !other.user.isDemo &&
    other.user.accounts.length > 0
  if (isIsolatedRealAccount) {
    return false
  }

  const mineInput = { ...toMatchInput(mine), radiusKm: MAX_RADIUS_KM }
  const otherInput =
    mode === 'accept' ? { ...toMatchInput(other), radiusKm: MAX_RADIUS_KM } : toMatchInput(other)
  if (hardFilter(mineInput, otherInput) !== null) {
    return false
  }

  return !(await isBlockedEither(db, mine.userId, other.userId))
}

function scoreView(
  firstProfile: ProfileRow | undefined,
  secondProfile: ProfileRow | undefined,
): MatchScoreView | null {
  if (!firstProfile || !secondProfile) {
    return null
  }

  const firstInput = toMatchInput(firstProfile)
  const secondInput = toMatchInput(secondProfile)
  const hasHardMismatch = hardFilter(
    { ...firstInput, radiusKm: MAX_RADIUS_KM },
    { ...secondInput, radiusKm: MAX_RADIUS_KM },
  )
  if (hasHardMismatch) {
    return null
  }

  const result = matchScore(firstInput, secondInput)
  return {
    score: result.score,
    band: matchBand(result.score),
    approximate: result.approximate,
    parts: result.parts,
  }
}

function partnerRef(profile: ProfileRow | undefined, now: Date): PartnerRef {
  if (!profile) {
    return { profileId: null, displayName: 'Pengguna KoBo', deleted: true, ageBand: null }
  }
  return {
    profileId: profile.id,
    displayName: profile.displayName,
    deleted: false,
    ageBand: ageBand(profile.birthYear, now),
  }
}

async function profilesByUser(db: Db, userIds: string[]): Promise<Map<string, ProfileRow>> {
  const rows = await db.matchingProfile.findMany({ where: { userId: { in: userIds } } })
  return new Map(rows.map((row) => [row.userId, row]))
}

type RequestRow = Prisma.PartnerRequestGetPayload<object>

async function requestViews(
  db: Db,
  userId: string,
  rows: RequestRow[],
  now: Date,
): Promise<PartnerRequestView[]> {
  if (rows.length === 0) {
    return []
  }

  const otherIds = rows.map((row) => (row.fromUserId === userId ? row.toUserId : row.fromUserId))
  const profiles = await profilesByUser(db, [userId, ...otherIds])
  const mine = profiles.get(userId)
  const hasPendingIncoming = rows.some(
    (row) => row.toUserId === userId && row.status === 'PENDING',
  )
  const isAtCap = hasPendingIncoming ? (await liveCount(db, userId)) >= MAX_LIVE_CONNECTIONS : false

  return rows.map((row) => {
    const isSent = row.fromUserId === userId
    const other = profiles.get(isSent ? row.toUserId : row.fromUserId)
    return {
      id: row.id,
      direction: isSent ? 'sent' : 'received',
      partner: partnerRef(other, now),
      message: row.message,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      match: scoreView(mine, other),
      blockedByCap: !isSent && row.status === 'PENDING' && isAtCap,
    }
  })
}

const notFound = () => new TRPCError({ code: 'NOT_FOUND', message: 'Permintaan tidak ditemukan.' })

async function explainNoTransition(
  db: Db,
  requestId: string,
  role: 'from' | 'to',
  userId: string,
  now: Date,
): Promise<never> {
  const row = await db.partnerRequest.findUnique({ where: { id: requestId } })
  const ownerId = row ? (role === 'from' ? row.fromUserId : row.toUserId) : null
  if (!row || ownerId !== userId) {
    throw notFound()
  }

  if (row.status === 'PENDING') {
    await expireRequests(db, now, [userId])
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'Permintaan ini sudah kedaluwarsa.',
    })
  }
  if (row.status === 'EXPIRED') {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'Permintaan ini sudah kedaluwarsa.',
    })
  }

  throw new TRPCError({ code: 'CONFLICT', message: 'Permintaan ini sudah diproses.' })
}

const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002'

async function lockUsers(tx: Tx, ids: string[]): Promise<void> {
  for (const id of [...ids].sort()) {
    await tx.$queryRaw`SELECT 1 FROM "User" WHERE id = ${id} FOR UPDATE`
  }
}

export async function sendRequest(
  prisma: PrismaClient,
  userId: string,
  input: { profileId: string; message?: string },
  now: Date,
): Promise<PartnerRequestView> {
  const message = (input.message ?? '').trim()
  if (message && containsContactInfo(message)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message:
        'Pesan tidak boleh berisi nomor telepon, email, atau tautan. Bagikan kontak setelah terhubung.',
    })
  }

  try {
    return await prisma.$transaction(async (tx) => {
      await lockUsers(tx, [userId])
      const mine = await tx.matchingProfile.findUnique({
        where: { userId },
        include: { user: { select: { isDemo: true } } },
      })
      if (!mine || !mine.active || mine.pausedAt || mine.hiddenByReportsAt) {
        const reason = mine?.hiddenByReportsAt
          ? 'Profil Anda sedang disembunyikan karena laporan.'
          : 'Aktifkan profil Teman Sekamar Anda untuk mengirim permintaan.'
        throw new TRPCError({ code: 'FORBIDDEN', message: reason })
      }
      if (mine.createdAt.getTime() > now.getTime() - MIN_PROFILE_AGE_HOURS * MS_PER_HOUR) {
        throw new TRPCError({ code: 'FORBIDDEN', message: YOUNG_PROFILE_MESSAGE })
      }

      const target = await tx.matchingProfile.findUnique({
        where: { id: input.profileId },
        include: { user: { select: userSelect } },
      })
      if (target && target.userId === userId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Anda tidak bisa mengirim permintaan ke diri sendiri.',
        })
      }
      if (!target || !(await isEligible(tx, mine, target, now, 'send'))) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Profil tidak ditemukan.' })
      }

      await expireRequests(tx, now, [userId, target.userId])
      const [firstUserId, secondUserId] = pairOf(userId, target.userId)
      const existingConnection = await tx.partnerConnection.findFirst({
        where: { userAId: firstUserId, userBId: secondUserId, endedAt: null },
        select: { id: true },
      })
      if (existingConnection) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'Anda sudah terhubung dengan pengguna ini.',
        })
      }

      const pending = await tx.partnerRequest.findFirst({
        where: {
          status: 'PENDING',
          OR: [
            { fromUserId: userId, toUserId: target.userId },
            { fromUserId: target.userId, toUserId: userId },
          ],
        },
        select: { fromUserId: true },
      })
      if (pending) {
        const pendingMessage =
          pending.fromUserId === userId
            ? 'Permintaan Anda masih menunggu jawaban.'
            : 'Pengguna ini sudah mengirim permintaan kepada Anda. Terima permintaannya di kotak masuk.'
        throw new TRPCError({ code: 'CONFLICT', message: pendingMessage })
      }

      const declined = await tx.partnerRequest.findFirst({
        where: {
          fromUserId: userId,
          toUserId: target.userId,
          status: 'DECLINED',
          decidedAt: { gt: new Date(now.getTime() - COOLDOWN_DAYS * MS_PER_DAY) },
        },
        select: { id: true },
      })
      if (declined) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Permintaan sebelumnya tidak dilanjutkan. Coba lagi beberapa minggu lagi.',
        })
      }

      if ((await liveCount(tx, userId)) >= MAX_LIVE_CONNECTIONS) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message:
            'Anda sudah punya 3 koneksi aktif. Akhiri satu koneksi dulu untuk mengirim permintaan baru.',
        })
      }

      const pendingOutCount = await tx.partnerRequest.count({
        where: { fromUserId: userId, status: 'PENDING' },
      })
      if (pendingOutCount >= MAX_PENDING_OUT) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message:
            'Anda punya 10 permintaan yang belum dijawab. Tunggu jawaban atau batalkan salah satu.',
        })
      }

      const sentTodayCount = await tx.partnerRequest.count({
        where: {
          fromUserId: userId,
          createdAt: { gt: new Date(now.getTime() - MS_PER_DAY) },
        },
      })
      if (sentTodayCount >= MAX_SENT_PER_DAY) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: 'Batas 10 permintaan per hari tercapai. Coba lagi besok.',
        })
      }

      const row = await tx.partnerRequest.create({
        data: {
          fromUserId: userId,
          toUserId: target.userId,
          message,
          createdAt: now,
          expiresAt: new Date(now.getTime() + REQUEST_TTL_DAYS * MS_PER_DAY),
        },
      })
      if (!target.emailOptOut) {
        await tx.emailOutbox.create({
          data: {
            to: target.user.email,
            template: 'matching-request',
            payload: {
              name: target.user.name,
              url: `${originUrl()}/teman-sekamar/permintaan`,
            },
          },
        })
      }

      return {
        id: row.id,
        direction: 'sent' as const,
        partner: partnerRef(target, now),
        message: row.message,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        match: scoreView(mine, target),
        blockedByCap: false,
      }
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'Permintaan untuk pengguna ini sudah ada.',
      })
    }
    throw error
  }
}

async function simpleTransition(
  prisma: PrismaClient,
  userId: string,
  requestId: string,
  role: 'from' | 'to',
  status: 'CANCELLED' | 'DECLINED',
  now: Date,
): Promise<{ ok: true }> {
  const result = await prisma.partnerRequest.updateMany({
    where: {
      id: requestId,
      [role === 'from' ? 'fromUserId' : 'toUserId']: userId,
      status: 'PENDING',
      expiresAt: { gt: now },
    },
    data: { status, decidedAt: now },
  })
  if (result.count === 0) {
    await explainNoTransition(prisma, requestId, role, userId, now)
  }
  return { ok: true }
}

export const cancelRequest = (
  prisma: PrismaClient,
  userId: string,
  requestId: string,
  now: Date,
) => simpleTransition(prisma, userId, requestId, 'from', 'CANCELLED', now)

export const declineRequest = (
  prisma: PrismaClient,
  userId: string,
  requestId: string,
  now: Date,
) => simpleTransition(prisma, userId, requestId, 'to', 'DECLINED', now)

export async function acceptRequest(
  prisma: PrismaClient,
  userId: string,
  requestId: string,
  now: Date,
): Promise<PartnerConnectionView> {
  let connectionId: string | null
  try {
    connectionId = await prisma.$transaction(async (tx) => {
      const peek = await tx.partnerRequest.findUnique({
        where: { id: requestId },
        select: { fromUserId: true, toUserId: true },
      })
      if (!peek || peek.toUserId !== userId) {
        throw notFound()
      }

      await lockUsers(tx, [peek.fromUserId, peek.toUserId])
      const result = await tx.partnerRequest.updateMany({
        where: { id: requestId, toUserId: userId, status: 'PENDING', expiresAt: { gt: now } },
        data: { status: 'ACCEPTED', decidedAt: now },
      })
      if (result.count === 0) {
        return null
      }

      const mine = await tx.matchingProfile.findUnique({
        where: { userId },
        include: { user: { select: { isDemo: true } } },
      })
      const sender = await tx.matchingProfile.findUnique({
        where: { userId: peek.fromUserId },
        include: { user: { select: userSelect } },
      })
      const isMineActive = Boolean(
        mine && mine.active && !mine.pausedAt && !mine.hiddenByReportsAt,
      )
      const isEligibleSender =
        mine &&
        isMineActive &&
        sender &&
        (await isEligible(tx, mine, sender, now, 'accept'))
      if (!isEligibleSender) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Permintaan ini tidak lagi tersedia.' })
      }
      if ((await liveCount(tx, userId)) >= MAX_LIVE_CONNECTIONS) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: CAP_MESSAGE })
      }
      if ((await liveCount(tx, peek.fromUserId)) >= MAX_LIVE_CONNECTIONS) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Pengirim sudah mencapai batas koneksi aktif. Coba lagi nanti.',
        })
      }

      const [firstUserId, secondUserId] = pairOf(userId, peek.fromUserId)
      const connection = await tx.partnerConnection.create({
        data: { userAId: firstUserId, userBId: secondUserId, requestId, createdAt: now },
      })
      if (!sender.emailOptOut) {
        await tx.emailOutbox.create({
          data: {
            to: sender.user.email,
            template: 'matching-accept',
            payload: { name: sender.user.name, url: `${originUrl()}/teman-sekamar/pesan` },
          },
        })
      }

      return connection.id
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'Anda sudah terhubung dengan pengguna ini.',
      })
    }
    throw error
  }

  if (!connectionId) {
    return explainNoTransition(prisma, requestId, 'to', userId, now)
  }

  const connection = await prisma.partnerConnection.findUniqueOrThrow({
    where: { id: connectionId },
  })
  const views = await connectionViews(prisma, userId, [connection], now)
  const view = views[0]
  if (!view) {
    throw new Error('Expected partner connection view after creation')
  }

  return view
}

export async function listRequests(
  prisma: PrismaClient,
  userId: string,
  input: { box: 'sent' | 'received'; cursor?: string },
  now: Date,
): Promise<PartnerRequestList> {
  await expireRequests(prisma, now, [userId])
  const rows = await prisma.partnerRequest.findMany({
    where: input.box === 'sent' ? { fromUserId: userId } : { toUserId: userId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: LIST_PAGE,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })
  const [pending, sentToday] = await Promise.all([
    prisma.partnerRequest.count({ where: { fromUserId: userId, status: 'PENDING' } }),
    prisma.partnerRequest.count({
      where: {
        fromUserId: userId,
        createdAt: { gt: new Date(now.getTime() - MS_PER_DAY) },
      },
    }),
  ])

  return {
    items: await requestViews(prisma, userId, rows, now),
    nextCursor: rows.length === LIST_PAGE ? rows[rows.length - 1].id : null,
    pendingSlotsLeft: Math.max(0, MAX_PENDING_OUT - pending),
    sentTodayLeft: Math.max(0, MAX_SENT_PER_DAY - sentToday),
  }
}

type ConnectionRow = Prisma.PartnerConnectionGetPayload<object>

async function connectionViews(
  db: Db,
  userId: string,
  rows: ConnectionRow[],
  now: Date,
): Promise<PartnerConnectionView[]> {
  if (rows.length === 0) {
    return []
  }

  const otherIds = rows.map((connection) =>
    connection.userAId === userId ? connection.userBId : connection.userAId,
  )
  const profiles = await profilesByUser(db, [userId, ...otherIds])
  const mine = profiles.get(userId)

  return Promise.all(
    rows.map(async (connection) => {
      const otherUserId =
        connection.userAId === userId ? connection.userBId : connection.userAId
      const other = profiles.get(otherUserId)
      const [readState, lastMessage] = await Promise.all([
        db.connectionReadState.findUnique({
          where: { connectionId_userId: { connectionId: connection.id, userId } },
        }),
        db.partnerMessage.findFirst({
          where: { connectionId: connection.id },
          orderBy: { createdAt: 'desc' },
        }),
      ])
      const unread = await db.partnerMessage.count({
        where: {
          connectionId: connection.id,
          senderId: { not: userId },
          ...(readState ? { createdAt: { gt: readState.lastReadAt } } : {}),
        },
      })

      return {
        id: connection.id,
        partner: partnerRef(other, now),
        createdAt: connection.createdAt.toISOString(),
        endedAt: connection.endedAt ? connection.endedAt.toISOString() : null,
        endReason: connection.endReason,
        unread,
        lastMessage: lastMessage
          ? {
              body: lastMessage.body,
              mine: lastMessage.senderId === userId,
              createdAt: lastMessage.createdAt.toISOString(),
            }
          : null,
        match: scoreView(mine, other),
      }
    }),
  )
}

export async function listConnections(
  prisma: PrismaClient,
  userId: string,
  now: Date,
): Promise<PartnerConnectionView[]> {
  const rows = await prisma.partnerConnection.findMany({
    where: { OR: [{ userAId: userId }, { userBId: userId }] },
    orderBy: { createdAt: 'desc' },
    take: MAX_CONNECTIONS_LIST,
  })
  rows.sort((first, second) => {
    const endedDiff = Number(first.endedAt !== null) - Number(second.endedAt !== null)
    return endedDiff || second.createdAt.getTime() - first.createdAt.getTime()
  })

  return connectionViews(prisma, userId, rows, now)
}

export async function endConnection(
  prisma: PrismaClient,
  userId: string,
  connectionId: string,
  now: Date,
): Promise<{ ok: true }> {
  const result = await prisma.partnerConnection.updateMany({
    where: { id: connectionId, endedAt: null, OR: [{ userAId: userId }, { userBId: userId }] },
    data: { endedAt: now, endedById: userId, endReason: 'ENDED_BY_USER' },
  })
  if (result.count === 0) {
    const row = await prisma.partnerConnection.findFirst({
      where: { id: connectionId, OR: [{ userAId: userId }, { userBId: userId }] },
      select: { id: true },
    })
    if (!row) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Koneksi tidak ditemukan.' })
    }
    throw new TRPCError({ code: 'CONFLICT', message: 'Koneksi ini sudah berakhir.' })
  }

  return { ok: true }
}
