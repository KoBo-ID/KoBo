import { haversineMeters } from '@kobo/shared/domain'
import type {
  KosCandidate,
  SharedShortlistEntry,
  ShortlistShareableRoom,
} from '@kobo/shared/types'
import { TRPCError } from '@trpc/server'

import { demoIsolationOn } from '../demoIsolation.ts'
import type { Kos, PartnerConnection, Prisma, Room } from '../generated/prisma/client.ts'
import { isBlockedEither } from './eligibility.ts'
import { partnerName, partnerUserId, requireMyConnection } from './messages.ts'
import type { Db } from './profiles.ts'

export const MAX_SHORTLIST = 30
export const MAX_KOS_CANDIDATES = 30
export const KOS_STATUS_LABEL = {
  SHAREABLE: 'Bisa berdua',
  ASK_OWNER: 'Kapasitas belum diketahui · Tanyakan pemilik',
} as const

const METERS_PER_KM = 1000
const METERS_PER_DEGREE_LAT = 111_000
const MIN_COS_LAT = 0.1
const MIN_SHAREABLE_OCCUPANTS = 2

export type ShortlistEntry = SharedShortlistEntry & { addedBy: string }

export const publicKosWhere: Prisma.KosWhereInput = {
  archivedAt: null,
  owner: { verificationStatus: 'DISETUJUI' },
}

async function requireLive(
  db: Db,
  userId: string,
  connectionId: string,
): Promise<PartnerConnection> {
  const connection = await requireMyConnection(db, userId, connectionId)
  if (connection.endedAt !== null) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Koneksi ini sudah berakhir, daftar kos tidak bisa diubah lagi.',
    })
  }
  if (await isBlockedEither(db, connection.userAId, connection.userBId)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Daftar kos tidak bisa diubah.' })
  }

  return connection
}

const lowestPrice = (rooms: Pick<Room, 'priceMonthly'>[]): number =>
  rooms.length > 0 ? Math.min(...rooms.map((room) => room.priceMonthly)) : 0

type FitRoom = Pick<Room, 'priceMonthly' | 'pricePerPersonMonthly' | 'maxOccupants'>

interface Fit {
  total: number
  price: number
  unit: KosCandidate['priceUnit']
}

function shareableCost(room: FitRoom): Fit | null {
  if (room.maxOccupants < MIN_SHAREABLE_OCCUPANTS) {
    return null
  }
  const perPerson = room.pricePerPersonMonthly
  return perPerson
    ? { total: perPerson * 2, price: perPerson, unit: 'PER_ORANG' }
    : { total: room.priceMonthly, price: room.priceMonthly, unit: 'PER_KAMAR' }
}

type ShareableRoomRow = Pick<
  Room,
  'id' | 'type' | 'priceMonthly' | 'pricePerPersonMonthly' | 'maxOccupants' | 'occupancy'
> & { tenancies: { id: string }[] }

function cheapestShareable(rooms: ShareableRoomRow[]): ShortlistShareableRoom | null {
  let best: { room: ShareableRoomRow; total: number } | null = null

  for (const room of rooms) {
    if (room.occupancy !== 'VACANT' || room.tenancies.length > 0) {
      continue
    }
    const cost = shareableCost(room)
    if (!cost) {
      continue
    }
    const isCheaper =
      !best ||
      cost.total < best.total ||
      (cost.total === best.total && room.id < best.room.id)
    if (isCheaper) {
      best = { room, total: cost.total }
    }
  }

  if (!best) {
    return null
  }

  return {
    roomId: best.room.id,
    type: best.room.type,
    pricePerPerson: best.room.pricePerPersonMonthly,
    priceMonthly: best.room.priceMonthly,
    maxOccupants: best.room.maxOccupants,
  }
}

export async function listShortlist(
  db: Db,
  userId: string,
  connectionId: string,
): Promise<ShortlistEntry[]> {
  const connection = await requireMyConnection(db, userId, connectionId)
  const now = new Date()
  const items = await db.sharedShortlistItem.findMany({
    where: { connectionId: connection.id, kos: publicKosWhere },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: {
      kos: {
        include: {
          rooms: {
            where: { archivedAt: null },
            select: {
              id: true,
              type: true,
              priceMonthly: true,
              pricePerPersonMonthly: true,
              maxOccupants: true,
              occupancy: true,
              tenancies: {
                where: {
                  OR: [{ status: 'ACTIVE' }, { status: 'PENDING', expiresAt: { gt: now } }],
                },
                select: { id: true },
                take: 1,
              },
            },
          },
        },
      },
    },
  })
  const name = await partnerName(db, partnerUserId(connection, userId))

  return items.map((item) => ({
    kosId: item.kosId,
    slug: item.kos.slug,
    name: item.kos.name,
    city: item.kos.city,
    district: item.kos.district,
    priceFrom: lowestPrice(item.kos.rooms),
    shareable: cheapestShareable(item.kos.rooms),
    addedByMe: item.addedById === userId,
    addedBy: item.addedById === userId ? 'Kamu' : name,
    createdAt: item.createdAt.toISOString(),
  }))
}

export async function addToShortlist(
  db: Db,
  userId: string,
  input: { connectionId: string; kosId: string },
): Promise<{ ok: true }> {
  const connection = await requireLive(db, userId, input.connectionId)
  const kos = await db.kos.findFirst({
    where: { id: input.kosId, ...publicKosWhere },
    select: { id: true },
  })
  if (!kos) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Kos tidak ditemukan.' })
  }

  const currentCount = await db.sharedShortlistItem.count({
    where: { connectionId: connection.id },
  })
  if (currentCount >= MAX_SHORTLIST) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Daftar kos bersama maksimal ${MAX_SHORTLIST}. Hapus satu dulu.`,
    })
  }

  try {
    await db.sharedShortlistItem.create({
      data: { connectionId: connection.id, kosId: kos.id, addedById: userId },
    })
  } catch (error) {
    if ((error as { code?: string }).code === 'P2002') {
      throw new TRPCError({ code: 'CONFLICT', message: 'Kos ini sudah ada di daftar bersama.' })
    }
    throw error
  }

  return { ok: true }
}

export async function removeFromShortlist(
  db: Db,
  userId: string,
  input: { connectionId: string; kosId: string },
): Promise<{ ok: true }> {
  const connection = await requireLive(db, userId, input.connectionId)
  const result = await db.sharedShortlistItem.deleteMany({
    where: { connectionId: connection.id, kosId: input.kosId },
  })
  if (result.count === 0) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Kos ini tidak ada di daftar bersama.' })
  }
  return { ok: true }
}

export async function applicationNoteFor(
  db: Db,
  userId: string,
  connectionId: string,
): Promise<{ note: string }> {
  const connection = await requireMyConnection(db, userId, connectionId)
  const name = await partnerName(db, partnerUserId(connection, userId))
  return { note: `Calon teman sekamar: ${name}` }
}

function shareableFit(room: FitRoom, combinedBudget: number): Fit | null {
  const fit = shareableCost(room)
  return fit && fit.total <= combinedBudget ? fit : null
}

const unknownFit = (room: FitRoom, combinedBudget: number): Fit | null =>
  room.maxOccupants < MIN_SHAREABLE_OCCUPANTS && room.priceMonthly <= combinedBudget
    ? { total: room.priceMonthly, price: room.priceMonthly, unit: 'PER_KAMAR' }
    : null

const cheapest = (fits: Fit[]): Fit =>
  fits.reduce((best, candidate) => (candidate.total < best.total ? candidate : best))

function compareRankedCandidates(
  first: { candidate: KosCandidate; distance: number },
  second: { candidate: KosCandidate; distance: number },
): number {
  if (first.candidate.status === second.candidate.status) {
    return first.distance - second.distance
  }
  return first.candidate.status === 'SHAREABLE' ? -1 : 1
}

export async function kosCandidates(
  db: Db,
  userId: string,
  connectionId: string,
): Promise<KosCandidate[]> {
  const connection = await requireMyConnection(db, userId, connectionId)
  const [profileA, profileB, viewer] = await Promise.all([
    db.matchingProfile.findUnique({ where: { userId: connection.userAId } }),
    db.matchingProfile.findUnique({ where: { userId: connection.userBId } }),
    db.user.findUnique({ where: { id: userId }, select: { isDemo: true } }),
  ])
  if (!profileA || !profileB) {
    return []
  }

  const midpoint = {
    lat: (profileA.anchorLat + profileB.anchorLat) / 2,
    lng: (profileA.anchorLng + profileB.anchorLng) / 2,
  }
  const radiusMeters = Math.max(1, Math.min(profileA.radiusKm, profileB.radiusKm)) * METERS_PER_KM
  const combinedBudget = profileA.budgetMax + profileB.budgetMax
  const kosGenders: Kos['gender'][] =
    profileA.gender === 'LAKI_LAKI' ? ['PUTRA', 'CAMPUR'] : ['PUTRI', 'CAMPUR']
  const latDelta = radiusMeters / METERS_PER_DEGREE_LAT
  const cosLat = Math.max(MIN_COS_LAT, Math.cos((midpoint.lat * Math.PI) / 180))
  const lngDelta = radiusMeters / (METERS_PER_DEGREE_LAT * cosLat)
  const ownerWhere: Prisma.KosWhereInput =
    demoIsolationOn() && !viewer?.isDemo
      ? { owner: { verificationStatus: 'DISETUJUI', user: { isDemo: false } } }
      : publicKosWhere

  const [kosList, savedItems] = await Promise.all([
    db.kos.findMany({
      where: {
        ...publicKosWhere,
        ...ownerWhere,
        gender: { in: kosGenders },
        lat: { gte: midpoint.lat - latDelta, lte: midpoint.lat + latDelta },
        lng: { gte: midpoint.lng - lngDelta, lte: midpoint.lng + lngDelta },
        rooms: {
          some: {
            archivedAt: null,
            occupancy: 'VACANT',
            OR: [
              { priceMonthly: { lte: combinedBudget } },
              { pricePerPersonMonthly: { lte: Math.floor(combinedBudget / 2) } },
            ],
          },
        },
      },
      include: { rooms: { where: { archivedAt: null, occupancy: 'VACANT' } } },
    }),
    db.sharedShortlistItem.findMany({
      where: { connectionId: connection.id },
      select: { kosId: true },
    }),
  ])
  const savedIds = new Set(savedItems.map((item) => item.kosId))

  const ranked: { candidate: KosCandidate; distance: number }[] = []
  for (const kos of kosList) {
    const distance = haversineMeters(midpoint, { lat: kos.lat, lng: kos.lng })
    if (distance > radiusMeters) {
      continue
    }

    const shareableCandidates = kos.rooms.map((room) => shareableFit(room, combinedBudget))
    const shareableFits = shareableCandidates.filter((fit): fit is Fit => fit !== null)
    const unknownCandidates = kos.rooms.map((room) => unknownFit(room, combinedBudget))
    const unknownFits = unknownCandidates.filter((fit): fit is Fit => fit !== null)

    let status: KosCandidate['status'] | null = null
    if (shareableFits.length > 0) {
      status = 'SHAREABLE'
    } else if (unknownFits.length > 0) {
      status = 'ASK_OWNER'
    }
    if (!status) {
      continue
    }

    const fits = status === 'SHAREABLE' ? shareableFits : unknownFits
    const best = cheapest(fits)
    ranked.push({
      distance,
      candidate: {
        kosId: kos.id,
        slug: kos.slug,
        name: kos.name,
        city: kos.city,
        district: kos.district,
        status,
        price: best.price,
        priceUnit: best.unit,
        roomsFitting: fits.length,
        inShortlist: savedIds.has(kos.id),
      },
    })
  }

  ranked.sort(compareRankedCandidates)
  const topRanked = ranked.slice(0, MAX_KOS_CANDIDATES)
  return topRanked.map((entry) => entry.candidate)
}
