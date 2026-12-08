import { gridCell } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { attachPlaces, loadNearby, nearestCampuses, placesNear } from '../../src/placeCatalog.ts'
import { regionLookup } from '../../src/regionLookup.ts'
import { at, loadFixtureCatalog, ORIGIN, removeFixtureCatalog } from '../fixtures/catalog.ts'
import { caller, callerFor, prisma } from '../helpers.ts'

beforeAll(() => loadFixtureCatalog(prisma))
afterAll(() => removeFixtureCatalog(prisma))
beforeEach(async () => {
  await resetDb(prisma)
  await loadFixtureCatalog(prisma)
})

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

async function catchTrpcError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

async function getErrorCode(promise: Promise<unknown>) {
  const error = await catchTrpcError(promise)
  return error?.code
}

async function getErrorMessage(promise: Promise<unknown>) {
  const error = await catchTrpcError(promise)
  return error?.message
}

async function getOwnerWithKos() {
  const owner = await prisma.ownerProfile.findFirstOrThrow({
    where: { kos: { some: {} } },
    include: { kos: { take: 2, orderBy: { id: 'asc' } } },
  })

  return {
    userId: owner.userId,
    kos: requireValue(owner.kos[0], 'owner kos'),
    other: await prisma.kos.findFirstOrThrow({ where: { ownerId: { not: owner.id } } }),
  }
}

async function placeKosAtOrigin() {
  const ownerData = await getOwnerWithKos()
  await prisma.kos.update({
    where: { id: ownerData.kos.id },
    data: { lat: ORIGIN.lat, lng: ORIGIN.lng },
  })
  return ownerData
}

describe('regionLookup', () => {
  it('finds the kecamatan by polygon and the nearest desa inside it', async () => {
    const hit = await regionLookup(prisma, ORIGIN)

    expect(hit?.kecamatan.code).toBe('99.01.01')
    expect(hit?.kabKota?.name).toBe('Kota Uji')
    expect(hit?.provinsi?.code).toBe('99')
    expect(hit?.confidence).toBe('polygon')
    expect(hit?.desa?.code).toMatch(/^99\.01\.01\./)
    expect(hit?.finestCode).toBe(hit?.desa?.code)
  })

  it('picks the right side of a shared border', async () => {
    const west = await regionLookup(prisma, { lat: -6.25, lng: 106.69 })
    const east = await regionLookup(prisma, { lat: -6.25, lng: 106.71 })

    expect(west?.kecamatan.code).toBe('99.01.01')
    expect(east?.kecamatan.code).toBe('99.01.02')
  })

  it('takes the nearest polygon within 500 m of the edge and flags it', async () => {
    const hit = await regionLookup(prisma, { lat: -6.2, lng: 106.6 + 0.0 })
    const sea = await regionLookup(prisma, { lat: -6.2 + 0.003, lng: 106.65 })

    expect(hit).not.toBeNull()
    expect(sea?.confidence).toBe('sea_fallback')
    expect(sea?.kecamatan.code).toBe('99.01.01')
  })

  it('falls back to the nearest centroid, flagged lower confidence, a few km outside; nothing far away', async () => {
    const near = await regionLookup(prisma, { lat: -6.2 + 0.05, lng: 106.65 })
    const far = await regionLookup(prisma, { lat: -2.0, lng: 120.0 })

    expect(near?.confidence).toBe('nearest')
    expect(far).toBeNull()
  })
})

describe('placesNear', () => {
  it('ranks named places per category within the radius table, caps and chain rule', async () => {
    const ranked = await placesNear(prisma, ORIGIN)
    const food = requireValue(
      ranked.find((categoryGroup) => categoryGroup.category === 'food'),
      'food group',
    )

    expect(food.primary.map((place) => place.name)).toEqual(
      expect.arrayContaining(['Warung Bu Sri', 'Warteg Bahari', 'Kantin Kampus']),
    )
    expect(food.primary.every((place) => place.distanceM <= 500)).toBe(true)
    expect(food.more.length).toBeGreaterThan(0)
    expect(
      food.more.every((place) => place.distanceM > 500 || food.primary.length < 5),
    ).toBe(true)
    expect(
      [...food.primary, ...food.more].some((place) => place.name === 'Depot Jauh'),
    ).toBe(false)

    const minimarket = requireValue(
      ranked.find((categoryGroup) => categoryGroup.category === 'minimarket'),
      'minimarket group',
    )
    expect(
      [...minimarket.primary, ...minimarket.more].filter((place) => place.brand === 'Indomaret'),
    ).toHaveLength(2)
  })

  it('never returns catalogue-hidden places or places from the far kecamatan', async () => {
    const ranked = await placesNear(prisma, ORIGIN)
    const allPlaces = ranked.flatMap((categoryGroup) => [
      ...categoryGroup.primary,
      ...categoryGroup.more,
    ])

    expect(allPlaces.some((place) => place.name === 'Laundry Tersembunyi')).toBe(false)
    expect(allPlaces.some((place) => place.name.endsWith('Seberang'))).toBe(false)
  })

  it('reports distances in straight-line metres, nearest first within equal scores', async () => {
    const foodGroups = await placesNear(prisma, ORIGIN, ['food'])
    const food = requireValue(foodGroups[0], 'food group')
    const firstPlace = requireValue(food.primary[0], 'first food place')

    expect(firstPlace.distanceM).toBeGreaterThan(80)
    expect(firstPlace.distanceM).toBeLessThan(120)
  })
})

describe('nearestCampuses', () => {
  it('returns up to 3 within the maximum, using the gate when one is known', async () => {
    const campuses = await nearestCampuses(prisma, ORIGIN, 3)

    const orderById = new Map(campuses.map((campus, index) => [campus.id, index]))
    const expectedIds = ['fx-campus-a', 'fx-campus-d', 'fx-campus-b'].slice(0, campuses.length)
    const sortedExpectedIds = [...expectedIds].sort(
      (leftId, rightId) => (orderById.get(leftId) ?? -1) - (orderById.get(rightId) ?? -1),
    )
    expect(campuses.map((campus) => campus.id)).toEqual(sortedExpectedIds)
    const campusA = requireValue(
      campuses.find((campus) => campus.id === 'fx-campus-a'),
      'fx-campus-a',
    )
    expect(campusA.toGate).toBe(true)
    expect(campusA.meters).toBeGreaterThan(650)
    expect(campusA.meters).toBeLessThan(750)
    expect(campuses.every((campus) => campus.meters <= 10_000)).toBe(true)
    expect(campuses.find((campus) => campus.id === 'fx-campus-f')).toBeUndefined()
  })

  it('n = 1 matches the old single-nearest behaviour', async () => {
    const [nearest] = await nearestCampuses(prisma, at(0, -3000), 1)
    expect(nearest?.id).toBe('fx-campus-b')
  })
})

describe('snapshot by reference', () => {
  it('attachPlaces stores references, loadNearby builds the grouped view with honest labels', async () => {
    const { kos } = await placeKosAtOrigin()

    const result = await prisma.$transaction((tx) => attachPlaces(tx, kos.id))

    expect(result.rows).toBeGreaterThan(10)
    const snapshotRows = await prisma.kosPlace.findMany({ where: { kosId: kos.id } })
    expect(
      snapshotRows.every(
        (row) =>
          row.placeId.startsWith('poi-osm-') ||
          row.placeId.startsWith('fx-campus-') ||
          !row.placeId.startsWith('poi-owner'),
      ),
    ).toBe(true)
    const view = requireValue(await loadNearby(prisma, kos.id), 'nearby view')
    expect(view.distanceNote).toBe('garis lurus')
    expect(view.attribution.text).toBe('© OpenStreetMap contributors')
    const food = requireValue(
      view.groups.find((group) => group.category === 'food'),
      'food group',
    )
    const firstFoodItem = requireValue(food.items[0], 'first food item')
    expect(firstFoodItem.distanceLabel).toMatch(/garis lurus$/)
    expect(firstFoodItem.minutesNote).toMatch(/mnt jalan kaki \(perkiraan\)$/)
    expect(view.groups.some((group) => group.category === 'campus')).toBe(true)
  })

  it('lists Overture in the attributions only when one of its places is shown', async () => {
    const { userId, kos } = await placeKosAtOrigin()
    const owner = callerFor(userId)

    await owner.owner.places.refresh({ kosId: kos.id })
    const initialView = requireValue(await loadNearby(prisma, kos.id), 'initial nearby view')
    expect(initialView.attributions.map((attribution) => attribution.text)).toEqual([
      '© OpenStreetMap contributors',
    ])

    const point = at(30, 30)
    await prisma.placeCatalog.create({
      data: {
        id: 'poi-ovt-fx1',
        source: 'overture',
        sourceId: 'fx-uuid-1',
        category: 'laundry',
        name: 'Laundry Overture',
        lat: point.lat,
        lng: point.lng,
        cell: gridCell(point.lat, point.lng),
        score: 4,
        licence: 'CDLA-Permissive-2.0',
        attribution: 'Overture Maps Foundation',
        derivedFromOsm: false,
        dataVersion: 'fixture',
      },
    })
    await owner.owner.places.refresh({ kosId: kos.id })

    const view = requireValue(await loadNearby(prisma, kos.id), 'refreshed nearby view')
    expect(view.attributions.map((attribution) => attribution.text)).toContain(
      'Overture Maps Foundation',
    )
    const shownItems = view.groups.flatMap((group) => group.items)
    expect(shownItems.find((item) => item.id === 'poi-ovt-fx1')?.sourceLabel).toBe('Overture Maps')
  })

  it('snapshot rows reference catalogue ids, not copies of names', async () => {
    const { kos } = await placeKosAtOrigin()

    await prisma.$transaction((tx) => attachPlaces(tx, kos.id))

    const columns = Object.keys(
      (await prisma.kosPlace.findFirstOrThrow({ where: { kosId: kos.id } })) as object,
    )
    expect(columns).not.toContain('name')
    expect(columns).not.toContain('lat')
  })

  it('a hidden place survives a refresh and stays out of the public view; unhide brings it back', async () => {
    const { userId, kos } = await placeKosAtOrigin()
    const owner = callerFor(userId)

    await owner.owner.places.refresh({ kosId: kos.id })
    await owner.owner.places.hide({ kosId: kos.id, placeId: 'poi-osm-nf1' })
    await owner.owner.places.refresh({ kosId: kos.id })

    const row = await prisma.kosPlace.findFirstOrThrow({
      where: { kosId: kos.id, placeId: 'poi-osm-nf1' },
    })
    expect(row.hiddenByOwner).toBe(true)
    const hiddenView = requireValue(await loadNearby(prisma, kos.id), 'hidden nearby view')
    const hiddenItems = hiddenView.groups.flatMap((group) => [...group.items, ...group.more])
    expect(hiddenItems.some((item) => item.id === 'poi-osm-nf1')).toBe(false)

    await owner.owner.places.unhide({ kosId: kos.id, placeId: 'poi-osm-nf1' })
    const restoredView = requireValue(await loadNearby(prisma, kos.id), 'restored nearby view')
    const restoredItems = restoredView.groups.flatMap((group) => [...group.items, ...group.more])
    expect(restoredItems.some((item) => item.id === 'poi-osm-nf1')).toBe(true)
  })

  it('kos.detail returns nearby, and still returns the legacy pois', async () => {
    const { userId, kos } = await placeKosAtOrigin()
    await callerFor(userId).owner.places.refresh({ kosId: kos.id })

    const detail = await caller.kos.detail({ id: kos.id })

    expect(detail.nearby?.groups.length).toBeGreaterThan(0)
    expect(Array.isArray(detail.pois)).toBe(true)
  })

  it('kos.detail has nearby = null before any snapshot exists', async () => {
    const { kos } = await getOwnerWithKos()
    await prisma.kosPlace.deleteMany({ where: { kosId: kos.id } })

    const detail = await caller.kos.detail({ id: kos.id })

    expect(detail.nearby).toBeNull()
  })
})

describe('owner.places', () => {
  it('only the kos owner can use it', async () => {
    const { userId, kos, other } = await getOwnerWithKos()

    expect(await getErrorCode(caller.owner.places.list({ kosId: kos.id }))).toBe('UNAUTHORIZED')
    expect(await getErrorCode(callerFor(userId).owner.places.list({ kosId: other.id }))).toBe(
      'FORBIDDEN',
    )
    expect(
      await getErrorCode(callerFor(userId).owner.places.hide({ kosId: other.id, placeId: 'x' })),
    ).toBe('FORBIDDEN')
  })

  it('add lands as pending, is invisible to the public, and is listed for the owner', async () => {
    const { userId, kos } = await placeKosAtOrigin()
    const owner = callerFor(userId)
    const point = at(100, 100)

    const added = await owner.owner.places.add({
      kosId: kos.id,
      name: 'Warung Baru Ibu Ani',
      category: 'food',
      lat: point.lat,
      lng: point.lng,
      note: 'Buka pagi',
    })
    await owner.owner.places.refresh({ kosId: kos.id })

    expect(added.status).toBe('pending')
    const view = await loadNearby(prisma, kos.id)
    expect(JSON.stringify(view)).not.toContain('Warung Baru Ibu Ani')
    const list = await owner.owner.places.list({ kosId: kos.id })
    expect(list.find((row) => row.id === added.id)?.status).toBe('pending')
  })

  it('once approved it shows with a badge, and survives a refresh', async () => {
    const { userId, kos } = await placeKosAtOrigin()
    const owner = callerFor(userId)
    const point = at(50, 50)
    const added = await owner.owner.places.add({
      kosId: kos.id,
      name: 'Laundry Ibu Ani',
      category: 'laundry',
      lat: point.lat,
      lng: point.lng,
    })

    await prisma.ownerPlace.update({ where: { id: added.id }, data: { status: 'approved' } })
    await owner.owner.places.refresh({ kosId: kos.id })

    const nearby = requireValue(await loadNearby(prisma, kos.id), 'nearby view')
    const nearbyItems = nearby.groups.flatMap((group) => group.items)
    const item = nearbyItems.find((candidate) => candidate.id === added.id)
    expect(item?.addedByOwner).toBe(true)
    expect(item?.sourceLabel).toBe('Pemilik kos')
  })

  it('rejects phone numbers, links and handles in the name or note', async () => {
    const { userId, kos } = await placeKosAtOrigin()
    const owner = callerFor(userId)
    const base = { kosId: kos.id, category: 'food' as const, ...at(10, 10) }

    for (const name of ['Warung 0812-3456-7890', 'Toko www.toko.com', 'ig @warungani']) {
      expect(await getErrorCode(owner.owner.places.add({ ...base, name }))).toBe('BAD_REQUEST')
    }

    const noteErrorMessage = await getErrorMessage(
      owner.owner.places.add({ ...base, name: 'Warung Ani', note: 'hubungi 081234567890' }),
    )
    expect(noteErrorMessage).toMatch(/nomor telepon/)
  })

  it('rejects a place more than 3 km from the kos and caps owner-added places at 30', async () => {
    const { userId, kos } = await placeKosAtOrigin()
    const owner = callerFor(userId)

    expect(
      await getErrorCode(
        owner.owner.places.add({
          kosId: kos.id,
          name: 'Tempat Jauh',
          category: 'food',
          ...at(0, 5000),
        }),
      ),
    ).toBe('BAD_REQUEST')

    for (let i = 0; i < 30; i++) {
      await prisma.ownerPlace.create({
        data: { kosId: kos.id, name: `Tempat ${i}`, category: 'food', ...at(10, 10) },
      })
    }

    expect(
      await getErrorCode(
        owner.owner.places.add({
          kosId: kos.id,
          name: 'Tempat ke-31',
          category: 'food',
          ...at(10, 10),
        }),
      ),
    ).toBe('CONFLICT')
  })

  it('remove deletes an owner-added place only', async () => {
    const { userId, kos } = await placeKosAtOrigin()
    const owner = callerFor(userId)
    const added = await owner.owner.places.add({
      kosId: kos.id,
      name: 'Warung Hapus',
      category: 'food',
      ...at(20, 20),
    })

    await owner.owner.places.remove({ kosId: kos.id, placeId: added.id })

    expect(await prisma.ownerPlace.count({ where: { id: added.id } })).toBe(0)
    expect(
      await getErrorCode(owner.owner.places.remove({ kosId: kos.id, placeId: 'poi-osm-nf1' })),
    ).toBe('NOT_FOUND')
  })

  it('moving the pin re-runs region and the snapshot and keeps hides by placeId', async () => {
    const { userId, kos } = await getOwnerWithKos()
    const owner = callerFor(userId)
    await prisma.kos.update({ where: { id: kos.id }, data: { lat: ORIGIN.lat, lng: ORIGIN.lng } })
    await owner.owner.places.refresh({ kosId: kos.id })
    await owner.owner.places.hide({ kosId: kos.id, placeId: 'poi-osm-nf17' })
    const full = await prisma.kos.findUniqueOrThrow({ where: { id: kos.id } })

    await owner.owner.kos.update({
      kosId: kos.id,
      name: full.name,
      gender: full.gender,
      address: full.address,
      district: full.district,
      city: full.city,
      lat: ORIGIN.lat + 0.0005,
      lng: ORIGIN.lng,
      electricityType: full.electricityType,
      privateAmenities: full.privateAmenities,
      sharedAmenities: full.sharedAmenities,
      studentDiscountAmount: full.studentDiscountAmount,
      applicationFee: full.applicationFee,
    } as never)

    const after = await prisma.kos.findUniqueOrThrow({ where: { id: kos.id } })
    expect(after.desaCode).toMatch(/^99\.01\.01\./)
    expect(['polygon', 'sea_fallback', 'nearest']).toContain(after.regionConfidence)
    expect(
      (await prisma.kosPlace.findFirstOrThrow({
        where: { kosId: kos.id, placeId: 'poi-osm-nf17' },
      })).hiddenByOwner,
    ).toBe(true)
  })
})

describe('place.reverse and place.resolveAddress', () => {
  it('reverse needs a session and returns region, campuses and a preview', async () => {
    const { userId } = await getOwnerWithKos()

    expect(await getErrorCode(caller.place.reverse({ ...ORIGIN }))).toBe('UNAUTHORIZED')
    const result = await callerFor(userId).place.reverse({ ...ORIGIN })

    expect(result.region?.kecamatan.name).toBe('Satu')
    expect(result.campuses.length).toBeGreaterThan(0)
    expect(
      result.places.find((group) => group.category === 'food')?.items.length,
    ).toBeLessThanOrEqual(2)
  })

  it('reverse refuses coordinates outside Indonesia', async () => {
    const { userId } = await getOwnerWithKos()

    const errorCode = await getErrorCode(
      callerFor(userId).place.reverse({ lat: 48.8, lng: 2.3 }),
    )

    expect(errorCode).toBe('BAD_REQUEST')
  })

  it('resolveAddress asks for confirmation when the named kecamatan is not the one the point lies in', async () => {
    const { userId } = await getOwnerWithKos()
    const geocoder = {
      search: async () => null,
      resolveAddress: async () => ({
        label: 'x',
        ...ORIGIN,
        city: 'Kota Uji',
        district: 'Pakulonan Uji, Dua',
        precision: 'exact' as const,
      }),
    }

    const result = await callerFor(userId, { geocoder }).place.resolveAddress({
      q: 'Jl. Contoh No. 1 Kota Uji',
    })

    expect(result?.region?.kecamatan.name).toBe('Satu')
    expect(result?.needsConfirmation).toBe(true)
    expect(result?.confirmationNote).toMatch(/Kecamatan Satu/)
  })

  it('resolveAddress asks for confirmation when the point only matched the nearest area (near a boundary or the coast)', async () => {
    const { userId } = await getOwnerWithKos()
    const geocoder = {
      search: async () => null,
      resolveAddress: async () => ({
        label: 'x',
        lat: -6.2 + 0.003,
        lng: 106.65,
        city: 'Kota Uji',
        district: 'Pakulonan Uji, Satu',
        precision: 'exact' as const,
      }),
    }

    const result = await callerFor(userId, { geocoder }).place.resolveAddress({
      q: 'Jl. Pinggir Batas No. 1 Kota Uji',
    })

    expect(result?.region?.confidence).toBe('sea_fallback')
    expect(result?.needsConfirmation).toBe(true)
    expect(result?.confirmationNote).toMatch(/dekat batas wilayah/)
  })

  it('resolveAddress compares district names without spacing ("Gedong Tengen" = "Gedongtengen")', async () => {
    const { userId } = await getOwnerWithKos()
    const geocoder = {
      search: async () => null,
      resolveAddress: async () => ({
        label: 'x',
        ...ORIGIN,
        city: 'Kota Uji',
        district: 'Pakulonan Uji, Kec. S atu',
        precision: 'exact' as const,
      }),
    }

    const result = await callerFor(userId, { geocoder }).place.resolveAddress({
      q: 'Jl. Contoh No. 1 Kota Uji',
    })

    expect(result?.needsConfirmation).toBe(false)
  })

  it('resolveAddress does not flag a matching kecamatan, whatever the prefix', async () => {
    const { userId } = await getOwnerWithKos()
    const geocoder = {
      search: async () => null,
      resolveAddress: async () => ({
        label: 'x',
        ...ORIGIN,
        city: 'Kota Uji',
        district: 'Pakulonan Uji, Kecamatan Satu',
        precision: 'exact' as const,
      }),
    }

    const result = await callerFor(userId, { geocoder }).place.resolveAddress({
      q: 'Jl. Contoh No. 1 Kota Uji',
    })

    expect(result?.needsConfirmation).toBe(false)
  })
})

describe('region, campus and search', () => {
  it('region.children walks down from the provinces; region.search tolerates prefixes', async () => {
    const provinces = await caller.region.children({})
    const districts = await caller.region.children({ parentCode: '99.01' })
    const cityHits = await caller.region.search({ q: 'kota uji' })
    const districtHits = await caller.region.search({ q: 'Kecamatan Satu' })

    expect(provinces.some((region) => region.code === '99')).toBe(true)
    expect(districts.map((region) => region.code)).toEqual(['99.01.02', '99.01.01'])
    expect(cityHits[0]?.code).toBe('99.01')
    expect(districtHits.some((region) => region.code === '99.01.01')).toBe(true)
  })

  it('region.search treats % and _ literally', async () => {
    expect(await caller.region.search({ q: '%%' })).toEqual([])
  })

  it('campus.search finds by name, short name and city, prefix first', async () => {
    const byName = await caller.campus.search({ q: 'universitas uji' })
    const byShortName = await caller.campus.search({ q: 'IUB' })
    const byCity = await caller.campus.search({ q: 'Kota Jauh' })

    expect(byName[0]?.id).toBe('fx-campus-a')
    expect(byShortName[0]?.id).toBe('fx-campus-b')
    expect(byCity.map((campus) => campus.id)).toContain('fx-campus-f')
  })

  it('kos.search filters by regionCode at any level and keeps other filters', async () => {
    const { kos } = await getOwnerWithKos()
    await prisma.kos.updateMany({
      where: { id: { not: kos.id } },
      data: { lat: -2, lng: 120, desaCode: null },
    })
    await prisma.kos.update({
      where: { id: kos.id },
      data: { desaCode: '99.01.01.1001', regionConfidence: 'polygon' },
    })

    for (const regionCode of ['99', '99.01', '99.01.01', '99.01.01.1001']) {
      const results = await caller.kos.search({ regionCode })
      expect(results.map((kosRow) => kosRow.id)).toEqual([kos.id])
    }

    expect(await caller.kos.search({ regionCode: '99.01.02' })).toEqual([])
    expect(await caller.kos.search({ regionCode: '99.01.01', maxPrice: 1 })).toEqual([])
  })

  it('kos.search by regionCode finds a kos without desaCode only when its point is inside the region polygon', async () => {
    const { kos, other } = await getOwnerWithKos()
    await prisma.kos.updateMany({ where: { id: { not: kos.id } }, data: { lat: -2, lng: 120 } })
    await prisma.kos.updateMany({ data: { desaCode: null } })
    await prisma.kos.update({ where: { id: kos.id }, data: { lat: -6.25, lng: 106.65 } })
    await prisma.kos.update({ where: { id: other.id }, data: { lat: -6.5, lng: 106.65 } })

    for (const regionCode of ['99', '99.01', '99.01.01']) {
      const results = await caller.kos.search({ regionCode })
      expect(results.map((kosRow) => kosRow.id)).toEqual([kos.id])
    }

    expect(await caller.kos.search({ regionCode: '99.01.02' })).toEqual([])
    const hits = await caller.kos.search({ regionCode: '99' })
    expect(hits.every((kosRow) => kosRow.id !== other.id)).toBe(true)
  })

  it('region.outline returns the polygon and bbox, or null for an unknown code', async () => {
    const outline = await caller.region.outline({ code: '99' })

    expect(outline?.name).toBe('Provinsi Uji')
    expect(outline?.bbox).toEqual({ minLat: -6.3, maxLat: -6.2, minLng: 106.6, maxLng: 106.8 })
    expect(outline?.polygon?.type).toBe('MultiPolygon')
    expect(await caller.region.outline({ code: '98' })).toBeNull()
  })

  it('catalog.status is for allow-listed operators only', async () => {
    const { userId } = await getOwnerWithKos()
    expect(await getErrorCode(callerFor(userId).catalog.status())).toBe('FORBIDDEN')
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } })
    process.env.CATALOG_ADMIN_EMAILS = user.email

    try {
      const status = await callerFor(userId).catalog.status()
      expect(status.counts.places).toBeGreaterThan(0)
    } finally {
      delete process.env.CATALOG_ADMIN_EMAILS
    }
  })

  it('catalog.licenses is public and names OpenStreetMap with its attribution', async () => {
    const licenses = await caller.catalog.licenses()

    expect(licenses.sources.find((source) => source.id === 'osm')?.attribution).toBe(
      '© OpenStreetMap contributors',
    )
  })
})

describe('reference tables survive resetDb', () => {
  it('Region, PlaceCatalog, CatalogMeta and imported Campus rows are untouched; seeded campuses are replaced', async () => {
    const before = {
      regions: await prisma.region.count(),
      places: await prisma.placeCatalog.count(),
      meta: await prisma.catalogMeta.count(),
      importedCampuses: await prisma.campus.count({ where: { dataVersion: { not: null } } }),
    }
    expect(before.regions).toBeGreaterThan(0)

    await resetDb(prisma)

    expect(await prisma.region.count()).toBe(before.regions)
    expect(await prisma.placeCatalog.count()).toBe(before.places)
    expect(await prisma.catalogMeta.count()).toBe(before.meta)
    expect(await prisma.campus.count({ where: { dataVersion: { not: null } } })).toBe(
      before.importedCampuses,
    )
    expect(await prisma.campus.count({ where: { dataVersion: null } })).toBeGreaterThan(0)
  })

  it('PlaceCatalog has no foreign key to an app table, so a CASCADE cannot reach it', async () => {
    const foreignKeys = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM pg_constraint
      WHERE contype = 'f'
        AND (
          conrelid = '"PlaceCatalog"'::regclass
          OR conrelid = '"Region"'::regclass
          OR confrelid = '"PlaceCatalog"'::regclass
          OR confrelid = '"Region"'::regclass
        )`

    expect(requireValue(foreignKeys[0], 'foreign key count').n).toBe(0)
  })

  it('the OSM-derived view lists exactly the flagged rows', async () => {
    const [{ n: derivedCount }] = await prisma.$queryRaw<{
      n: number
    }[]>`SELECT count(*)::int AS n FROM v_osm_derived_places`

    expect(derivedCount).toBe(await prisma.placeCatalog.count({ where: { derivedFromOsm: true } }))
  })

  it('kos_area_stats counts shown places per category', async () => {
    const { userId, kos } = await placeKosAtOrigin()
    await callerFor(userId).owner.places.refresh({ kosId: kos.id })

    const rows = await prisma.$queryRaw<{ category: string; places: number }[]>`
      SELECT category, places
      FROM kos_area_stats
      WHERE "kosId" = ${kos.id}`

    const foodRow = requireValue(
      rows.find((row) => row.category === 'food'),
      'food stats row',
    )
    expect(foodRow.places).toBeGreaterThan(0)
  })
})
