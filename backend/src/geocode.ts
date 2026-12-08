import { addressCandidates } from '@kobo/shared/address-query'
import { haversineMeters } from '@kobo/shared/domain'
import { SEARCH_RADIUS_MAX, SEARCH_RADIUS_METERS } from '@kobo/shared/search'

const MS_PER_DAY = 24 * 60 * 60 * 1000
const DEFAULT_BASE_URL = 'https://nominatim.openstreetmap.org'
const DEFAULT_MIN_INTERVAL_MS = 1100
const DEFAULT_MAX_QUEUE = 4
const DEFAULT_PUBLIC_MAX_QUEUE = 2
const DEFAULT_TIMEOUT_MS = 4000
const DEFAULT_CACHE_SIZE = 500
const DEFAULT_POSITIVE_TTL_DAYS = 30
const DEFAULT_NEGATIVE_TTL_MS = 60 * 60 * 1000
const MAX_PLACE_LABEL_LENGTH = 80
const MAX_ADDRESS_LABEL_LENGTH = 120
const MAX_CITY_LENGTH = 80
const MAX_DISTRICT_LENGTH = 80
const MAX_LATITUDE = 90
const MAX_LONGITUDE = 180

const AREA_TYPES = new Set([
  'village',
  'suburb',
  'hamlet',
  'neighbourhood',
  'quarter',
  'municipality',
  'city_district',
  'district',
  'town',
  'city',
  'county',
])

export interface Place {
  label: string
  lat: number
  lng: number
  radiusMeters: number
}

export interface AddressMatch {
  label: string
  lat: number
  lng: number
  city: string
  district: string
  precision: 'exact' | 'area'
}

export interface Geocoder {
  search(query: string): Promise<Place | null>
  resolveAddress(query: string): Promise<AddressMatch | null>
}

export class GeocoderUnavailable extends Error {
  constructor(message = 'Geocoder unavailable') {
    super(message)
    this.name = 'GeocoderUnavailable'
  }
}

export class NoGeocoder implements Geocoder {
  async search(): Promise<Place | null> {
    return null
  }

  async resolveAddress(): Promise<AddressMatch | null> {
    return null
  }
}

interface NominatimHit {
  lat: string
  lon: string
  display_name?: string
  name?: string
  boundingbox?: [string, string, string, string]
  addresstype?: string
  address?: Record<string, string | undefined>
}

export interface NominatimOptions {
  baseUrl?: string
  userAgent: string
  fetchImpl?: typeof fetch
  minIntervalMs?: number
  maxQueue?: number
  publicMaxQueue?: number
  timeoutMs?: number
  cacheSize?: number
  positiveTtlMs?: number
  negativeTtlMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

type Lane = 'owner' | 'public'

export class NominatimGeocoder implements Geocoder {
  private readonly baseUrl: string
  private readonly userAgent: string
  private readonly fetchImpl: typeof fetch
  private readonly minIntervalMs: number
  private readonly maxQueue: number
  private readonly timeoutMs: number
  private readonly cacheSize: number
  private readonly positiveTtlMs: number
  private readonly negativeTtlMs: number
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly cache = new Map<string, { at: number; value: Place | AddressMatch | null }>()
  private readonly inflight = new Map<string, Promise<Place | AddressMatch | null>>()
  private readonly publicMaxQueue: number
  private lastCallAt = 0
  private readonly waiting: Record<Lane, number> = { owner: 0, public: 0 }
  private tail: Promise<unknown> = Promise.resolve()

  constructor(options: NominatimOptions) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
    this.userAgent = options.userAgent
    this.fetchImpl = options.fetchImpl ?? fetch
    this.minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS
    this.maxQueue = options.maxQueue ?? DEFAULT_MAX_QUEUE
    this.publicMaxQueue = options.publicMaxQueue ?? DEFAULT_PUBLIC_MAX_QUEUE
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.cacheSize = options.cacheSize ?? DEFAULT_CACHE_SIZE
    this.positiveTtlMs = options.positiveTtlMs ?? DEFAULT_POSITIVE_TTL_DAYS * MS_PER_DAY
    this.negativeTtlMs = options.negativeTtlMs ?? DEFAULT_NEGATIVE_TTL_MS
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  async search(query: string): Promise<Place | null> {
    const key = query.trim().toLowerCase().replace(/\s+/g, ' ')
    if (!key) {
      return null
    }
    return this.cached(key, () => this.fetchPlace(key), 'public') as Promise<Place | null>
  }

  async resolveAddress(query: string): Promise<AddressMatch | null> {
    for (const candidate of addressCandidates(query)) {
      const key = `addr|${candidate.precision}|${candidate.query.toLowerCase()}`
      const match = (await this.cached(key, () =>
        this.fetchAddress(candidate.query, candidate.precision),
      )) as AddressMatch | null
      if (match) {
        return match
      }
    }
    return null
  }

  private async cached(
    key: string,
    job: () => Promise<Place | AddressMatch | null>,
    lane: Lane = 'owner',
  ): Promise<Place | AddressMatch | null> {
    const hit = this.cache.get(key)
    const ttlMs = hit?.value ? this.positiveTtlMs : this.negativeTtlMs
    if (hit && this.now() - hit.at < ttlMs) {
      return hit.value
    }

    const running = this.inflight.get(key)
    if (running) {
      return running
    }

    const request = this.throttled(job, lane).then((value) => {
      this.remember(key, value)
      return value
    })
    this.inflight.set(key, request)

    try {
      return await request
    } finally {
      this.inflight.delete(key)
    }
  }

  private async fetchAddress(
    query: string,
    precision: 'exact' | 'area',
  ): Promise<AddressMatch | null> {
    const url = new URL(`${this.baseUrl}/search`)
    url.search = new URLSearchParams({
      q: query,
      format: 'jsonv2',
      limit: precision === 'area' ? '5' : '1',
      addressdetails: '1',
      countrycodes: 'id',
      'accept-language': 'id',
    }).toString()

    let hits: NominatimHit[]
    try {
      const response = await this.fetchImpl(url, {
        headers: { 'User-Agent': this.userAgent, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      if (!response.ok) {
        throw new GeocoderUnavailable(`Geocoder answered ${response.status}`)
      }
      hits = (await response.json()) as NominatimHit[]
    } catch (error) {
      if (error instanceof GeocoderUnavailable) {
        throw error
      }
      throw new GeocoderUnavailable(error instanceof Error ? error.message : undefined)
    }

    const hit =
      precision === 'area'
        ? hits.find((candidate) => AREA_TYPES.has(candidate.addresstype ?? ''))
        : hits[0]
    return toAddressMatch(hit, precision)
  }

  private remember(key: string, value: Place | AddressMatch | null) {
    this.cache.delete(key)
    this.cache.set(key, { at: this.now(), value })
    while (this.cache.size > this.cacheSize) {
      const oldestKey = this.cache.keys().next().value
      if (oldestKey === undefined) {
        break
      }
      this.cache.delete(oldestKey)
    }
  }

  private throttled<T>(job: () => Promise<T>, lane: Lane): Promise<T> {
    const laneLimit = lane === 'public' ? this.publicMaxQueue : this.maxQueue
    if (this.waiting[lane] >= laneLimit) {
      return Promise.reject(new GeocoderUnavailable('Geocoder queue is full'))
    }

    this.waiting[lane] += 1
    const run = this.tail.then(async () => {
      const waitMs = this.lastCallAt + this.minIntervalMs - this.now()
      if (waitMs > 0) {
        await this.sleep(waitMs)
      }
      this.lastCallAt = this.now()
      try {
        return await job()
      } finally {
        this.waiting[lane] -= 1
      }
    })
    this.tail = run.catch(() => undefined)

    return run
  }

  private async fetchPlace(query: string): Promise<Place | null> {
    const url = new URL(`${this.baseUrl}/search`)
    url.search = new URLSearchParams({
      q: query,
      format: 'jsonv2',
      limit: '1',
      countrycodes: 'id',
      'accept-language': 'id',
    }).toString()

    let hits: NominatimHit[]
    try {
      const response = await this.fetchImpl(url, {
        headers: { 'User-Agent': this.userAgent, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      if (!response.ok) {
        throw new GeocoderUnavailable(`Geocoder answered ${response.status}`)
      }
      hits = (await response.json()) as NominatimHit[]
    } catch (error) {
      if (error instanceof GeocoderUnavailable) {
        throw error
      }
      throw new GeocoderUnavailable(error instanceof Error ? error.message : undefined)
    }

    return toPlace(hits[0])
  }
}

function labelOf(hit: NominatimHit): string {
  const rawParts = (hit.display_name ?? hit.name ?? '').split(',')
  const trimmedParts = rawParts.map((part) => part.trim())
  const parts = trimmedParts.filter((part) => part && part.toLowerCase() !== 'indonesia')

  return (parts.slice(0, 2).join(', ') || hit.name || '').slice(0, MAX_PLACE_LABEL_LENGTH)
}

function radiusOf(hit: NominatimHit): number {
  const box = hit.boundingbox?.map(Number)
  if (!box || box.length !== 4 || box.some((value) => !Number.isFinite(value))) {
    return SEARCH_RADIUS_METERS
  }

  const [south, north, west, east] = box as [number, number, number, number]
  const halfDiagonal = haversineMeters({ lat: south, lng: west }, { lat: north, lng: east }) / 2

  return Math.round(Math.min(SEARCH_RADIUS_MAX, Math.max(SEARCH_RADIUS_METERS, halfDiagonal)))
}

function isValidCoordinate(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= MAX_LATITUDE &&
    Math.abs(lng) <= MAX_LONGITUDE
  )
}

function toPlace(hit: NominatimHit | undefined): Place | null {
  if (!hit) {
    return null
  }

  const lat = Number(hit.lat)
  const lng = Number(hit.lon)
  if (!isValidCoordinate(lat, lng)) {
    return null
  }

  const label = labelOf(hit)
  if (!label) {
    return null
  }

  return { label, lat, lng, radiusMeters: radiusOf(hit) }
}

export function toAddressMatch(
  hit: NominatimHit | undefined,
  precision: 'exact' | 'area' = 'exact',
): AddressMatch | null {
  if (!hit) {
    return null
  }

  const lat = Number(hit.lat)
  const lng = Number(hit.lon)
  if (!isValidCoordinate(lat, lng)) {
    return null
  }

  const address = hit.address ?? {}
  const firstMatch = (...keys: string[]) => {
    const values = keys.map((key) => address[key]?.trim())
    return values.find(Boolean) ?? ''
  }
  const kelurahan = firstMatch('village', 'suburb', 'neighbourhood')
  const kecamatan = firstMatch('municipality', 'city_district')
  const district = [...new Set([kelurahan, kecamatan].filter(Boolean))].join(', ')
  const city = firstMatch('city', 'county', 'regency', 'town')
    .replace(/^kota\s+/i, '')
    .slice(0, MAX_CITY_LENGTH)
  const label = (hit.display_name ?? '')
    .split(',')
    .slice(0, 3)
    .join(',')
    .trim()
    .slice(0, MAX_ADDRESS_LABEL_LENGTH)

  return {
    label,
    lat,
    lng,
    city,
    district: district.slice(0, MAX_DISTRICT_LENGTH),
    precision,
  }
}

export function geocoderFromEnv(env: NodeJS.ProcessEnv = process.env): Geocoder {
  if (env.GEOCODER === 'off' || env.NODE_ENV === 'test') {
    return new NoGeocoder()
  }
  const contact =
    env.GEOCODER_CONTACT?.trim() || env.BETTER_AUTH_URL?.trim() || 'https://github.com/kobo'
  return new NominatimGeocoder({
    baseUrl: env.GEOCODER_URL?.trim() || undefined,
    userAgent: `KoBo/1.0 (+${contact})`,
  })
}
