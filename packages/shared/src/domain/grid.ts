import type { LatLng } from './geo.ts'

export const GRID_DEGREES = 0.01
const METERS_PER_DEGREE_LAT = 111_320
const MAX_CELLS = 900
const MIN_COS_LAT = 0.01
const GRID_EPSILON = 1e-9

const cellIndex = (degrees: number) => Math.floor(degrees / GRID_DEGREES + GRID_EPSILON)

export const cellKey = (latIndex: number, lngIndex: number) => `${latIndex}:${lngIndex}`

export const gridCell = (lat: number, lng: number): string => {
  return cellKey(cellIndex(lat), cellIndex(lng))
}

export function neighbourCells(lat: number, lng: number, radiusMeters: number): string[] {
  const dLat = radiusMeters / METERS_PER_DEGREE_LAT
  const cosLat = Math.max(MIN_COS_LAT, Math.cos((lat * Math.PI) / 180))
  const dLng = radiusMeters / (METERS_PER_DEGREE_LAT * cosLat)
  const latLow = cellIndex(lat - dLat)
  const latHigh = cellIndex(lat + dLat)
  const lngLow = cellIndex(lng - dLng)
  const lngHigh = cellIndex(lng + dLng)
  if ((latHigh - latLow + 1) * (lngHigh - lngLow + 1) > MAX_CELLS) {
    throw new RangeError('radius too large for a cell lookup')
  }

  const keys: string[] = []
  for (let latIndex = latLow; latIndex <= latHigh; latIndex++) {
    for (let lngIndex = lngLow; lngIndex <= lngHigh; lngIndex++) {
      keys.push(cellKey(latIndex, lngIndex))
    }
  }
  return keys
}

export const cellOf = (point: LatLng) => gridCell(point.lat, point.lng)
