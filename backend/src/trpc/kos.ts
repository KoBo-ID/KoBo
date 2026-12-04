import { itemsFromArrays } from '@kobo/shared/facilities'
import type { FacilityItem } from '@kobo/shared/facilities'
import { deriveRoomStatus, pointInMultiPolygon } from '@kobo/shared/domain'
import type { MultiPolygonCoords } from '@kobo/shared/domain'
import { idInput, kosListInput, kosSearchInput } from '@kobo/shared/schemas'
import { PRICE_MAX, SEARCH_LIMIT, SEARCH_RADIUS_METERS } from '@kobo/shared/search'
import type { RoomStatus } from '@kobo/shared/types'
import { TRPCError } from '@trpc/server'
import type { PrismaClient } from '../db/client.ts'
import { demoIsolationOn } from '../demoIsolation.ts'
import { Prisma } from '../generated/prisma/client.ts'
import { liveOffer, roomClaims } from '../waitlist.ts'
import { loadNearby } from '../placeCatalog.ts'
import type { NearbyView } from '../placeCatalog.ts'
import { haversineSql, queryCards } from './kosQueries.ts'
import type { KosCard } from './kosQueries.ts'
import { publicProcedure, router, type Context } from './trpc.ts'

export type { KosCard } from './kosQueries.ts'

async function unmappedKosInRegion(prisma: PrismaClient, regionCode: string): Promise<string[]> {
  if (regionCode.split('.').length > 3) return []
  const r = await prisma.region.findUnique({ where: { code: regionCode }, select: { minLat: true, maxLat: true, minLng: true, maxLng: true, polygon: true } })
  if (!r || r.minLat === null || r.maxLat === null || r.minLng === null || r.maxLng === null) return []
  const bbox = { minLat: r.minLat, maxLat: r.maxLat, minLng: r.minLng, maxLng: r.maxLng }
  const rows = await prisma.$queryRaw<{ id: string; lat: number; lng: number }[]>(Prisma.sql`
    SELECT id, lat, lng FROM "Kos"
    WHERE "desaCode" IS NULL AND lat BETWEEN ${bbox.minLat} AND ${bbox.maxLat} AND lng BETWEEN ${bbox.minLng} AND ${bbox.maxLng}`)
  const polygon = (r.polygon as { coordinates?: MultiPolygonCoords } | null)?.coordinates ?? null
  return rows.filter((k) => !polygon || pointInMultiPolygon({ lat: k.lat, lng: k.lng }, polygon, bbox)).map((k) => k.id)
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
  building: { floors: number | null; yearBuilt: number | null; areaM2: number | null; roomCount: number }
  nearestCampus: { id: string; shortName: string } | null
  subRatings: { cleanliness: number | null; wifi: number | null; owner: number | null; quietness: number | null }
  rooms: RoomView[]
  rules: { id: string; tier: number; categoryTitle: string; rules: string[]; penaltyAmount: number | null; penaltyClause: string | null }[]
  pois: { id: string; category: string; name: string; distanceMeters: number; walkMinutes: number; description: string }[]
  nearby: NearbyView | null
  owner: OwnerPublic
  reviews: ReviewView[]
}

const REVIEW_LIMIT = 50

const round1 = (n: number | null | undefined) => (n == null ? null : Math.round(n * 10) / 10)
const dateOnly = (d: Date) => d.toISOString().slice(0, 10)

async function shouldExcludeDemoListings(ctx: Context): Promise<boolean> {
  if (!demoIsolationOn()) return false
  const session = await ctx.getSession()
  if (!session) return true
  const u = session.user as { id: string; isDemo?: boolean }
  if (u.isDemo === true) return false
  const row = await ctx.prisma.user.findUnique({ where: { id: u.id }, select: { isDemo: true } })
  return row?.isDemo !== true
}

export const kosRouter = router({
  list: publicProcedure.input(kosListInput).query(async ({ ctx, input }): Promise<KosCard[]> => {
    const excludeDemo = await shouldExcludeDemoListings(ctx)
    return queryCards(ctx.prisma, { mediaBase: ctx.storage.publicUrl(''), limit: input?.limit ?? SEARCH_LIMIT, excludeDemo })
  }),

  search: publicProcedure.input(kosSearchInput).query(async ({ ctx, input }): Promise<KosSearchCard[]> => {
    const excludeDemo = await shouldExcludeDemoListings(ctx)
    const { q, lat, lng, radius, regionCode, gender, maxPrice, discountOnly, surveyOnly, sort } = input
    const geo = lat !== undefined && lng !== undefined
    const dist = geo ? haversineSql(lat, lng) : null
    const conds: Prisma.Sql[] = []
    if (dist) conds.push(Prisma.sql`${dist} <= ${radius ?? SEARCH_RADIUS_METERS}`)
    if (regionCode) {
      const unmapped = await unmappedKosInRegion(ctx.prisma, regionCode)
      conds.push(
        unmapped.length
          ? Prisma.sql`(k."desaCode" = ${regionCode} OR k."desaCode" LIKE ${`${regionCode}.%`} OR k.id = ANY(${unmapped}::text[]))`
          : Prisma.sql`(k."desaCode" = ${regionCode} OR k."desaCode" LIKE ${`${regionCode}.%`})`,
      )
    }
    if (gender !== 'all') conds.push(Prisma.sql`k.gender = ${gender.toUpperCase()}::"KosGender"`)
    if (maxPrice < PRICE_MAX) conds.push(Prisma.sql`rm."priceMonthlyStart" <= ${maxPrice}`)
    if (discountOnly) conds.push(Prisma.sql`k."studentDiscountAmount" > 0`)
    if (surveyOnly) conds.push(Prisma.sql`COALESCE(rm.available, 0) > 0`)
    if (q) {
      const has = (col: Prisma.Sql) => Prisma.sql`position(lower(${q}::text) in lower(${col})) > 0`
      conds.push(Prisma.sql`(${has(Prisma.sql`k.address`)} OR ${has(Prisma.sql`k.district`)} OR ${has(Prisma.sql`k.city`)})`)
    }
    const orderBy =
      sort === 'price_asc'
        ? Prisma.sql`rm."priceMonthlyStart" ASC NULLS LAST`
        : sort === 'distance_asc'
          ? Prisma.sql`${dist ?? Prisma.sql`k."nearestCampusMeters"`} ASC NULLS LAST`
          : Prisma.sql`rev.rating DESC NULLS LAST`
    return queryCards<KosSearchCard>(ctx.prisma, {
      mediaBase: ctx.storage.publicUrl(''),
      extraSelect: dist ? Prisma.sql`${dist} AS "distanceMeters"` : Prisma.sql`NULL::int AS "distanceMeters"`,
      where: conds.length ? Prisma.join(conds, ' AND ') : undefined,
      orderBy,
      limit: SEARCH_LIMIT,
      excludeDemo,
    })
  }),

  detail: publicProcedure.input(idInput).query(async ({ ctx, input }): Promise<KosDetail> => {
    const { prisma } = ctx
    const session = await ctx.getSession()
    const viewerOwnerId = session ? ((await prisma.ownerProfile.findUnique({ where: { userId: session.user.id }, select: { id: true } }))?.id ?? null) : null
    const [card] = await queryCards(prisma, { mediaBase: ctx.storage.publicUrl(''), where: Prisma.sql`k.id = ${input.id}`, limit: 1, viewerOwnerId })
    if (!card) throw new TRPCError({ code: 'NOT_FOUND', message: 'Kos tidak ditemukan.' })

    const now = new Date()
    const [kos, rooms, rules, pois, nearby, reviews, subs, offers] = await Promise.all([
      prisma.kos.findUniqueOrThrow({
        where: { id: card.id },
        include: { nearestCampus: { select: { id: true, shortName: true } }, owner: { include: { user: true } } },
      }),
      prisma.room.findMany({
        where: { kosId: card.id, archivedAt: null },
        include: {
          tenancies: {
            where: { status: { in: ['ACTIVE', 'PENDING'] } },
            include: { invoices: { where: { status: 'UNPAID' }, orderBy: { dueDate: 'asc' }, take: 1 } },
          },
        },
      }),
      prisma.houseRule.findMany({ where: { kosId: card.id }, orderBy: [{ tier: 'asc' }, { id: 'asc' }] }),
      prisma.poi.findMany({ where: { kosId: card.id }, orderBy: { id: 'asc' } }),
      loadNearby(prisma, card.id),
      prisma.review.findMany({
        where: { tenancy: { room: { kosId: card.id } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: REVIEW_LIMIT,
        include: { tenancy: { select: { status: true, user: { select: { name: true, campus: true, image: true } } } } },
      }),
      prisma.review.aggregate({
        where: { tenancy: { room: { kosId: card.id } } },
        _avg: { cleanliness: true, wifi: true, ownerRating: true, quietness: true },
      }),
      prisma.waitlistEntry.findMany({ where: { kosId: card.id, ...liveOffer(now) }, select: { offeredRoomId: true, userId: true } }),
    ])

    const ownerKosCount = await prisma.kos.count({ where: { ownerId: kos.ownerId } })
    const claims = await roomClaims(prisma, card.id, now)

    const roomViews: RoomView[] = rooms
      .map((r) => {
        const tenancy =
          r.tenancies.find((t) => t.status === 'ACTIVE') ??
          [...r.tenancies].sort((a, b) => (b.expiresAt?.getTime() ?? 0) - (a.expiresAt?.getTime() ?? 0))[0] ??
          null
        const unpaid = tenancy?.invoices[0]
        const offer = offers.find((o) => o.offeredRoomId === r.id)
        return {
          id: r.id,
          roomNumber: r.roomNumber,
          floor: r.floor,
          type: r.type,
          size: r.size,
          bedType: r.bedType,
          priceMonthly: r.priceMonthly,
          maxOccupants: r.maxOccupants,
          pricePerPersonMonthly: r.pricePerPersonMonthly,
          status: deriveRoomStatus({
            occupancy: r.occupancy,
            tenancy: tenancy ? { status: tenancy.status, expiresAt: tenancy.expiresAt?.toISOString() ?? null } : null,
            oldestUnpaidInvoice: unpaid ? { dueDate: dateOnly(unpaid.dueDate) } : null,
            now,
          }),
          reservedForWaitlist: !!claims.get(r.id) && claims.get(r.id) !== session?.user.id,
          offeredToMe: !!offer && offer.userId === session?.user.id,
        }
      })
      .sort((a, b) => {
        const ka = `${String(a.floor).padStart(3, '0')}|${a.roomNumber}`
        const kb = `${String(b.floor).padStart(3, '0')}|${b.roomNumber}`
        return ka < kb ? -1 : ka > kb ? 1 : 0
      })

    const viewerIsDemo = !(await shouldExcludeDemoListings(ctx))
    return {
      ...card,
      demoBlocked: demoIsolationOn() && card.isDemoListing !== viewerIsDemo,
      address: kos.address,
      applicationFee: kos.applicationFee,
      privateAmenities: kos.privateAmenities,
      sharedAmenities: kos.sharedAmenities,
      facilities: (kos.facilities as FacilityItem[] | null) ?? itemsFromArrays(kos.privateAmenities, kos.sharedAmenities),
      building: { floors: kos.floors, yearBuilt: kos.yearBuilt, areaM2: kos.buildingAreaM2, roomCount: rooms.length },
      nearestCampus: kos.nearestCampus,
      subRatings: {
        cleanliness: round1(subs._avg.cleanliness),
        wifi: round1(subs._avg.wifi),
        owner: round1(subs._avg.ownerRating),
        quietness: round1(subs._avg.quietness),
      },
      rooms: roomViews,
      rules: rules.map((r) => ({
        id: r.id,
        tier: r.tier,
        categoryTitle: r.categoryTitle,
        rules: r.rules,
        penaltyAmount: r.penaltyAmount,
        penaltyClause: r.penaltyClause,
      })),
      pois: pois.map((p) => ({
        id: p.id,
        category: p.category,
        name: p.name,
        distanceMeters: p.distanceMeters,
        walkMinutes: p.walkMinutes,
        description: p.description,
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
      reviews: reviews.map((r) => ({
        id: r.id,
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt.toISOString(),
        authorName: r.tenancy.user.name,
        authorCampus: r.tenancy.user.campus,
        authorAvatar: r.tenancy.user.image,
        verified: r.verifiedStudent,
        ownerReply: r.ownerReply ? { text: r.ownerReply, at: r.ownerReplyAt?.toISOString() ?? null } : null,
      })),
    }
  }),
})
