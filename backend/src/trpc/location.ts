import { isAffiliatedCampus, isStudentVerified } from '@kobo/shared/domain'
import {
  campusBoxInput,
  campusSearchInput,
  regionChildrenInput,
  regionLookupInput,
  regionSearchInput,
} from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'

import { loadAffiliatedSet } from '../affiliation.ts'
import { parseList } from '../env.ts'
import { Prisma } from '../generated/prisma/client.ts'
import { normalizeRegionName } from '../regionLookup.ts'
import { authedProcedure, publicProcedure, router } from './trpc.ts'

export interface RegionView {
  code: string
  level: number
  name: string
  kind: string
  parentCode: string | null
  lat: number
  lng: number
}

type RegionPolygon = { type: 'MultiPolygon'; coordinates: number[][][][] }

const regionSelect = {
  code: true,
  level: true,
  name: true,
  kind: true,
  parentCode: true,
  lat: true,
  lng: true,
} as const

const likeEscape = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`)

export const regionRouter = router({
  children: publicProcedure
    .input(regionChildrenInput)
    .query(async ({ ctx, input }): Promise<RegionView[]> => {
      return ctx.prisma.region.findMany({
        where: input.parentCode ? { parentCode: input.parentCode } : { level: 1 },
        select: regionSelect,
        orderBy: [{ name: 'asc' }, { code: 'asc' }],
        take: 600,
      })
    }),

  get: publicProcedure
    .input(regionLookupInput)
    .query(
      async ({
        ctx,
        input,
      }): Promise<{ region: RegionView; ancestors: RegionView[] } | null> => {
        const parts = input.code.split('.')
        const chain = parts.map((_, index) => parts.slice(0, index + 1).join('.'))
        const rows = await ctx.prisma.region.findMany({
          where: { code: { in: chain } },
          select: regionSelect,
        })
        const region = rows.find((row) => row.code === input.code)

        if (!region) {
          return null
        }

        const ancestorCodes = chain.slice(0, -1)
        const ancestorMatches = ancestorCodes.map((code) => rows.find((row) => row.code === code))
        const ancestors = ancestorMatches.filter((row): row is RegionView => !!row)

        return { region, ancestors }
      },
    ),

  outline: publicProcedure.input(regionLookupInput).query(async ({ ctx, input }) => {
    const region = await ctx.prisma.region.findUnique({
      where: { code: input.code },
      select: {
        code: true,
        name: true,
        kind: true,
        lat: true,
        lng: true,
        minLat: true,
        maxLat: true,
        minLng: true,
        maxLng: true,
        polygon: true,
      },
    })
    if (!region) {
      return null
    }
    const { minLat, maxLat, minLng, maxLng } = region
    if (minLat === null || maxLat === null || minLng === null || maxLng === null) {
      return null
    }

    return {
      code: region.code,
      name: region.name,
      kind: region.kind,
      center: { lat: region.lat, lng: region.lng },
      bbox: { minLat, maxLat, minLng, maxLng },
      polygon: (region.polygon as RegionPolygon | null) ?? null,
    }
  }),

  search: publicProcedure
    .input(regionSearchInput)
    .query(async ({ ctx, input }): Promise<(RegionView & { path: string })[]> => {
      const normalizedQuery = normalizeRegionName(input.q)
      if (normalizedQuery.length < 2) {
        return []
      }

      const pattern = `%${likeEscape(normalizedQuery)}%`
      const stripped = Prisma.sql`regexp_replace(lower(name), '^(kota administrasi|kabupaten administrasi|kota adm\.?|kabupaten|kab\.?|kota|kecamatan|kec\.?|kelurahan|kel\.?|desa) ', '')`
      const rows = await ctx.prisma.$queryRaw<(RegionView & { rank: number })[]>(Prisma.sql`
      SELECT code, level, name, kind, "parentCode", lat, lng,
             CASE WHEN lower(name) = ${input.q.toLowerCase()} THEN 0 WHEN ${stripped} = ${normalizedQuery} THEN 1 WHEN ${stripped} LIKE ${`${likeEscape(normalizedQuery)}%`} THEN 2 ELSE 3 END AS rank
      FROM "Region"
      WHERE lower(name) LIKE ${pattern} ${input.level ? Prisma.sql`AND level = ${input.level}` : Prisma.empty}
      ORDER BY rank, level, name LIMIT ${input.limit}`)
      const rawParentCodes = rows.map((row) => row.parentCode)
      const parentCodes = [...new Set(rawParentCodes.filter((code): code is string => !!code))]
      const parents = await ctx.prisma.region.findMany({
        where: { code: { in: parentCodes } },
        select: { code: true, name: true, parentCode: true },
      })
      const rawGrandCodes = parents.map((parent) => parent.parentCode)
      const grandCodes = [...new Set(rawGrandCodes.filter((code): code is string => !!code))]
      const grand = await ctx.prisma.region.findMany({
        where: { code: { in: grandCodes } },
        select: { code: true, name: true },
      })

      return rows.map((row) => {
        const parent = parents.find((item) => item.code === row.parentCode)
        const grandparent = grand.find((item) => item.code === parent?.parentCode)
        const pathParts = [row.name, parent?.name, grandparent?.name].filter(Boolean)
        return {
          code: row.code,
          level: row.level,
          name: row.name,
          kind: row.kind,
          parentCode: row.parentCode,
          lat: row.lat,
          lng: row.lng,
          path: pathParts.join(', '),
        }
      })
    }),
})

export interface CampusView {
  id: string
  name: string
  shortName: string
  city: string
  lat: number
  lng: number
  kind: string | null
}

export const campusRouter = router({
  search: publicProcedure
    .input(campusSearchInput)
    .query(async ({ ctx, input }): Promise<CampusView[]> => {
      const escapedQuery = likeEscape(input.q.toLowerCase())
      const scopeFilter =
        input.scope === 'institution'
          ? Prisma.sql`"parentId" IS NULL AND NOT (id <> 'binus' AND (id LIKE 'binus-%' OR lower(name) LIKE '%binus%' OR lower(name) LIKE '%bina nusantara%'))`
          : Prisma.sql`(kind IS NULL OR kind <> 'institution')`
      return ctx.prisma.$queryRaw<CampusView[]>(Prisma.sql`
      SELECT id, name, "shortName", city, lat, lng, kind
      FROM "Campus"
      WHERE ${scopeFilter}
        AND (
          lower(name) LIKE ${`%${escapedQuery}%`} ESCAPE '\\' OR lower("shortName") LIKE ${`${escapedQuery}%`} ESCAPE '\\' OR lower(city) = ${input.q.toLowerCase()}
          OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) LIKE ${`${escapedQuery}%`} ESCAPE '\\')
        )
      ORDER BY (kind = 'institution') DESC, (lower("shortName") = ${input.q.toLowerCase()}) DESC, (lower(name) LIKE ${`${escapedQuery}%`} ESCAPE '\\') DESC, name
      LIMIT ${input.limit}`)
    }),

  inBox: publicProcedure
    .input(campusBoxInput)
    .query(async ({ ctx, input }): Promise<CampusView[]> => {
      const centerLat = (input.minLat + input.maxLat) / 2
      const centerLng = (input.minLng + input.maxLng) / 2
      return ctx.prisma.$queryRaw<CampusView[]>(Prisma.sql`
      SELECT id, name, "shortName", city, lat, lng, kind
      FROM "Campus"
      WHERE lat BETWEEN ${input.minLat} AND ${input.maxLat} AND lng BETWEEN ${input.minLng} AND ${input.maxLng}
        AND (kind IS NULL OR kind <> 'institution')
      ORDER BY (lat - ${centerLat}) ^ 2 + (lng - ${centerLng}) ^ 2
      LIMIT ${input.limit}`)
    }),

  affiliations: publicProcedure.query(
    async ({ ctx }): Promise<{ campusId: string; label: string; shortName: string }[]> => {
      const rows = await ctx.prisma.campusAffiliation.findMany({
        where: { active: true },
        orderBy: { label: 'asc' },
        take: 500,
      })
      const campusIds = rows.map((row) => row.campusId)
      const campuses = await ctx.prisma.campus.findMany({
        where: { id: { in: campusIds } },
        select: { id: true, shortName: true },
        take: 500,
      })
      const shortNamesById = new Map(campuses.map((campus) => [campus.id, campus.shortName]))

      return rows.map((row) => ({
        campusId: row.campusId,
        label: row.label,
        shortName: shortNamesById.get(row.campusId) ?? row.label,
      }))
    },
  ),

  myDiscountStatus: authedProcedure.query(
    async ({
      ctx,
    }): Promise<{
      campusId: string | null
      campusName: string | null
      affiliated: boolean
      verified: boolean
    }> => {
      const user = await ctx.prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: {
          campusEmailVerifiedAt: true,
          campusVerifiedUntil: true,
          verifiedCampusId: true,
        },
      })
      if (!user) {
        return { campusId: null, campusName: null, affiliated: false, verified: false }
      }

      const isVerified = isStudentVerified(user, new Date())
      const campus = user.verifiedCampusId
        ? await ctx.prisma.campus.findUnique({
            where: { id: user.verifiedCampusId },
            select: { id: true, name: true, parentId: true },
          })
        : null
      const parent = campus?.parentId
        ? await ctx.prisma.campus.findUnique({
            where: { id: campus.parentId },
            select: { name: true },
          })
        : null
      const affiliatedSet = await loadAffiliatedSet(ctx.prisma)
      const isAffiliated = isVerified && !!campus && isAffiliatedCampus(campus, affiliatedSet)

      return {
        campusId: campus?.id ?? null,
        campusName: parent?.name ?? campus?.name ?? null,
        affiliated: isAffiliated,
        verified: isVerified,
      }
    },
  ),
})

export interface CatalogStatus {
  datasets: {
    dataset: string
    version: string
    status: string
    rowCount: number
    loadedAt: string
  }[]
  counts: { regions: number; places: number; campuses: number }
}

export const catalogRouter = router({
  status: authedProcedure.query(async ({ ctx }): Promise<CatalogStatus> => {
    const allowedEmails = parseList(process.env.CATALOG_ADMIN_EMAILS).map((email) =>
      email.toLowerCase(),
    )
    const adminUser = await ctx.prisma.user.findUnique({
      where: { id: ctx.user.id },
      select: { email: true },
    })
    const email = adminUser?.email.toLowerCase()
    if (!email || !allowedEmails.includes(email)) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Hanya admin KoBo yang dapat melihat status katalog.',
      })
    }

    const [meta, regions, places, campuses] = await Promise.all([
      ctx.prisma.catalogMeta.findMany({ orderBy: { loadedAt: 'desc' }, take: 20 }),
      ctx.prisma.region.count(),
      ctx.prisma.placeCatalog.count(),
      ctx.prisma.campus.count(),
    ])

    return {
      datasets: meta.map((entry) => ({
        dataset: entry.dataset,
        version: entry.version,
        status: entry.status,
        rowCount: entry.rowCount,
        loadedAt: entry.loadedAt.toISOString(),
      })),
      counts: { regions, places, campuses },
    }
  }),

  licenses: publicProcedure.query(() => LICENSES),
})

export const LICENSES = {
  sources: [
    {
      id: 'osm',
      name: 'OpenStreetMap',
      licence: 'ODbL 1.0',
      attribution: '© OpenStreetMap contributors',
      href: 'https://www.openstreetmap.org/copyright',
      use: 'Tempat di sekitar kos, halte, stasiun',
    },
    {
      id: 'overture',
      name: 'Overture Maps Places',
      licence:
        'CDLA-Permissive-2.0 (Meta, Microsoft, Uberall, PinMeTo, DAC), Apache-2.0 (Foursquare), CC0-1.0 (AllThePlaces)',
      attribution: 'Overture Maps Foundation',
      href: 'https://docs.overturemaps.org/attribution/',
      use: 'Warung, kafe, laundry, fotokopi dan tempat lain (rilis 2026-10-21.0)',
    },
    {
      id: 'foursquare',
      name: 'Foursquare Open Source Places (via Overture)',
      licence: 'Apache-2.0',
      attribution: 'Copyright 2024 Foursquare Labs, Inc.',
      href: 'https://docs.foursquare.com/data-products/docs/access-fsq-os-places',
      use: 'Sebagian data tempat',
    },
    {
      id: 'wilayah',
      name: 'cahyadsn/wilayah',
      licence: 'MIT',
      attribution: 'Kode wilayah: cahyadsn/wilayah (MIT)',
      href: 'https://github.com/cahyadsn/wilayah',
      use: 'Kode dan nama provinsi sampai desa/kelurahan',
    },
    {
      id: 'wilayah_boundaries',
      name: 'cahyadsn/wilayah_boundaries',
      licence: 'MIT',
      attribution: 'Batas wilayah: cahyadsn/wilayah_boundaries (MIT)',
      href: 'https://github.com/cahyadsn/wilayah_boundaries',
      use: 'Batas kecamatan dan titik pusat desa (sederhana, bukan batas resmi)',
    },
  ],
  notes: [
    'Jarak adalah garis lurus, bukan rute. Waktu tempuh adalah perkiraan.',
    'Data tempat dapat tidak lengkap; pemilik kos dapat menambah atau menyembunyikan tempat.',
  ],
} as const

export const regionCodeSchema = z.string().regex(/^\d{2}(\.\d{2}){0,2}(\.\d{4})?$/)
