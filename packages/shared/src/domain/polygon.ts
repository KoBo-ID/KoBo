import type { LatLng } from './geo.ts'

export type Ring = [number, number][]
export type PolygonCoords = Ring[]
export type MultiPolygonCoords = PolygonCoords[]

export interface BBox {
  minLat: number
  maxLat: number
  minLng: number
  maxLng: number
}

export const inBBox = (point: LatLng, box: BBox): boolean => {
  const isLatInside = point.lat >= box.minLat && point.lat <= box.maxLat
  const isLngInside = point.lng >= box.minLng && point.lng <= box.maxLng
  return isLatInside && isLngInside
}

export function bboxOf(multi: MultiPolygonCoords): BBox | null {
  let minLat = Infinity
  let maxLat = -Infinity
  let minLng = Infinity
  let maxLng = -Infinity

  for (const polygon of multi) {
    for (const ring of polygon) {
      for (const [lng, lat] of ring) {
        if (lat < minLat) {
          minLat = lat
        }
        if (lat > maxLat) {
          maxLat = lat
        }
        if (lng < minLng) {
          minLng = lng
        }
        if (lng > maxLng) {
          maxLng = lng
        }
      }
    }
  }

  return Number.isFinite(minLat) ? { minLat, maxLat, minLng, maxLng } : null
}

function inRing(point: LatLng, ring: Ring): boolean {
  let isInside = false

  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const current = ring[i]
    const previous = ring[j]
    if (!current || !previous) {
      continue
    }
    const [currentLng, currentLat] = current
    const [previousLng, previousLat] = previous
    const isStraddling = currentLat > point.lat !== previousLat > point.lat
    const crossingLng =
      ((previousLng - currentLng) * (point.lat - currentLat)) / (previousLat - currentLat) +
      currentLng
    if (isStraddling && point.lng < crossingLng) {
      isInside = !isInside
    }
  }

  return isInside
}

export function pointInPolygon(point: LatLng, polygon: PolygonCoords): boolean {
  const [outer, ...holes] = polygon
  if (!outer || !inRing(point, outer)) {
    return false
  }
  return !holes.some((hole) => inRing(point, hole))
}

export function pointInMultiPolygon(
  point: LatLng,
  multi: MultiPolygonCoords,
  bbox?: BBox,
): boolean {
  if (bbox && !inBBox(point, bbox)) {
    return false
  }
  return multi.some((polygon) => pointInPolygon(point, polygon))
}
