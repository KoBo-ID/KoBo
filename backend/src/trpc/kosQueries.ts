import { Prisma } from '../generated/prisma/client.ts'
import type { PrismaClient } from '../db/client.ts'

export interface KosCard {
  id: string
  slug: string
  name: string
  gender: 'CAMPUR' | 'PUTRA' | 'PUTRI'
  district: string
  city: string
  lat: number
  lng: number
  nearestCampusId: string | null
  nearestCampusMeters: number | null
  studentDiscountAmount: number
  electricityType: 'INCLUDED' | 'TOKEN'
  images: string[]
  rating: number | null
  reviewCount: number
  priceMonthlyStart: number | null
  totalRooms: number
  availableRooms: number
  isDemoListing: boolean
}

const CARD_COLUMNS = Prisma.sql`
  k.id, k.slug, k.name, k.gender::text AS gender, k.district, k.city, k.lat, k.lng,
  k."nearestCampusId", k."nearestCampusMeters", k."studentDiscountAmount",
  k."electricityType"::text AS "electricityType",
  COALESCE(img.urls, ARRAY[]::text[]) AS images,
  rev.rating,
  COALESCE(rev.count, 0)::int AS "reviewCount",
  rm."priceMonthlyStart",
  COALESCE(rm.total, 0)::int AS "totalRooms",
  COALESCE(rm.available, 0)::int AS "availableRooms",
  ou."isDemo" AS "isDemoListing"`

const cardJoins = (mediaBase: string) => Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT array_agg(COALESCE(i.url, ${mediaBase}::text || i.key) ORDER BY i."order") AS urls
    FROM "KosImage" i WHERE i."kosId" = k.id
  ) img ON true
  LEFT JOIN LATERAL (
    SELECT ROUND(AVG(r.rating), 1)::float8 AS rating, COUNT(*) AS count
    FROM "Review" r
    JOIN "Tenancy" t ON t.id = r."tenancyId"
    JOIN "Room" ro ON ro.id = t."roomId"
    WHERE ro."kosId" = k.id
  ) rev ON true
  LEFT JOIN LATERAL (
    SELECT
      MIN(ro."priceMonthly") AS "priceMonthlyStart",
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE NOT EXISTS (
        SELECT 1 FROM "Tenancy" t
        WHERE t."roomId" = ro.id
          AND (t.status = 'ACTIVE' OR (t.status = 'PENDING' AND t."expiresAt" > now()))
      ) AND NOT EXISTS (
        SELECT 1 FROM "WaitlistEntry" w
        LEFT JOIN "RentalApplication" a ON a.id = w."applicationId"
        WHERE w."offeredRoomId" = ro.id
          AND w.status = 'OFFERED'
          AND (a.status = 'PENDING' OR (w."offerExpiresAt" >= now() AND (a.status IS NULL OR a.status NOT IN ('REJECTED', 'WITHDRAWN'))))
      )) AS available
    FROM "Room" ro WHERE ro."kosId" = k.id AND ro."archivedAt" IS NULL
  ) rm ON true`

interface CardQuery {
  extraSelect?: Prisma.Sql
  where?: Prisma.Sql
  orderBy?: Prisma.Sql
  limit: number
  mediaBase: string
  viewerOwnerId?: string | null
  excludeDemo?: boolean
}

export function queryCards<T = KosCard>(prisma: PrismaClient, options: CardQuery): Promise<T[]> {
  return prisma.$queryRaw<T[]>(Prisma.sql`
    SELECT ${CARD_COLUMNS}${options.extraSelect ? Prisma.sql`, ${options.extraSelect}` : Prisma.empty}
    FROM "Kos" k
    JOIN "OwnerProfile" op ON op.id = k."ownerId"
    JOIN "User" ou ON ou.id = op."userId" ${cardJoins(options.mediaBase)}
    WHERE k."archivedAt" IS NULL AND (op."verificationStatus" = 'DISETUJUI' OR k."ownerId" = ${options.viewerOwnerId ?? ''})
    ${options.excludeDemo ? Prisma.sql`AND NOT ou."isDemo"` : Prisma.empty}
    ${options.where ? Prisma.sql`AND (${options.where})` : Prisma.empty}
    ORDER BY ${options.orderBy ? Prisma.sql`${options.orderBy}, ` : Prisma.empty}k."createdAt", k.id
    LIMIT ${options.limit}`)
}

export function haversineSql(lat: number, lng: number): Prisma.Sql {
  return Prisma.sql`ROUND(2 * 6371000 * ASIN(SQRT(LEAST(1.0,
    POWER(SIN(RADIANS(k.lat - ${lat}::float8) / 2), 2) +
    COS(RADIANS(${lat}::float8)) * COS(RADIANS(k.lat)) * POWER(SIN(RADIANS(k.lng - ${lng}::float8) / 2), 2)
  ))))::int`
}
