import { containsContactInfo } from '@kobo/shared/domain'
import type {
  MatchingUnread,
  PartnerMessagePage,
  PartnerMessageSendResult,
  PartnerMessageView,
} from '@kobo/shared/types'
import { TRPCError } from '@trpc/server'

import type { PartnerConnection } from '../generated/prisma/client.ts'
import { isBlockedEither } from './eligibility.ts'
import { touchActive, type Db } from './profiles.ts'

export const DELETED_PARTNER_NAME = 'Pengguna KoBo'
export const MESSAGE_PAGE_SIZE = 30

const MAX_MESSAGE_LENGTH = 1000

export async function loadMyConnection(
  db: Db,
  userId: string,
  connectionId: string,
): Promise<PartnerConnection | null> {
  return db.partnerConnection.findFirst({
    where: { id: connectionId, OR: [{ userAId: userId }, { userBId: userId }] },
  })
}

export const requireMyConnection = async (
  db: Db,
  userId: string,
  connectionId: string,
): Promise<PartnerConnection> => {
  const connection = await loadMyConnection(db, userId, connectionId)
  if (!connection) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Koneksi tidak ditemukan.' })
  }
  return connection
}

export const partnerUserId = (
  connection: Pick<PartnerConnection, 'userAId' | 'userBId'>,
  userId: string,
): string => (connection.userAId === userId ? connection.userBId : connection.userAId)

export async function partnerName(db: Db, userId: string): Promise<string> {
  const profile = await db.matchingProfile.findUnique({
    where: { userId },
    select: { displayName: true },
  })
  return profile?.displayName ?? DELETED_PARTNER_NAME
}

const encodeCursor = (message: { createdAt: Date; id: string }): string =>
  `${message.createdAt.toISOString()}|${message.id}`

function decodeCursor(rawCursor: string): { createdAt: Date; id: string } | null {
  const [iso, id] = rawCursor.split('|')
  const createdAt = iso ? new Date(iso) : null
  if (!createdAt || Number.isNaN(createdAt.getTime()) || !id) {
    return null
  }
  return { createdAt, id }
}

const toView = (
  message: { id: string; senderId: string; body: string; createdAt: Date },
  userId: string,
): PartnerMessageView => ({
  id: message.id,
  mine: message.senderId === userId,
  body: message.body,
  createdAt: message.createdAt.toISOString(),
})

async function canWrite(db: Db, connection: PartnerConnection): Promise<boolean> {
  return (
    connection.endedAt === null &&
    !(await isBlockedEither(db, connection.userAId, connection.userBId))
  )
}

export async function listMessages(
  db: Db,
  userId: string,
  input: { connectionId: string; cursor?: string; limit?: number },
): Promise<PartnerMessagePage> {
  const connection = await requireMyConnection(db, userId, input.connectionId)
  const size = Math.min(input.limit ?? MESSAGE_PAGE_SIZE, MESSAGE_PAGE_SIZE)
  let cursorWhere = {}
  if (input.cursor) {
    const cursor = decodeCursor(input.cursor)
    if (!cursor) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Penanda halaman tidak valid.' })
    }
    cursorWhere = {
      OR: [
        { createdAt: { lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { lt: cursor.id } },
      ],
    }
  }

  const rows = await db.partnerMessage.findMany({
    where: { connectionId: connection.id, ...cursorWhere },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: size + 1,
    select: { id: true, senderId: true, body: true, createdAt: true },
  })
  const page = rows.slice(0, size)
  const lastRow = page[page.length - 1]
  const nextCursor = rows.length > size && lastRow ? encodeCursor(lastRow) : null
  const chronological = page.reverse()
  const items = chronological.map((message) => toView(message, userId))

  return { items, nextCursor, canSend: await canWrite(db, connection) }
}

export async function sendMessage(
  db: Db,
  userId: string,
  input: { connectionId: string; body: string; confirmContact?: boolean },
  now = new Date(),
): Promise<PartnerMessageSendResult> {
  const connection = await requireMyConnection(db, userId, input.connectionId)
  if (connection.endedAt !== null) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Koneksi ini sudah berakhir, jadi pesan tidak bisa dikirim.',
    })
  }
  if (await isBlockedEither(db, connection.userAId, connection.userBId)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Pesan tidak bisa dikirim ke pengguna ini.' })
  }

  const body = input.body.trim()
  if (body.length === 0 || body.length > MAX_MESSAGE_LENGTH) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Pesan harus 1 sampai 1000 karakter.',
    })
  }

  const hasContactInfo = containsContactInfo(body)
  if (hasContactInfo && input.confirmContact !== true) {
    return { sent: false, needsConfirm: true }
  }

  const message = await db.partnerMessage.create({
    data: {
      connectionId: connection.id,
      senderId: userId,
      body,
      hadContact: hasContactInfo,
      createdAt: now,
    },
  })
  await touchActive(db, userId, now)

  return { sent: true, message: toView(message, userId) }
}

export async function markRead(
  db: Db,
  userId: string,
  connectionId: string,
  now = new Date(),
): Promise<{ ok: true }> {
  const connection = await requireMyConnection(db, userId, connectionId)
  await db.connectionReadState.upsert({
    where: { connectionId_userId: { connectionId: connection.id, userId } },
    create: { connectionId: connection.id, userId, lastReadAt: now },
    update: { lastReadAt: now },
  })
  return { ok: true }
}

export async function unreadByConnection(
  db: Db,
  userId: string,
  options: { includeEnded?: boolean } = {},
): Promise<Map<string, number>> {
  const connections = await db.partnerConnection.findMany({
    where: {
      OR: [{ userAId: userId }, { userBId: userId }],
      ...(options.includeEnded ? {} : { endedAt: null }),
    },
    select: {
      id: true,
      readStates: { where: { userId }, select: { lastReadAt: true } },
    },
  })
  const counts = new Map<string, number>()

  await Promise.all(
    connections.map(async (connection) => {
      const lastReadAt = connection.readStates[0]?.lastReadAt
      const unreadTotal = await db.partnerMessage.count({
        where: {
          connectionId: connection.id,
          senderId: { not: userId },
          ...(lastReadAt ? { createdAt: { gt: lastReadAt } } : {}),
        },
      })
      if (unreadTotal > 0) {
        counts.set(connection.id, unreadTotal)
      }
    }),
  )

  return counts
}

export async function unreadCount(
  db: Db,
  userId: string,
  now = new Date(),
): Promise<MatchingUnread & { perConnection: Record<string, number> }> {
  const perConnectionMap = await unreadByConnection(db, userId)
  const requests = await db.partnerRequest.count({
    where: { toUserId: userId, status: 'PENDING', expiresAt: { gt: now } },
  })
  const messages = [...perConnectionMap.values()].reduce((total, count) => total + count, 0)

  return { messages, requests, perConnection: Object.fromEntries(perConnectionMap) }
}
