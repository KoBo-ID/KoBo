import { haversineMeters } from '@kobo/shared/domain'
import { PRICE_MAX, SEARCH_LIMIT } from '@kobo/shared/search'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { caller, newStudent, prisma } from '../helpers.ts'

const KEMANGGISAN = { lat: -6.1993, lng: 106.7878 }
const BANDUNG = { lat: -6.8908, lng: 107.6127 }
const ONE_HOUR_MS = 3_600_000
const ONE_SECOND_MS = 1_000

beforeEach(() => resetDb(prisma))

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`)
  }

  return value
}

function omitKeys<T extends Record<string, unknown>, K extends keyof T>(
  record: T,
  keys: readonly K[],
): Omit<T, K> {
  const copy = { ...record }

  for (const key of keys) {
    delete copy[key]
  }

  return copy
}

describe('kos.search', () => {
  it('with no filters returns every kos from the same card query as kos.list', async () => {
    const [searchResults, listResults] = await Promise.all([
      caller.kos.search({}),
      caller.kos.list(),
    ])
    const searchIds = searchResults.map((kosCard) => kosCard.id)
    const listIds = listResults.map((kosCard) => kosCard.id)
    const first = listResults[0]
    const matchingSearchCard = requireValue(
      searchResults.find((kosCard) => kosCard.id === first.id),
      'matching search card',
    )
    const { distanceMeters, ...rest } = matchingSearchCard

    expect([...searchIds].sort()).toEqual([...listIds].sort())
    expect(distanceMeters).toBeNull()
    expect(rest).toEqual(first)
  })

  it('sorts by rating (best first, unrated last) by default', async () => {
    const unratedKos = await prisma.kos.findFirstOrThrow()
    await prisma.review.deleteMany({ where: { tenancy: { room: { kosId: unratedKos.id } } } })

    const results = await caller.kos.search({})
    const ratings = results.map((item) => item.rating ?? -1)
    const unratedCard = requireValue(
      results.find((item) => item.id === unratedKos.id),
      'unrated kos card',
    )
    const lastCard = requireValue(results.at(-1), 'last kos card')

    expect(ratings).toEqual([...ratings].sort((first, second) => second - first))
    expect(unratedCard.rating).toBeNull()
    expect(lastCard.rating).toBeNull()
  })

  it('sorts by cheapest price', async () => {
    const results = await caller.kos.search({ sort: 'price_asc' })
    const prices = results.map((item) => item.priceMonthlyStart ?? Infinity)
    expect(prices).toEqual([...prices].sort((first, second) => first - second))
  })

  it('sorts by distance to the reference point, nearest first', async () => {
    const results = await caller.kos.search({ sort: 'distance_asc', ...KEMANGGISAN })

    expect(results.length).toBeGreaterThan(1)
    const distances = results.map((item) => requireValue(item.distanceMeters, 'distanceMeters'))
    expect(distances).toEqual([...distances].sort((first, second) => first - second))
  })

  it('without a reference point, distance sort falls back to the nearest campus', async () => {
    const results = await caller.kos.search({ sort: 'distance_asc' })
    const distances = results.map((item) => item.nearestCampusMeters ?? Infinity)
    expect(distances).toEqual([...distances].sort((first, second) => first - second))
  })

  it('SQL haversine agrees with @kobo/shared haversineMeters within 1 m', async () => {
    for (const point of [KEMANGGISAN, BANDUNG]) {
      const results = await caller.kos.search({ ...point })
      expect(results.length).toBeGreaterThan(0)

      for (const kosCard of results) {
        const reportedDistance = requireValue(kosCard.distanceMeters, 'distanceMeters')
        const expectedDistance = haversineMeters(point, { lat: kosCard.lat, lng: kosCard.lng })
        expect(Math.abs(reportedDistance - expectedDistance)).toBeLessThanOrEqual(1)
      }
    }
  })

  it('restricts to 5 km around the reference point', async () => {
    const nearby = await caller.kos.search(KEMANGGISAN)
    expect(nearby.length).toBeGreaterThan(0)

    for (const kosCard of nearby) {
      expect(requireValue(kosCard.distanceMeters, 'distanceMeters')).toBeLessThanOrEqual(5000)
    }

    const allResults = await caller.kos.search({})
    const bandungResults = await caller.kos.search(BANDUNG)

    expect(nearby.length).toBeLessThan(allResults.length)
    expect(bandungResults.every((kosCard) => kosCard.city === 'Bandung')).toBe(true)
    expect(await caller.kos.search({ lat: 0, lng: 0 })).toEqual([])
  })

  it('filters by gender', async () => {
    const allResults = await caller.kos.search({})

    for (const gender of ['campur', 'putra', 'putri'] as const) {
      const filtered = await caller.kos.search({ gender })
      const matchingKos = allResults.filter((kosCard) => kosCard.gender === gender.toUpperCase())
      const expectedIds = matchingKos.map((kosCard) => kosCard.id)
      const filteredIds = filtered.map((kosCard) => kosCard.id)

      expect([...filteredIds].sort()).toEqual([...expectedIds].sort())
    }
  })

  it('maxPrice filters on the cheapest-room price, but PRICE_MAX means no filter', async () => {
    const allResults = await caller.kos.search({})
    const unsortedPrices = allResults.map((kosCard) =>
      requireValue(kosCard.priceMonthlyStart, 'priceMonthlyStart'),
    )
    const sortedPrices = [...unsortedPrices].sort((first, second) => first - second)
    const priceCap = sortedPrices[1]

    const cappedResults = await caller.kos.search({ maxPrice: priceCap })

    expect(
      cappedResults.every(
        (kosCard) => requireValue(kosCard.priceMonthlyStart, 'priceMonthlyStart') <= priceCap,
      ),
    ).toBe(true)
    expect(cappedResults.length).toBe(
      allResults.filter(
        (kosCard) => requireValue(kosCard.priceMonthlyStart, 'priceMonthlyStart') <= priceCap,
      ).length,
    )

    const target = allResults[0]
    await prisma.room.updateMany({
      where: { kosId: target.id },
      data: { priceMonthly: PRICE_MAX + 500_000 },
    })

    const unlimitedIds = (await caller.kos.search({})).map((kosCard) => kosCard.id)
    const maxPriceIds = (await caller.kos.search({ maxPrice: PRICE_MAX })).map(
      (kosCard) => kosCard.id,
    )
    const belowMaxPriceIds = (await caller.kos.search({ maxPrice: PRICE_MAX - 100_000 })).map(
      (kosCard) => kosCard.id,
    )

    expect(unlimitedIds).toContain(target.id)
    expect(maxPriceIds).toContain(target.id)
    expect(belowMaxPriceIds).not.toContain(target.id)
  })

  it('discountOnly keeps kos with a student discount', async () => {
    const allResults = await caller.kos.search({})

    const discounted = await caller.kos.search({ discountOnly: true })

    expect(discounted.length).toBe(
      allResults.filter((kosCard) => kosCard.studentDiscountAmount > 0).length,
    )
    expect(discounted.every((kosCard) => kosCard.studentDiscountAmount > 0)).toBe(true)
  })

  it('surveyOnly keeps kos with a vacant room', async () => {
    const allResults = await caller.kos.search({})
    const fullKos = requireValue(
      allResults.find((kosCard) => kosCard.availableRooms > 0),
      'kos with available rooms',
    )
    const user = await prisma.user.findFirstOrThrow()
    const vacantRooms = await prisma.room.findMany({
      where: { kosId: fullKos.id, tenancies: { none: { status: { in: ['ACTIVE', 'PENDING'] } } } },
    })
    await prisma.tenancy.createMany({
      data: vacantRooms.map((room) => ({
        roomId: room.id,
        userId: user.id,
        status: 'ACTIVE' as const,
        startDate: new Date(),
        durationMonths: 6,
      })),
    })

    const surveyable = await caller.kos.search({ surveyOnly: true })

    expect(surveyable.every((kosCard) => kosCard.availableRooms > 0)).toBe(true)
    expect(surveyable.map((kosCard) => kosCard.id)).not.toContain(fullKos.id)
    expect(surveyable.length).toBe(
      allResults.filter((kosCard) => kosCard.id !== fullKos.id && kosCard.availableRooms > 0)
        .length,
    )
  })

  it('surveyOnly excludes a kos whose bookable rooms all have live offers', async () => {
    const initialResults = await caller.kos.search({})
    const target = requireValue(
      initialResults.find((kosCard) => kosCard.availableRooms > 0),
      'kos with available rooms',
    )
    const detail = await caller.kos.detail({ id: target.id })
    const rooms = detail.rooms.filter(
      (room) => room.status === 'vacant' && !room.reservedForWaitlist,
    )
    expect(rooms).toHaveLength(target.availableRooms)

    for (const room of rooms) {
      const student = await newStudent()
      await prisma.waitlistEntry.create({
        data: {
          kosId: target.id,
          userId: student.id,
          status: 'OFFERED',
          offeredRoomId: room.id,
          offerExpiresAt: new Date(Date.now() + ONE_HOUR_MS),
        },
      })
    }

    const surveyIdsWhileOffered = (await caller.kos.search({ surveyOnly: true })).map(
      (kosCard) => kosCard.id,
    )
    const allWhileOffered = await caller.kos.search({})

    expect(surveyIdsWhileOffered).not.toContain(target.id)
    expect(allWhileOffered.find((kosCard) => kosCard.id === target.id)?.availableRooms).toBe(0)

    await prisma.waitlistEntry.updateMany({
      where: { kosId: target.id, status: 'OFFERED' },
      data: { offerExpiresAt: new Date(Date.now() - ONE_SECOND_MS) },
    })
    const surveyIdsAfterExpiry = (await caller.kos.search({ surveyOnly: true })).map(
      (kosCard) => kosCard.id,
    )

    expect(surveyIdsAfterExpiry).toContain(target.id)
  })

  it('q is a location match: district, city and address, case-insensitively', async () => {
    const kos = await prisma.kos.findFirstOrThrow({ orderBy: { createdAt: 'asc' } })
    const searchIds = async (query: string) => {
      const results = await caller.kos.search({ q: query })
      return results.map((item) => item.id)
    }

    expect(await searchIds(kos.district.toLowerCase())).toContain(kos.id)
    expect(await searchIds(kos.city.toUpperCase())).toContain(kos.id)
    expect(await searchIds(kos.address.slice(4, 18))).toContain(kos.id)
    expect(await searchIds('zzz-tidak-ada')).toEqual([])
  })

  it('q does not match a kos name or its amenities (the search box is location-only)', async () => {
    const kos = await prisma.kos.findFirstOrThrow({ orderBy: { createdAt: 'asc' } })
    const locationText = `${kos.address} ${kos.district} ${kos.city}`.toLowerCase()
    const searchIds = async (query: string) => {
      const results = await caller.kos.search({ q: query })
      return results.map((item) => item.id)
    }

    const nameWords = kos.name.split(' ')
    const nameOnlyWord = nameWords.find(
      (word) => word.length > 4 && !locationText.includes(word.toLowerCase()),
    )

    if (nameOnlyWord) {
      expect(await searchIds(nameOnlyWord)).not.toContain(kos.id)
    }

    const allAmenities = [...kos.privateAmenities, ...kos.sharedAmenities]
    const nonLocationAmenity = allAmenities.find(
      (amenityName) => !locationText.includes(amenityName.toLowerCase()),
    )

    expect(nonLocationAmenity).toBeDefined()
    expect(
      await searchIds(requireValue(nonLocationAmenity, 'non-location amenity')),
    ).not.toContain(kos.id)
  })

  it('radius widens a point search beyond the default 5 km', async () => {
    const nearby = await caller.kos.search({ lat: -6.1993, lng: 106.7878 })
    const wide = await caller.kos.search({ lat: -6.1993, lng: 106.7878, radius: 100_000 })
    const tiny = await caller.kos.search({ lat: -6.1993, lng: 106.7878, radius: 1000 })

    expect(wide.length).toBeGreaterThanOrEqual(nearby.length)
    expect(wide.every((kosCard) => (kosCard.distanceMeters ?? Infinity) <= 100_000)).toBe(true)
    expect(nearby.every((kosCard) => (kosCard.distanceMeters ?? Infinity) <= 5000)).toBe(true)
    expect(tiny.every((kosCard) => (kosCard.distanceMeters ?? Infinity) <= 1000)).toBe(true)
  })

  it('treats LIKE wildcards in q literally', async () => {
    expect(await caller.kos.search({ q: '%' })).toEqual([])
    expect(await caller.kos.search({ q: '_' })).toEqual([])
  })

  it('combines filters with AND', async () => {
    const results = await caller.kos.search({
      ...KEMANGGISAN,
      gender: 'campur',
      discountOnly: true,
      sort: 'price_asc',
    })

    for (const kosCard of results) {
      expect(kosCard.gender).toBe('CAMPUR')
      expect(kosCard.studentDiscountAmount).toBeGreaterThan(0)
      expect(requireValue(kosCard.distanceMeters, 'distanceMeters')).toBeLessThanOrEqual(5000)
    }
  })

  it('caps the result at SEARCH_LIMIT (200)', async () => {
    const sourceKos = await prisma.kos.findFirstOrThrow()
    const baseKos = omitKeys(sourceKos, ['id', 'slug', 'createdAt', 'updatedAt', 'facilities'])
    await prisma.kos.createMany({
      data: Array.from({ length: SEARCH_LIMIT + 5 }, (_, index) => ({
        ...baseKos,
        name: `Kos Massal ${index}`,
        slug: `kos-massal-${index}`,
      })),
    })

    expect(await caller.kos.search({})).toHaveLength(SEARCH_LIMIT)
  })

  it('validates input', async () => {
    await expect(caller.kos.search({ lat: -6.2 })).rejects.toThrow()
    await expect(caller.kos.search({ lat: 120, lng: 0 })).rejects.toThrow()
    await expect(caller.kos.search({ sort: 'newest' as never })).rejects.toThrow()
  })
})
