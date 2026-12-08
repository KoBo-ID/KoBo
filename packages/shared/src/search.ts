export const PRICE_MIN = 800_000
export const PRICE_MAX = 3_500_000
export const PRICE_STEP = 100_000
export const SEARCH_RADIUS_METERS = 5000
export const SEARCH_RADIUS_MIN = 1000
export const SEARCH_RADIUS_MAX = 100_000
export const SEARCH_LIMIT = 200

export const GENDER_FILTERS = ['all', 'campur', 'putra', 'putri'] as const
export const SORT_KEYS = ['rating', 'price_asc', 'distance_asc'] as const
export type GenderFilter = (typeof GENDER_FILTERS)[number]
export type SortKey = (typeof SORT_KEYS)[number]

export interface SearchFilters {
  q: string
  loc: string | null
  campus: string | null
  lat: number | null
  lng: number | null
  place: string | null
  radius: number | null
  region: string | null
  gender: GenderFilter
  maxPrice: number
  discountOnly: boolean
  surveyOnly: boolean
  sort: SortKey
}

export const DEFAULT_FILTERS: SearchFilters = {
  q: '',
  loc: null,
  campus: null,
  lat: null,
  lng: null,
  place: null,
  radius: null,
  region: null,
  gender: 'all',
  maxPrice: PRICE_MAX,
  discountOnly: false,
  surveyOnly: false,
  sort: 'rating',
}

const MAX_QUERY_LENGTH = 100
const MAX_CAMPUS_LENGTH = 100
const MAX_PLACE_LENGTH = 80
const MAX_LAT_DEGREES = 90
const MAX_LNG_DEGREES = 180
const REGION_CODE_PATTERN = /^\d{2}(\.\d{2}){0,2}$/

const toNumber = (value: string | null): number | null => {
  if (value === null || value.trim() === '') {
    return null
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const clampRadius = (radius: number) => {
  return Math.min(SEARCH_RADIUS_MAX, Math.max(SEARCH_RADIUS_MIN, Math.round(radius)))
}

const clampPrice = (price: number) => Math.min(PRICE_MAX, Math.max(PRICE_MIN, Math.round(price)))

export function parseSearchParams(params: URLSearchParams): SearchFilters {
  const lat = toNumber(params.get('lat'))
  const lng = toNumber(params.get('lng'))
  const hasGeo =
    lat !== null &&
    lng !== null &&
    Math.abs(lat) <= MAX_LAT_DEGREES &&
    Math.abs(lng) <= MAX_LNG_DEGREES
  const gender = params.get('gender') as GenderFilter | null
  const sort = params.get('sort') as SortKey | null
  const price = toNumber(params.get('maxPrice'))
  const campus = (params.get('campus') ?? '').trim().slice(0, MAX_CAMPUS_LENGTH) || null
  const place = (params.get('place') ?? '').trim().slice(0, MAX_PLACE_LENGTH)
  const radius = toNumber(params.get('r'))
  const regionRaw = params.get('region') ?? ''
  const region = REGION_CODE_PATTERN.test(regionRaw) ? regionRaw : null
  return {
    q: (params.get('q') ?? '').trim().slice(0, MAX_QUERY_LENGTH),
    loc: hasGeo || campus ? null : params.get('loc') || null,
    campus: hasGeo ? null : campus,
    lat: hasGeo ? lat : null,
    lng: hasGeo ? lng : null,
    place: hasGeo && place ? place : null,
    radius: hasGeo && radius !== null ? clampRadius(radius) : null,
    region: hasGeo || campus || params.get('loc') ? null : region,
    gender: gender && GENDER_FILTERS.includes(gender) ? gender : DEFAULT_FILTERS.gender,
    maxPrice: price === null ? PRICE_MAX : clampPrice(price),
    discountOnly: params.get('discount') === '1',
    surveyOnly: params.get('survey') === '1',
    sort: sort && SORT_KEYS.includes(sort) ? sort : DEFAULT_FILTERS.sort,
  }
}

export function serializeSearchParams(filters: SearchFilters): URLSearchParams {
  const params = new URLSearchParams()
  const query = filters.q.trim()
  if (query) {
    params.set('q', query)
  }

  if (filters.lat !== null && filters.lng !== null) {
    params.set('lat', String(filters.lat))
    params.set('lng', String(filters.lng))
    const place = filters.place?.trim()
    if (place) {
      params.set('place', place)
    }
    if (filters.radius !== null) {
      params.set('r', String(filters.radius))
    }
  } else if (filters.campus) {
    params.set('campus', filters.campus)
  } else if (filters.loc) {
    params.set('loc', filters.loc)
  } else if (filters.region) {
    params.set('region', filters.region)
  }

  if (filters.gender !== DEFAULT_FILTERS.gender) {
    params.set('gender', filters.gender)
  }
  if (filters.maxPrice < PRICE_MAX) {
    params.set('maxPrice', String(filters.maxPrice))
  }
  if (filters.discountOnly) {
    params.set('discount', '1')
  }
  if (filters.surveyOnly) {
    params.set('survey', '1')
  }
  if (filters.sort !== DEFAULT_FILTERS.sort) {
    params.set('sort', filters.sort)
  }
  return params
}
