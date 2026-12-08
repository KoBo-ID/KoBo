import { haversineMeters, neighbourCells, type LatLng } from '@kobo/shared/domain'
import {
  DISTANCE_NOTE,
  minutesFor,
  modeFor,
  modeLabel,
  OSM_ATTRIBUTION,
  PLACE_CATEGORIES,
  placeCategory,
  rankPlaces,
  type PlaceCategoryId,
  type RankablePlace,
  type TravelMode,
} from '@kobo/shared/places'

import type { PrismaClient } from './db/client.ts'
import { Prisma } from './generated/prisma/client.ts'
import { regionLookup } from './regionLookup.ts'

export const NEAREST_CAMPUS_MAX_METERS = 10_000

const CANDIDATE_LIMIT = 80
const METERS_PER_DEGREE_LAT = 111_320
const BOUNDING_BOX_PAD_DEGREES = 0.01
const MIN_COSINE_LAT = 0.01
const DEFAULT_CAMPUS_LIMIT = 3
const ATTACH_CAMPUS_LIMIT = 5
const ATTACH_CAMPUS_MAX_METERS = 5000
const OWNER_PLACE_SCORE = 3
const MAX_HIDDEN_PER_CATEGORY = 10
const HIDDEN_RANK_OFFSET = 100
const METERS_PER_KILOMETER = 1000
const LARGE_DISTANCE_METERS = 10_000

const SOURCE_LABELS = {
  osm: 'OpenStreetMap',
  overture: 'Overture Maps',
  owner: 'Pemilik kos',
  kobo: 'KoBo',
} as const

const ATTRIBUTION_FOR: Record<string, { text: string; href: string }> = {
  OpenStreetMap: OSM_ATTRIBUTION,
  'Overture Maps': { text: 'Overture Maps Foundation', href: 'https://overturemaps.org/' },
}

type Db = PrismaClient | Prisma.TransactionClient

export interface PlaceHit extends RankablePlace {
  name: string
  category: PlaceCategoryId
  subcategory: string | null
  lat: number
  lng: number
  source: string
  sourceLabel: string
}

export interface RankedByCategory {
  category: PlaceCategoryId
  primary: PlaceHit[]
  more: PlaceHit[]
}

export interface CampusNear {
  id: string
  name: string
  shortName: string
  city: string
  meters: number
  toGate: boolean
}

export interface AttachResult {
  catalogVersion: string
  rows: number
}

export interface NearbyItem {
  id: string
  name: string
  subcategory: string | null
  distanceM: number
  distanceLabel: string
  mode: TravelMode
  modeLabel: string
  minutes: number
  minutesNote: string
  lat: number
  lng: number
  sourceLabel: string
  addedByOwner: boolean
}

export interface NearbyGroup {
  category: PlaceCategoryId
  label: string
  items: NearbyItem[]
  more: NearbyItem[]
}

export interface NearbyView {
  groups: NearbyGroup[]
  distanceNote: typeof DISTANCE_NOTE
  attribution: typeof OSM_ATTRIBUTION
  attributions: { text: string; href: string }[]
  catalogVersion: string | null
}

interface RawPlaceRow {
  id: string
  name: string
  brand: string | null
  score: number
  subcategory: string | null
  lat: number
  lng: number
  source: string
  distanceM: number
}

function resolveSourceLabel(source: string): string {
  return SOURCE_LABELS[source as keyof typeof SOURCE_LABELS] ?? source
}

function requirePlaceCategory(categoryId: PlaceCategoryId) {
  const category = placeCategory(categoryId)
  if (!category) {
    throw new Error(`Unknown place category: ${categoryId}`)
  }

  return category
}

function buildDistanceSql(alias: string, lat: number, lng: number): Prisma.Sql {
  const tableAlias = Prisma.raw(`"${alias}"`)
  return Prisma.sql`ROUND(2 * 6371000 * ASIN(SQRT(LEAST(1.0,
    POWER(SIN(RADIANS(${tableAlias}.lat - ${lat}::float8) / 2), 2) +
    COS(RADIANS(${lat}::float8)) * COS(RADIANS(${tableAlias}.lat)) * POWER(SIN(RADIANS(${tableAlias}.lng - ${lng}::float8) / 2), 2)
  ))))::int`
}

export async function activePlacesVersion(db: Db): Promise<string> {
  const rows = await db.catalogMeta.findMany({
    where: { dataset: { startsWith: 'places' }, status: 'active' },
    select: { version: true },
  })
  const extractedVersions = rows.map((row) => row.version.slice(row.version.indexOf(':') + 1))
  const sortedVersions = [...extractedVersions].sort()
  return sortedVersions.length > 0 ? sortedVersions.join('+') : 'none'
}

export async function placeCandidates(
  db: Db,
  point: LatLng,
  categories: readonly PlaceCategoryId[],
): Promise<PlaceHit[]> {
  const wantedCategories = categories.filter((categoryId) => categoryId !== 'campus')
  const perCategory = await Promise.all(
    wantedCategories.map(async (categoryId) => {
      const category = requirePlaceCategory(categoryId)
      const cells = neighbourCells(point.lat, point.lng, category.moreRadius)
      const distanceSql = buildDistanceSql('pc', point.lat, point.lng)
      const rows = await db.$queryRaw<RawPlaceRow[]>(Prisma.sql`
        SELECT * FROM (
          SELECT pc.id, pc.name, pc.brand, pc.score, pc.subcategory, pc.lat, pc.lng, pc.source, ${distanceSql} AS "distanceM"
          FROM "PlaceCatalog" pc
          WHERE pc.category = ${categoryId} AND pc.cell IN (${Prisma.join(cells)}) AND NOT pc."isHidden" AND pc.name <> ''
        ) q WHERE q."distanceM" <= ${category.moreRadius}
        ORDER BY q."distanceM" ASC LIMIT ${CANDIDATE_LIMIT}`)
      return rows.map(
        (row): PlaceHit => ({
          ...row,
          category: categoryId,
          sourceLabel: resolveSourceLabel(row.source),
        }),
      )
    }),
  )

  return perCategory.flat()
}

export async function placesNear(
  db: Db,
  point: LatLng,
  categories: readonly PlaceCategoryId[] = PLACE_CATEGORIES.map((category) => category.id),
): Promise<RankedByCategory[]> {
  const hits = await placeCandidates(db, point, categories)
  const nonCampusCategories = categories.filter((categoryId) => categoryId !== 'campus')
  return nonCampusCategories.map((categoryId) => {
    const categoryHits = hits.filter((hit) => hit.category === categoryId)
    return {
      category: categoryId,
      ...rankPlaces(categoryHits, requirePlaceCategory(categoryId)),
    }
  })
}

export async function nearestCampuses(
  db: Db,
  point: LatLng,
  limit = DEFAULT_CAMPUS_LIMIT,
  maxMeters = NEAREST_CAMPUS_MAX_METERS,
): Promise<CampusNear[]> {
  const deltaLat = maxMeters / METERS_PER_DEGREE_LAT
  const cosLat = Math.max(MIN_COSINE_LAT, Math.cos((point.lat * Math.PI) / 180))
  const deltaLng = maxMeters / (METERS_PER_DEGREE_LAT * cosLat)
  const campuses = await db.campus.findMany({
    where: {
      lat: {
        gte: point.lat - deltaLat - BOUNDING_BOX_PAD_DEGREES,
        lte: point.lat + deltaLat + BOUNDING_BOX_PAD_DEGREES,
      },
      lng: {
        gte: point.lng - deltaLng - BOUNDING_BOX_PAD_DEGREES,
        lte: point.lng + deltaLng + BOUNDING_BOX_PAD_DEGREES,
      },
      OR: [{ kind: null }, { kind: { not: 'institution' } }],
    },
    select: {
      id: true,
      name: true,
      shortName: true,
      city: true,
      lat: true,
      lng: true,
      gateLat: true,
      gateLng: true,
    },
  })

  const scoredCampuses = campuses.map((campus) => {
    const hasGate = campus.gateLat !== null && campus.gateLng !== null
    const targetPoint =
      campus.gateLat !== null && campus.gateLng !== null
        ? { lat: campus.gateLat, lng: campus.gateLng }
        : { lat: campus.lat, lng: campus.lng }
    const meters = haversineMeters(point, targetPoint)
    return {
      id: campus.id,
      name: campus.name,
      shortName: campus.shortName,
      city: campus.city,
      meters,
      toGate: hasGate,
    }
  })
  const withinRange = scoredCampuses.filter((campus) => campus.meters <= maxMeters)
  const sortedCampuses = [...withinRange].sort(
    (first, second) => first.meters - second.meters || first.id.localeCompare(second.id),
  )

  return sortedCampuses.slice(0, limit)
}

export async function attachPlaces(
  tx: Prisma.TransactionClient,
  kosId: string,
): Promise<AttachResult> {
  const kos = await tx.kos.findUniqueOrThrow({
    where: { id: kosId },
    select: { lat: true, lng: true },
  })
  const point = { lat: kos.lat, lng: kos.lng }
  const categoryIds = PLACE_CATEGORIES.map((category) => category.id)
  const [version, overlays, ownerPlaces, campuses, catalogHits] = await Promise.all([
    activePlacesVersion(tx),
    tx.placeOverlay.findMany({
      where: { kosId, override: 'hide' },
      select: { placeId: true },
    }),
    tx.ownerPlace.findMany({ where: { kosId, status: 'approved' } }),
    nearestCampuses(tx, point, ATTACH_CAMPUS_LIMIT, ATTACH_CAMPUS_MAX_METERS),
    placeCandidates(tx, point, categoryIds),
  ])

  const hiddenIds = new Set(overlays.map((overlay) => overlay.placeId))
  const rows: Prisma.KosPlaceCreateManyInput[] = []
  const pushRow = (
    hit: { id: string; category: PlaceCategoryId; distanceM: number; sourceLabel: string },
    rank: number,
    extra: { added?: boolean; hidden?: boolean } = {},
  ) => {
    const mode: TravelMode = modeFor(hit.category, hit.distanceM)
    rows.push({
      kosId,
      placeId: hit.id,
      category: hit.category,
      distanceM: hit.distanceM,
      mode,
      rank,
      catalogVersion: version,
      hiddenByOwner: extra.hidden ?? false,
      addedByOwner: extra.added ?? false,
      sourceLabel: hit.sourceLabel,
    })
  }

  const ownerHits: PlaceHit[] = ownerPlaces.map((ownerPlace) => ({
    id: ownerPlace.id,
    name: ownerPlace.name,
    brand: null,
    score: OWNER_PLACE_SCORE,
    category: ownerPlace.category as PlaceCategoryId,
    subcategory: null,
    lat: ownerPlace.lat,
    lng: ownerPlace.lng,
    source: 'owner',
    sourceLabel: SOURCE_LABELS.owner,
    distanceM: haversineMeters(point, { lat: ownerPlace.lat, lng: ownerPlace.lng }),
  }))
  const combinedPool = [...catalogHits, ...ownerHits]

  for (const category of PLACE_CATEGORIES) {
    if (category.id === 'campus') {
      campuses.forEach((campus, index) => {
        pushRow(
          {
            id: campus.id,
            category: 'campus',
            distanceM: campus.meters,
            sourceLabel: SOURCE_LABELS.kobo,
          },
          index,
          { hidden: hiddenIds.has(campus.id) },
        )
      })
      continue
    }

    const categoryHits = combinedPool.filter((hit) => hit.category === category.id)
    const visibleHits = categoryHits.filter((hit) => !hiddenIds.has(hit.id))
    const ranked = rankPlaces(visibleHits, category)
    const orderedVisible = [...ranked.primary, ...ranked.more]
    orderedVisible.forEach((hit, index) => {
      pushRow(hit, index, { added: hit.source === 'owner' })
    })

    const hiddenCandidates = categoryHits.filter(
      (hit) => hiddenIds.has(hit.id) && hit.distanceM <= category.moreRadius,
    )
    const topHidden = hiddenCandidates.slice(0, MAX_HIDDEN_PER_CATEGORY)
    topHidden.forEach((hit, index) => {
      pushRow(hit, HIDDEN_RANK_OFFSET + index, {
        hidden: true,
        added: hit.source === 'owner',
      })
    })
  }

  await tx.kosPlace.deleteMany({ where: { kosId } })
  if (rows.length > 0) {
    await tx.kosPlace.createMany({ data: rows })
  }

  return { catalogVersion: version, rows: rows.length }
}

export async function stampKosRegion(
  db: Db,
  kosId: string,
  point: LatLng,
): Promise<{ desaCode: string | null; regionConfidence: string | null }> {
  const hit = await regionLookup(db as PrismaClient, point)
  const data = {
    desaCode: hit?.finestCode ?? null,
    regionConfidence: hit?.confidence ?? null,
  }
  await db.kos.update({ where: { id: kosId }, data })
  return data
}

function formatDistanceMeters(meters: number): string {
  if (meters < METERS_PER_KILOMETER) {
    return `${meters} m`
  }

  const decimals = meters >= LARGE_DISTANCE_METERS ? 0 : 1
  return `${(meters / METERS_PER_KILOMETER).toFixed(decimals).replace('.', ',')} km`
}

export async function loadNearby(db: Db, kosId: string): Promise<NearbyView | null> {
  const snapshot = await db.kosPlace.findMany({
    where: { kosId, hiddenByOwner: false },
    orderBy: [{ category: 'asc' }, { rank: 'asc' }],
  })
  const firstEntry = snapshot[0]
  if (!firstEntry) {
    return null
  }

  const placeIds = snapshot.map((entry) => entry.placeId)
  const [catalogPlaces, ownerPlaces, campuses] = await Promise.all([
    db.placeCatalog.findMany({
      where: { id: { in: placeIds } },
      select: { id: true, name: true, subcategory: true, lat: true, lng: true },
    }),
    db.ownerPlace.findMany({
      where: { id: { in: placeIds }, status: 'approved' },
      select: { id: true, name: true, lat: true, lng: true },
    }),
    db.campus.findMany({
      where: { id: { in: placeIds } },
      select: { id: true, name: true, lat: true, lng: true },
    }),
  ])

  const placesById = new Map<
    string,
    { name: string; subcategory: string | null; lat: number; lng: number }
  >()
  for (const catalogPlace of catalogPlaces) {
    placesById.set(catalogPlace.id, catalogPlace)
  }
  for (const ownerPlace of ownerPlaces) {
    placesById.set(ownerPlace.id, { ...ownerPlace, subcategory: null })
  }
  for (const campus of campuses) {
    placesById.set(campus.id, {
      name: campus.name,
      subcategory: 'kampus',
      lat: campus.lat,
      lng: campus.lng,
    })
  }

  const groups: NearbyGroup[] = []
  for (const category of PLACE_CATEGORIES) {
    const categoryEntries = snapshot.filter((entry) => entry.category === category.id)
    const items: NearbyItem[] = []
    for (const entry of categoryEntries) {
      const place = placesById.get(entry.placeId)
      if (!place) {
        continue
      }

      const mode = entry.mode as TravelMode
      const minutes = minutesFor(mode, entry.distanceM)
      items.push({
        id: entry.placeId,
        name: place.name,
        subcategory: place.subcategory,
        distanceM: entry.distanceM,
        distanceLabel: `${formatDistanceMeters(entry.distanceM)} ${DISTANCE_NOTE}`,
        mode,
        modeLabel: modeLabel(mode),
        minutes,
        minutesNote: `${minutes} mnt ${modeLabel(mode)} (perkiraan)`,
        lat: place.lat,
        lng: place.lng,
        sourceLabel: entry.sourceLabel,
        addedByOwner: entry.addedByOwner,
      })
    }

    if (items.length === 0) {
      continue
    }

    const withinPrimary = items.filter((item) => item.distanceM <= category.primaryRadius)
    const primaryItems = withinPrimary.slice(0, category.cap)
    const moreItems = items.filter((item) => !primaryItems.includes(item))
    groups.push({
      category: category.id,
      label: category.label,
      items: primaryItems,
      more: moreItems,
    })
  }

  const sourceLabels = new Set<string>()
  for (const group of groups) {
    for (const item of [...group.items, ...group.more]) {
      sourceLabels.add(item.sourceLabel)
    }
  }

  const attributions: { text: string; href: string }[] = [OSM_ATTRIBUTION]
  for (const label of sourceLabels) {
    if (label === 'OpenStreetMap') {
      continue
    }

    const attribution = ATTRIBUTION_FOR[label]
    if (attribution) {
      attributions.push(attribution)
    }
  }

  return {
    groups,
    distanceNote: DISTANCE_NOTE,
    attribution: OSM_ATTRIBUTION,
    attributions,
    catalogVersion: firstEntry.catalogVersion,
  }
}
