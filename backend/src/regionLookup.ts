import {
  haversineMeters,
  pointInMultiPolygon,
  type LatLng,
  type MultiPolygonCoords,
} from '@kobo/shared/domain'

import type { PrismaClient } from './db/client.ts'

export const SEA_FALLBACK_METERS = 500

const NEAREST_MAX_METERS = 15_000
const POLYGON_CACHE_SIZE = 300
const RESULT_CACHE_SIZE = 500
const METERS_PER_DEGREE_LAT = 111_320
const SEA_FALLBACK_PAD_DEGREES = 0.01
const NEAREST_SEARCH_PAD_DEGREES = 0.15
const CACHE_KEY_DECIMALS = 5
const LEVEL_KECAMATAN = 3
const LEVEL_DESA = 4

export type RegionConfidence = 'polygon' | 'sea_fallback' | 'nearest'

export interface RegionRef {
  code: string
  name: string
  kind: string
}

export interface RegionHit {
  provinsi: RegionRef | null
  kabKota: RegionRef | null
  kecamatan: RegionRef
  desa: RegionRef | null
  finestCode: string
  confidence: RegionConfidence
}

class LruCache<V> {
  private readonly map = new Map<string, V>()
  private readonly maxSize: number

  constructor(maxSize: number) {
    this.maxSize = maxSize
  }

  get(key: string): V | undefined {
    const value = this.map.get(key)
    if (value !== undefined) {
      this.map.delete(key)
      this.map.set(key, value)
    }

    return value
  }

  set(key: string, value: V): void {
    this.map.delete(key)
    this.map.set(key, value)
    if (this.map.size > this.maxSize) {
      const oldestKey = this.map.keys().next().value
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey)
      }
    }
  }

  clear(): void {
    this.map.clear()
  }
}

const polygons = new LruCache<MultiPolygonCoords>(POLYGON_CACHE_SIZE)
const results = new LruCache<RegionHit | null>(RESULT_CACHE_SIZE)

export function clearRegionCache(): void {
  polygons.clear()
  results.clear()
}

interface Candidate {
  code: string
  name: string
  kind: string
  lat: number
  lng: number
  minLat: number | null
  maxLat: number | null
  minLng: number | null
  maxLng: number | null
  polygon: unknown
}

const REGION_CANDIDATE_SELECT = {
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
} as const

function getPolygonCoords(candidate: Candidate): MultiPolygonCoords | null {
  const cached = polygons.get(candidate.code)
  if (cached) {
    return cached
  }

  const geometry = candidate.polygon as { type?: string; coordinates?: MultiPolygonCoords } | null
  if (!geometry?.coordinates) {
    return null
  }

  polygons.set(candidate.code, geometry.coordinates)
  return geometry.coordinates
}

function computeNearestEdgeMeters(point: LatLng, multiPolygon: MultiPolygonCoords): number {
  const metersPerLng = METERS_PER_DEGREE_LAT * Math.cos((point.lat * Math.PI) / 180)
  let bestDistance = Infinity

  for (const polygon of multiPolygon) {
    for (const ring of polygon) {
      for (let i = 0; i < ring.length; i++) {
        const startPoint = ring[i]
        const endPoint = ring[(i + 1) % ring.length]
        if (!startPoint || !endPoint) {
          continue
        }

        const [x1, y1] = startPoint
        const [x2, y2] = endPoint
        const ax = (x1 - point.lng) * metersPerLng
        const ay = (y1 - point.lat) * METERS_PER_DEGREE_LAT
        const bx = (x2 - point.lng) * metersPerLng
        const by = (y2 - point.lat) * METERS_PER_DEGREE_LAT
        const dx = bx - ax
        const dy = by - ay
        const lengthSquared = dx * dx + dy * dy
        const projection =
          lengthSquared === 0
            ? 0
            : Math.max(0, Math.min(1, (-ax * dx - ay * dy) / lengthSquared))
        const edgeDistance = Math.hypot(ax + projection * dx, ay + projection * dy)
        bestDistance = Math.min(bestDistance, edgeDistance)
      }
    }
  }

  return bestDistance
}

function getParentRegionCodes(code: string): [string, string] {
  const parts = code.split('.')
  return [parts[0] ?? '', parts.slice(0, 2).join('.')]
}

async function describeRegion(
  prisma: PrismaClient,
  kecamatan: Candidate,
  point: LatLng,
  confidence: RegionConfidence,
): Promise<RegionHit> {
  const [provCode, kabCode] = getParentRegionCodes(kecamatan.code)
  const [ancestors, desas] = await Promise.all([
    prisma.region.findMany({
      where: { code: { in: [provCode, kabCode] } },
      select: { code: true, name: true, kind: true },
    }),
    prisma.region.findMany({
      where: { level: LEVEL_DESA, parentCode: kecamatan.code },
      select: { code: true, name: true, kind: true, lat: true, lng: true },
    }),
  ])

  let closestDesa: RegionRef | null = null
  let bestDistance = Infinity
  for (const desa of desas) {
    const distance = haversineMeters(point, { lat: desa.lat, lng: desa.lng })
    if (distance < bestDistance) {
      bestDistance = distance
      closestDesa = { code: desa.code, name: desa.name, kind: desa.kind }
    }
  }

  const findAncestor = (code: string) =>
    ancestors.find((ancestor) => ancestor.code === code) ?? null

  return {
    provinsi: findAncestor(provCode),
    kabKota: findAncestor(kabCode),
    kecamatan: { code: kecamatan.code, name: kecamatan.name, kind: kecamatan.kind },
    desa: closestDesa,
    finestCode: closestDesa?.code ?? kecamatan.code,
    confidence,
  }
}

async function findPolygonMatch(prisma: PrismaClient, point: LatLng): Promise<RegionHit | null> {
  const candidates = await prisma.region.findMany({
    where: {
      level: LEVEL_KECAMATAN,
      minLat: { lte: point.lat },
      maxLat: { gte: point.lat },
      minLng: { lte: point.lng },
      maxLng: { gte: point.lng },
    },
    select: REGION_CANDIDATE_SELECT,
    orderBy: { code: 'asc' },
  })

  for (const candidate of candidates) {
    const polygon = getPolygonCoords(candidate)
    if (
      !polygon ||
      candidate.minLat === null ||
      candidate.maxLat === null ||
      candidate.minLng === null ||
      candidate.maxLng === null
    ) {
      continue
    }

    const bounds = {
      minLat: candidate.minLat,
      maxLat: candidate.maxLat,
      minLng: candidate.minLng,
      maxLng: candidate.maxLng,
    }
    if (pointInMultiPolygon(point, polygon, bounds)) {
      return describeRegion(prisma, candidate, point, 'polygon')
    }
  }

  return null
}

async function findSeaFallbackMatch(
  prisma: PrismaClient,
  point: LatLng,
): Promise<RegionHit | null> {
  const nearCandidates = await prisma.region.findMany({
    where: {
      level: LEVEL_KECAMATAN,
      minLat: { lte: point.lat + SEA_FALLBACK_PAD_DEGREES },
      maxLat: { gte: point.lat - SEA_FALLBACK_PAD_DEGREES },
      minLng: { lte: point.lng + SEA_FALLBACK_PAD_DEGREES },
      maxLng: { gte: point.lng - SEA_FALLBACK_PAD_DEGREES },
    },
    select: REGION_CANDIDATE_SELECT,
  })

  let best: { candidate: Candidate; distance: number } | null = null
  for (const candidate of nearCandidates) {
    const polygon = getPolygonCoords(candidate)
    const distance = polygon ? computeNearestEdgeMeters(point, polygon) : Infinity
    if (!best || distance < best.distance) {
      best = { candidate, distance }
    }
  }

  if (best && best.distance <= SEA_FALLBACK_METERS) {
    return describeRegion(prisma, best.candidate, point, 'sea_fallback')
  }

  return null
}

async function findNearestMatch(prisma: PrismaClient, point: LatLng): Promise<RegionHit | null> {
  const farCandidates = await prisma.region.findMany({
    where: {
      level: LEVEL_KECAMATAN,
      lat: {
        gte: point.lat - NEAREST_SEARCH_PAD_DEGREES,
        lte: point.lat + NEAREST_SEARCH_PAD_DEGREES,
      },
      lng: {
        gte: point.lng - NEAREST_SEARCH_PAD_DEGREES,
        lte: point.lng + NEAREST_SEARCH_PAD_DEGREES,
      },
    },
    select: { ...REGION_CANDIDATE_SELECT, polygon: false },
  })

  let nearest: { candidate: (typeof farCandidates)[number]; distance: number } | null = null
  for (const candidate of farCandidates) {
    const distance = haversineMeters(point, { lat: candidate.lat, lng: candidate.lng })
    if (!nearest || distance < nearest.distance) {
      nearest = { candidate, distance }
    }
  }

  if (nearest && nearest.distance <= NEAREST_MAX_METERS) {
    return describeRegion(prisma, { ...nearest.candidate, polygon: null }, point, 'nearest')
  }

  return null
}

export async function regionLookup(prisma: PrismaClient, point: LatLng): Promise<RegionHit | null> {
  const key = `${point.lat.toFixed(CACHE_KEY_DECIMALS)},${point.lng.toFixed(CACHE_KEY_DECIMALS)}`
  const cached = results.get(key)
  if (cached !== undefined) {
    return cached
  }

  const hit =
    (await findPolygonMatch(prisma, point)) ??
    (await findSeaFallbackMatch(prisma, point)) ??
    (await findNearestMatch(prisma, point))
  results.set(key, hit)

  return hit
}

export function normalizeRegionName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(
      /\b(kota administrasi|kabupaten administrasi|kota adm\.?|kabupaten|kab\.?|kota|kecamatan|kec\.?|kelurahan|kel\.?|desa)\b/g,
      ' ',
    )
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export function sameRegionName(firstName: string, secondName: string): boolean {
  const compact = (value: string) => normalizeRegionName(value).replace(/ /g, '')
  return compact(firstName) === compact(secondName)
}
