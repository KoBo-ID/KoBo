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

const num = (v: string | null): number | null => {
  if (v === null || v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export function parseSearchParams(params: URLSearchParams): SearchFilters {
  const lat = num(params.get('lat'))
  const lng = num(params.get('lng'))
  const geo = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
  const gender = params.get('gender') as GenderFilter | null
  const sort = params.get('sort') as SortKey | null
  const price = num(params.get('maxPrice'))
  const campus = (params.get('campus') ?? '').trim().slice(0, 100) || null
  const place = (params.get('place') ?? '').trim().slice(0, 80)
  const radius = num(params.get('r'))
  const regionRaw = params.get('region') ?? ''
  const region = /^\d{2}(\.\d{2}){0,2}$/.test(regionRaw) ? regionRaw : null
  return {
    q: (params.get('q') ?? '').trim().slice(0, 100),
    loc: geo || campus ? null : params.get('loc') || null,
    campus: geo ? null : campus,
    lat: geo ? lat : null,
    lng: geo ? lng : null,
    place: geo && place ? place : null,
    radius: geo && radius !== null ? Math.min(SEARCH_RADIUS_MAX, Math.max(SEARCH_RADIUS_MIN, Math.round(radius))) : null,
    region: geo || campus || params.get('loc') ? null : region,
    gender: gender && GENDER_FILTERS.includes(gender) ? gender : DEFAULT_FILTERS.gender,
    maxPrice: price === null ? PRICE_MAX : Math.min(PRICE_MAX, Math.max(PRICE_MIN, Math.round(price))),
    discountOnly: params.get('discount') === '1',
    surveyOnly: params.get('survey') === '1',
    sort: sort && SORT_KEYS.includes(sort) ? sort : DEFAULT_FILTERS.sort,
  }
}

export function serializeSearchParams(filters: SearchFilters): URLSearchParams {
  const p = new URLSearchParams()
  const q = filters.q.trim()
  if (q) p.set('q', q)
  if (filters.lat !== null && filters.lng !== null) {
    p.set('lat', String(filters.lat))
    p.set('lng', String(filters.lng))
    const place = filters.place?.trim()
    if (place) p.set('place', place)
    if (filters.radius !== null) p.set('r', String(filters.radius))
  } else if (filters.campus) {
    p.set('campus', filters.campus)
  } else if (filters.loc) {
    p.set('loc', filters.loc)
  } else if (filters.region) {
    p.set('region', filters.region)
  }
  if (filters.gender !== DEFAULT_FILTERS.gender) p.set('gender', filters.gender)
  if (filters.maxPrice < PRICE_MAX) p.set('maxPrice', String(filters.maxPrice))
  if (filters.discountOnly) p.set('discount', '1')
  if (filters.surveyOnly) p.set('survey', '1')
  if (filters.sort !== DEFAULT_FILTERS.sort) p.set('sort', filters.sort)
  return p
}
