import { describe, expect, it } from 'vitest'

import { GeocoderUnavailable, NominatimGeocoder } from '../../src/geocode.ts'
import { createFakeStorage } from '../../src/storage.ts'
import { appRouter } from '../../src/trpc/router.ts'
import { createCallerFactory } from '../../src/trpc/trpc.ts'
import { auth, paymentService, prisma } from '../helpers.ts'

const INITIAL_CLOCK_MS = 1_000_000
const TWO_HOURS_MS = 2 * 60 * 60 * 1000

const BANTEN = {
  lat: '-6.4',
  lon: '106.0',
  display_name: 'Banten, Indonesia',
  boundingbox: ['-7.0', '-5.8', '105.1', '106.8'],
}

const SERPONG = {
  lat: '-6.3',
  lon: '106.67',
  display_name: 'Serpong, Tangerang Selatan, Banten, Indonesia',
  boundingbox: ['-6.33', '-6.27', '106.64', '106.7'],
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`)
  }

  return value
}

function createGeocoderHarness(
  responses: unknown[][],
  overrides: { status?: number; fail?: boolean } = {},
) {
  let clockMs = INITIAL_CLOCK_MS
  const calls: URL[] = []
  const headers: unknown[] = []
  const sleeps: number[] = []

  const fetchImpl = (async (url: URL, init?: RequestInit) => {
    calls.push(url)
    headers.push(init?.headers)

    if (overrides.fail) {
      throw new Error('network down')
    }

    const responseIndex = Math.min(calls.length - 1, responses.length - 1)
    return new Response(JSON.stringify(responses[responseIndex]), {
      status: overrides.status ?? 200,
    })
  }) as unknown as typeof fetch

  const geocoder = new NominatimGeocoder({
    userAgent: 'KoBo/test',
    fetchImpl,
    now: () => clockMs,
    sleep: async (delayMs) => {
      sleeps.push(delayMs)
      clockMs += delayMs
    },
  })

  return {
    geocoder,
    calls,
    headers,
    sleeps,
    advance: (advanceMs: number) => {
      clockMs += advanceMs
    },
  }
}

describe('NominatimGeocoder', () => {
  it(
    'turns free text into a labelled point and asks only for Indonesia, one result, in Indonesian',
    async () => {
    const geocoderHarness = createGeocoderHarness([[SERPONG]])

    const place = await geocoderHarness.geocoder.search('serpong')

    expect(place).toMatchObject({
      label: 'Serpong, Tangerang Selatan',
      lat: -6.3,
      lng: 106.67,
    })
    const params = requireValue(geocoderHarness.calls[0], 'first call URL').searchParams
    expect([
      params.get('q'),
      params.get('countrycodes'),
      params.get('limit'),
      params.get('format'),
      params.get('accept-language'),
    ]).toEqual(['serpong', 'id', '1', 'jsonv2', 'id'])
    expect((geocoderHarness.headers[0] as Record<string, string>)['User-Agent']).toBe('KoBo/test')
  })

  it(
    'widens the radius with the place: a district keeps the default, a province gets most of its width',
    async () => {
    const district = requireValue(
      await createGeocoderHarness([[SERPONG]]).geocoder.search('serpong'),
      'district result',
    )
    const province = requireValue(
      await createGeocoderHarness([[BANTEN]]).geocoder.search('banten'),
      'province result',
    )

    expect(district.radiusMeters).toBe(5000)
    expect(province.radiusMeters).toBeGreaterThan(60_000)
    expect(province.radiusMeters).toBeLessThanOrEqual(100_000)
    expect(province.label).toBe('Banten')
  })

  it('answers a repeated query from cache, ignoring case and spacing', async () => {
    const geocoderHarness = createGeocoderHarness([[BANTEN]])

    await geocoderHarness.geocoder.search('Banten')
    await geocoderHarness.geocoder.search('  banten ')
    await geocoderHarness.geocoder.search('BANTEN')

    expect(geocoderHarness.calls).toHaveLength(1)
  })

  it('shares one upstream call between simultaneous identical queries', async () => {
    const geocoderHarness = createGeocoderHarness([[BANTEN]])

    await Promise.all([
      geocoderHarness.geocoder.search('banten'),
      geocoderHarness.geocoder.search('banten'),
    ])

    expect(geocoderHarness.calls).toHaveLength(1)
  })

  it('spaces different queries at least a second apart', async () => {
    const geocoderHarness = createGeocoderHarness([[BANTEN], [SERPONG]])

    await geocoderHarness.geocoder.search('banten')
    await geocoderHarness.geocoder.search('serpong')

    expect(geocoderHarness.calls).toHaveLength(2)
    expect(geocoderHarness.sleeps.length).toBeGreaterThan(0)
    expect(Math.max(...geocoderHarness.sleeps)).toBeGreaterThanOrEqual(1000)
  })

  it('caches a miss for a while, then asks again', async () => {
    const geocoderHarness = createGeocoderHarness([[], [BANTEN]])

    expect(await geocoderHarness.geocoder.search('zzzz')).toBeNull()
    expect(await geocoderHarness.geocoder.search('zzzz')).toBeNull()
    expect(geocoderHarness.calls).toHaveLength(1)

    geocoderHarness.advance(TWO_HOURS_MS)

    expect(await geocoderHarness.geocoder.search('zzzz')).not.toBeNull()
    expect(geocoderHarness.calls).toHaveLength(2)
  })

  it('reports an outage instead of caching it', async () => {
    const outageHarness = createGeocoderHarness([[]], { fail: true })
    const rateLimitedHarness = createGeocoderHarness([[]], { status: 429 })

    await expect(outageHarness.geocoder.search('banten')).rejects.toBeInstanceOf(
      GeocoderUnavailable,
    )
    await expect(rateLimitedHarness.geocoder.search('banten')).rejects.toBeInstanceOf(
      GeocoderUnavailable,
    )
    await expect(rateLimitedHarness.geocoder.search('banten')).rejects.toBeInstanceOf(
      GeocoderUnavailable,
    )
    expect(rateLimitedHarness.calls).toHaveLength(2)
  })
})

describe('NominatimGeocoder.resolveAddress', () => {
  const JAKARTA = {
    lat: '-6.2008',
    lon: '106.7861',
    display_name: 'Jalan KH Syahdan 28, Kemanggisan, Palmerah, Jakarta Barat, Indonesia',
    address: {
      road: 'Jalan KH Syahdan',
      suburb: 'Kemanggisan',
      city_district: 'Palmerah',
      city: 'Kota Jakarta Barat',
      state: 'Daerah Khusus Ibukota Jakarta',
    },
  }

  it('returns the point with city and kecamatan, asking for address details', async () => {
    const geocoderHarness = createGeocoderHarness([[JAKARTA]])

    const match = await geocoderHarness.geocoder.resolveAddress('Jl. KH Syahdan 28')

    expect(match).toMatchObject({
      lat: -6.2008,
      lng: 106.7861,
      city: 'Jakarta Barat',
      district: 'Kemanggisan, Palmerah',
      precision: 'exact',
    })
    const firstCall = requireValue(geocoderHarness.calls[0], 'first call URL')
    expect(firstCall.searchParams.get('addressdetails')).toBe('1')
  })

  it(
    'leaves city and district empty when the provider does not know them, and caches the answer',
    async () => {
    const geocoderHarness = createGeocoderHarness([
      [{ lat: '-6.3', lon: '106.6', display_name: 'Somewhere', address: {} }],
    ])

    const match = await geocoderHarness.geocoder.resolveAddress('somewhere far')
    await geocoderHarness.geocoder.resolveAddress('Somewhere  FAR')

    expect(match).toMatchObject({ city: '', district: '' })
    expect(geocoderHarness.calls).toHaveLength(1)
  })

  it(
    'falls back from a cluster nobody mapped to the kelurahan, and says the point is an area',
    async () => {
    const CHURCH = {
      lat: '-6.25',
      lon: '106.62',
      display_name: 'Gereja X, Gading Serpong',
      addresstype: 'amenity',
      address: { village: 'Pakulonan Barat' },
    }
    const VILLAGE = {
      lat: '-6.2412',
      lon: '106.6205',
      display_name: 'Pakulonan Barat, Kelapa Dua, Kabupaten Tangerang, Banten',
      addresstype: 'village',
      address: {
        village: 'Pakulonan Barat',
        municipality: 'Kelapa Dua',
        county: 'Kabupaten Tangerang',
        suburb: 'Gading Serpong',
      },
    }
    const geocoderHarness = createGeocoderHarness([[], [CHURCH], [VILLAGE]])

    const match = await geocoderHarness.geocoder.resolveAddress(
      'Cluster Fluorite Blok FB No.27 Summarecon Serpong, Kelurahan Pakulonan Barat, Kecamatan Kelapa Dua, Tangerang',
    )

    expect(match).toMatchObject({
      precision: 'area',
      city: 'Kabupaten Tangerang',
      district: 'Pakulonan Barat, Kelapa Dua',
      lat: -6.2412,
    })
    const firstCall = requireValue(geocoderHarness.calls[0], 'first call URL')
    expect(firstCall.searchParams.get('q')).toBe(
      'Cluster Fluorite Summarecon Serpong, Pakulonan Barat, Kelapa Dua, Tangerang',
    )
    expect(geocoderHarness.calls).toHaveLength(3)
  })

  it('returns null for an unknown address', async () => {
    expect(await createGeocoderHarness([[]]).geocoder.resolveAddress('zzzz qqqq')).toBeNull()
  })
})

describe('place.search', () => {
  function createCallerWithGeocoder(geocoder: { search: (query: string) => Promise<unknown> }) {
    return createCallerFactory(appRouter)({
      prisma,
      auth,
      storage: createFakeStorage(),
      paymentService,
      geocoder: geocoder as never,
      headers: new Headers(),
      resHeaders: new Headers(),
      getSession: async () => null,
    })
  }

  it('returns the geocoder place, or null when unknown', async () => {
    const place = { label: 'Banten', lat: -6.4, lng: 106, radiusMeters: 80_000 }
    expect(
      await createCallerWithGeocoder({ search: async () => place }).place.search({ q: 'banten' }),
    ).toEqual(place)
    expect(
      await createCallerWithGeocoder({ search: async () => null }).place.search({ q: 'zzzz' }),
    ).toBeNull()
  })

  it('turns a provider outage into a clear Indonesian error', async () => {
    const failingCaller = createCallerWithGeocoder({
      search: async () => {
        throw new GeocoderUnavailable()
      },
    })

    await expect(failingCaller.place.search({ q: 'banten' })).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: expect.stringContaining('Pencarian lokasi'),
    })
  })

  it('rejects an empty or one-letter query', async () => {
    await expect(
      createCallerWithGeocoder({ search: async () => null }).place.search({ q: 'b' }),
    ).rejects.toBeDefined()
  })
})
