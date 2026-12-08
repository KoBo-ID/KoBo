export interface LatLng {
  lat: number
  lng: number
}

const EARTH_RADIUS_METERS = 6371000
const METERS_PER_KILOMETER = 1000
const KILOMETER_DECIMALS_THRESHOLD = 10
const MIN_LAT = -11
const MAX_LAT = 6
const MIN_LNG = 95
const MAX_LNG = 141

const toRadians = (degrees: number) => (degrees * Math.PI) / 180

export const haversineMeters = (from: LatLng, to: LatLng): number => {
  const deltaLat = toRadians(to.lat - from.lat)
  const deltaLng = toRadians(to.lng - from.lng)
  const fromLat = toRadians(from.lat)
  const toLat = toRadians(to.lat)

  const haversine =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(fromLat) * Math.cos(toLat) * Math.sin(deltaLng / 2) ** 2

  return Math.round(2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(haversine)))
}

export const formatDistance = (meters: number): string => {
  if (meters < METERS_PER_KILOMETER) {
    return `${Math.max(meters, 0)} m`
  }

  const kilometers = meters / METERS_PER_KILOMETER
  const decimals = kilometers >= KILOMETER_DECIMALS_THRESHOLD ? 0 : 1

  return `${kilometers.toFixed(decimals).replace('.', ',')} km`
}

export const averageLatLng = (points: LatLng[]): LatLng | null => {
  if (points.length === 0) {
    return null
  }

  const total = points.reduce(
    (sum, point) => ({ lat: sum.lat + point.lat, lng: sum.lng + point.lng }),
    { lat: 0, lng: 0 },
  )

  return { lat: total.lat / points.length, lng: total.lng / points.length }
}

export const parseCoordinates = (text: string): LatLng | null => {
  const numberPattern = String.raw`(-?\d{1,3}(?:\.\d+)?)`
  const patterns = [
    new RegExp(String.raw`@${numberPattern},\s*${numberPattern}`),
    new RegExp(String.raw`!3d${numberPattern}!4d${numberPattern}`),
    new RegExp(String.raw`[?&](?:q|ll|query|center)=${numberPattern}(?:,|%2C)\s*${numberPattern}`),
    new RegExp(String.raw`^\s*${numberPattern}\s*[,;\s]\s*${numberPattern}\s*$`),
  ]

  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (!match) {
      continue
    }
    const lat = Number(match[1])
    const lng = Number(match[2])
    if (lat >= MIN_LAT && lat <= MAX_LAT && lng >= MIN_LNG && lng <= MAX_LNG) {
      return { lat, lng }
    }
  }

  return null
}
