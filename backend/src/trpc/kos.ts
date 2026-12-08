import { deriveRoomStatus, pointInMultiPolygon } from '@kobo/shared/domain'
import type { MultiPolygonCoords } from '@kobo/shared/domain'
import { itemsFromArrays } from '@kobo/shared/facilities'
import type { FacilityItem } from '@kobo/shared/facilities'
import { idInput, kosListInput, kosSearchInput } from '@kobo/shared/schemas'
import { PRICE_MAX, SEARCH_LIMIT, SEARCH_RADIUS_METERS } from '@kobo/shared/search'
import type { RoomStatus } from '@kobo/shared/types'
import { TRPCError } from '@trpc/server'

import type { PrismaClient } from '../db/client.ts'
import { demoIsolationOn } from '../demoIsolation.ts'
import { Prisma } from '../generated/prisma/client.ts'
import { loadNearby } from '../placeCatalog.ts'
import type { NearbyView } from '../placeCatalog.ts'
import { liveOffer, roomClaims } from '../waitlist.ts'
import { haversineSql, queryCards } from './kosQueries.ts'
import type { KosCard } from './kosQueries.ts'
import { publicProcedure, router, type Context } from './trpc.ts'

export type { KosCard } from './kosQueries.ts'

const MAX_UNMAPPED_REGION_DEPTH = 3
const RATING_PRECISION = 10
const DATE_ONLY_LENGTH = 10
const FLOOR_SORT_WIDTH = 3

async function unmappedKosInRegion(prisma: PrismaClient, regionCode: string): Promise<string[]> {
  if (regionCode.split('.').length > MAX_UNMAPPED_REGION_DEPTH) {
    return []
  }
  const region = await prisma.region.findUnique({
    where: { code: regionCode },
    select: { minLat: true, maxLat: true, minLng: true, maxLng: true, polygon: true },
  })
  if (
    !region ||
    region.minLat === null ||
    region.maxLat === null ||
    region.minLng === null ||
    region.maxLng === null
  ) {
    return []
  }
  const bbox = {
    minLat: region.minLat,
    maxLat: region.maxLat,
    minLng: region.minLng,
    maxLng: region.maxLng,
  }
  const rows = await prisma.$queryRaw<{ id: string; lat: number; lng: number }[]>(Prisma.sql`
    SELECT id, lat, lng FROM "Kos"
    WHERE "desaCode" IS NULL AND lat BETWEEN ${bbox.minLat} AND ${bbox.maxLat} AND lng BETWEEN ${bbox.minLng} AND ${bbox.maxLng}`)
  const polygonJson = region.polygon as { coordinates?: MultiPolygonCoords } | null
  const polygon = polygonJson?.coordinates ?? null
  const insideRows = rows.filter(
    (row) => !polygon || pointInMultiPolygon({ lat: row.lat, lng: row.lng }, polygon, bbox),
  )
  return insideRows.map((row) => row.id)
}

export interface KosSearchCard extends KosCard {
  distanceMeters: number | null
}

export interface RoomView {
  id: string
  roomNumber: string
  floor: number
  type: string
  size: string
  bedType: string
  priceMonthly: number
  maxOccupants: number
  pricePerPersonMonthly: number | null
  status: RoomStatus
  reservedForWaitlist: boolean
  offeredToMe: boolean
}

export interface ReviewView {
  id: string
  rating: number
  comment: string
  createdAt: string
  authorName: string
  authorCampus: string | null
  authorAvatar: string | null
  verified: boolean
  ownerReply: { text: string; at: string | null } | null
}

export interface OwnerPublic {
  id: string
  name: string
  avatar: string | null
  phone: string | null
  bio: string | null
  verified: boolean
  responseRate: string | null
  memberSince: string
  totalProperties: number
}

export interface KosDetail extends KosCard {
  demoBlocked: boolean
  address: string
  applicationFee: number
  privateAmenities: string[]
  sharedAmenities: string[]
  facilities: FacilityItem[]
  building: {
    floors: number | null
    yearBuilt: number | null
    areaM2: number | null
    roomCount: number
  }
  nearestCampus: { id: string; shortName: string } | null
  subRatings: {
    cleanliness: number | null
    wifi: number | null
    owner: number | null
    quietness: number | null
  }
  rooms: RoomView[]
  rules: {
    id: string
    tier: number
    categoryTitle: string
    rules: string[]
    penaltyAmount: number | null
    penaltyClause: string | null
  }[]
  pois: {
    id: string
    category: string
    name: string
    distanceMeters: number
    walkMinutes: number
    description: string
  }[]
  nearby: NearbyView | null
  owner: OwnerPublic
  reviews: ReviewView[]
}

const REVIEW_LIMIT = 50

const round1 = (value: number | null | undefined) =>
  value == null ? null : Math.round(value * RATING_PRECISION) / RATING_PRECISION
const dateOnly = (date: Date) => date.toISOString().slice(0, DATE_ONLY_LENGTH)

async function shouldExcludeDemoListings(ctx: Context): Promise<boolean> {
  if (!demoIsolationOn()) {
    return false
  }
  const session = await ctx.getSession()
  if (!session) {
    return true
  }
  const sessionUser = session.user as { id: string; isDemo?: boolean }
  if (sessionUser.isDemo === true) {
    return false
  }
  const row = await ctx.prisma.user.findUnique({
    where: { id: sessionUser.id },
    select: { isDemo: true },
  })
  return row?.isDemo !== true
}

function searchOrderBy(sort: string, distance: Prisma.Sql | null): Prisma.Sql {
  if (sort === 'price_asc') {
    return Prisma.sql`rm."priceMonthlyStart" ASC NULLS LAST`
  }
  if (sort === 'distance_asc') {
    return Prisma.sql`${distance ?? Prisma.sql`k."nearestCampusMeters"`} ASC NULLS LAST`
  }
  return Prisma.sql`rev.rating DESC NULLS LAST`
}

function pickRoomTenancy<T extends { status: string; expiresAt: Date | null }>(
  tenancies: T[],
): T | null {
  const active = tenancies.find((tenancy) => tenancy.status === 'ACTIVE')
  if (active) {
    return active
  }
  const newestFirst = [...tenancies].sort(
    (first, second) => (second.expiresAt?.getTime() ?? 0) - (first.expiresAt?.getTime() ?? 0),
  )
  return newestFirst[0] ?? null
}

function roomSortKey(room: { floor: number; roomNumber: string }): string {
  return `${String(room.floor).padStart(FLOOR_SORT_WIDTH, '0')}|${room.roomNumber}`
}

function compareRooms(
  first: { floor: number; roomNumber: string },
  second: { floor: number; roomNumber: string },
): number {
  const firstKey = roomSortKey(first)
  const secondKey = roomSortKey(second)
  if (firstKey < secondKey) {
    return -1
  }
  if (firstKey > secondKey) {
    return 1
  }
  return 0
}

export const kosRouter = router({
  list: publicProcedure.input(kosListInput).query(async ({ ctx, input }): Promise<KosCard[]> => {
    const excludeDemo = await shouldExcludeDemoListings(ctx)
    return queryCards(ctx.prisma, {
      mediaBase: ctx.storage.publicUrl(''),
      limit: input?.limit ?? SEARCH_LIMIT,
      excludeDemo,
    })
  }),

  search: publicProcedure
    .input(kosSearchInput)
    .query(async ({ ctx, input }): Promise<KosSearchCard[]> => {
      const excludeDemo = await shouldExcludeDemoListings(ctx)
      const { q, lat, lng, radius, regionCode, gender, maxPrice, discountOnly, surveyOnly, sort } =
        input
      const geo = lat !== undefined && lng !== undefined
      const distance = geo ? haversineSql(lat, lng) : null
      const conditions: Prisma.Sql[] = []
      if (distance) {
        conditions.push(Prisma.sql`${distance} <= ${radius ?? SEARCH_RADIUS_METERS}`)
      }
      if (regionCode) {
        const unmapped = await unmappedKosInRegion(ctx.prisma, regionCode)
        const regionLike = `${regionCode}.%`
        conditions.push(
          unmapped.length
            ? Prisma.sql`(k."desaCode" = ${regionCode} OR k."desaCode" LIKE ${regionLike} OR k.id = ANY(${unmapped}::text[]))`
            : Prisma.sql`(k."desaCode" = ${regionCode} OR k."desaCode" LIKE ${regionLike})`,
        )
      }
      if (gender !== 'all') {
        conditions.push(Prisma.sql`k.gender = ${gender.toUpperCase()}::"KosGender"`)
      }
      if (maxPrice < PRICE_MAX) {
        conditions.push(Prisma.sql`rm."priceMonthlyStart" <= ${maxPrice}`)
      }
      if (discountOnly) {
        conditions.push(Prisma.sql`k."studentDiscountAmount" > 0`)
      }
      if (surveyOnly) {
        conditions.push(Prisma.sql`COALESCE(rm.available, 0) > 0`)
      }
      if (q) {
        const matchesQuery = (column: Prisma.Sql) =>
          Prisma.sql`position(lower(${q}::text) in lower(${column})) > 0`
        const addressMatch = matchesQuery(Prisma.sql`k.address`)
        const districtMatch = matchesQuery(Prisma.sql`k.district`)
        const cityMatch = matchesQuery(Prisma.sql`k.city`)
        conditions.push(Prisma.sql`(${addressMatch} OR ${districtMatch} OR ${cityMatch})`)
      }
      const orderBy = searchOrderBy(sort, distance)
      return queryCards<KosSearchCard>(ctx.prisma, {
        mediaBase: ctx.storage.publicUrl(''),
        extraSelect: distance
          ? Prisma.sql`${distance} AS "distanceMeters"`
          : Prisma.sql`NULL::int AS "distanceMeters"`,
        where: conditions.length ? Prisma.join(conditions, ' AND ') : undefined,
        orderBy,
        limit: SEARCH_LIMIT,
        excludeDemo,
      })
    }),

  detail: publicProcedure.input(idInput).query(async ({ ctx, input }): Promise<KosDetail> => {
    const { prisma } = ctx
    const session = await ctx.getSession()
    const viewerOwner = session
      ? await prisma.ownerProfile.findUnique({
          where: { userId: session.user.id },
          select: { id: true },
        })
      : null
    const viewerOwnerId = viewerOwner?.id ?? null
    const [card] = await queryCards(prisma, {
      mediaBase: ctx.storage.publicUrl(''),
      where: Prisma.sql`k.id = ${input.id}`,
      limit: 1,
      viewerOwnerId,
    })
    if (!card) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Kos tidak ditemukan.' })
    }

    const now = new Date()
    const [kos, rooms, rules, pois, nearby, reviews, subRatingAverages, offers] =
      await Promise.all([
        prisma.kos.findUniqueOrThrow({
          where: { id: card.id },
          include: {
            nearestCampus: { select: { id: true, shortName: true } },
            owner: { include: { user: true } },
          },
        }),
        prisma.room.findMany({
          where: { kosId: card.id, archivedAt: null },
          include: {
            tenancies: {
              where: { status: { in: ['ACTIVE', 'PENDING'] } },
              include: {
                invoices: { where: { status: 'UNPAID' }, orderBy: { dueDate: 'asc' }, take: 1 },
              },
            },
          },
        }),
        prisma.houseRule.findMany({
          where: { kosId: card.id },
          orderBy: [{ tier: 'asc' }, { id: 'asc' }],
        }),
        prisma.poi.findMany({ where: { kosId: card.id }, orderBy: { id: 'asc' } }),
        loadNearby(prisma, card.id),
        prisma.review.findMany({
          where: { tenancy: { room: { kosId: card.id } } },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take: REVIEW_LIMIT,
          include: {
            tenancy: {
              select: {
                status: true,
                user: { select: { name: true, campus: true, image: true } },
              },
            },
          },
        }),
        prisma.review.aggregate({
          where: { tenancy: { room: { kosId: card.id } } },
          _avg: { cleanliness: true, wifi: true, ownerRating: true, quietness: true },
        }),
        prisma.waitlistEntry.findMany({
          where: { kosId: card.id, ...liveOffer(now) },
          select: { offeredRoomId: true, userId: true },
        }),
      ])

    const ownerKosCount = await prisma.kos.count({ where: { ownerId: kos.ownerId } })
    const claims = await roomClaims(prisma, card.id, now)

    const roomViews: RoomView[] = rooms.map((room) => {
      const tenancy = pickRoomTenancy(room.tenancies)
      const unpaid = tenancy?.invoices[0]
      const offer = offers.find((entry) => entry.offeredRoomId === room.id)
      return {
        id: room.id,
        roomNumber: room.roomNumber,
        floor: room.floor,
        type: room.type,
        size: room.size,
        bedType: room.bedType,
        priceMonthly: room.priceMonthly,
        maxOccupants: room.maxOccupants,
        pricePerPersonMonthly: room.pricePerPersonMonthly,
        status: deriveRoomStatus({
          occupancy: room.occupancy,
          tenancy: tenancy
            ? { status: tenancy.status, expiresAt: tenancy.expiresAt?.toISOString() ?? null }
            : null,
          oldestUnpaidInvoice: unpaid ? { dueDate: dateOnly(unpaid.dueDate) } : null,
          now,
        }),
        reservedForWaitlist: !!claims.get(room.id) && claims.get(room.id) !== session?.user.id,
        offeredToMe: !!offer && offer.userId === session?.user.id,
      }
    })
    const sortedRoomViews = roomViews.sort(compareRooms)

    const viewerIsDemo = !(await shouldExcludeDemoListings(ctx))
    return {
      ...card,
      demoBlocked: demoIsolationOn() && card.isDemoListing !== viewerIsDemo,
      address: kos.address,
      applicationFee: kos.applicationFee,
      privateAmenities: kos.privateAmenities,
      sharedAmenities: kos.sharedAmenities,
      facilities:
        (kos.facilities as FacilityItem[] | null) ??
        itemsFromArrays(kos.privateAmenities, kos.sharedAmenities),
      building: {
        floors: kos.floors,
        yearBuilt: kos.yearBuilt,
        areaM2: kos.buildingAreaM2,
        roomCount: rooms.length,
      },
      nearestCampus: kos.nearestCampus,
      subRatings: {
        cleanliness: round1(subRatingAverages._avg.cleanliness),
        wifi: round1(subRatingAverages._avg.wifi),
        owner: round1(subRatingAverages._avg.ownerRating),
        quietness: round1(subRatingAverages._avg.quietness),
      },
      rooms: sortedRoomViews,
      rules: rules.map((rule) => ({
        id: rule.id,
        tier: rule.tier,
        categoryTitle: rule.categoryTitle,
        rules: rule.rules,
        penaltyAmount: rule.penaltyAmount,
        penaltyClause: rule.penaltyClause,
      })),
      pois: pois.map((poi) => ({
        id: poi.id,
        category: poi.category,
        name: poi.name,
        distanceMeters: poi.distanceMeters,
        walkMinutes: poi.walkMinutes,
        description: poi.description,
      })),
      nearby,
      owner: {
        id: kos.owner.id,
        name: kos.owner.user.name,
        avatar: kos.owner.user.image,
        phone: kos.owner.user.phone,
        bio: kos.owner.bio,
        verified: kos.owner.verificationStatus === 'DISETUJUI',
        responseRate: kos.owner.responseRate,
        memberSince: kos.owner.memberSince.toISOString(),
        totalProperties: ownerKosCount,
      },
      reviews: reviews.map((review) => ({
        id: review.id,
        rating: review.rating,
        comment: review.comment,
        createdAt: review.createdAt.toISOString(),
        authorName: review.tenancy.user.name,
        authorCampus: review.tenancy.user.campus,
        authorAvatar: review.tenancy.user.image,
        verified: review.verifiedStudent,
        ownerReply: review.ownerReply
          ? { text: review.ownerReply, at: review.ownerReplyAt?.toISOString() ?? null }
          : null,
      })),
    }
  }),
})
