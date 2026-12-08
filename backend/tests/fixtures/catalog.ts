import { gridCell } from '@kobo/shared/domain'

import type { PrismaClient } from '../../src/db/client.ts'
import { clearRegionCache } from '../../src/regionLookup.ts'

export const FIXTURE_VERSION = 'fixture'
export const ORIGIN = { lat: -6.25, lng: 106.65 }

const metersLat = (meters: number) => meters / 111_320
const metersLng = (meters: number) =>
  meters / (111_320 * Math.cos((ORIGIN.lat * Math.PI) / 180))
export const at = (north: number, east: number) => ({
  lat: ORIGIN.lat + metersLat(north),
  lng: ORIGIN.lng + metersLng(east),
})

const square = (minLat: number, maxLat: number, minLng: number, maxLng: number) => ({
  type: 'MultiPolygon',
  coordinates: [
    [
      [
        [minLng, minLat],
        [maxLng, minLat],
        [maxLng, maxLat],
        [minLng, maxLat],
        [minLng, minLat],
      ],
    ],
  ],
})

const KEC1 = { minLat: -6.3, maxLat: -6.2, minLng: 106.6, maxLng: 106.7 }
const KEC2 = { minLat: -6.3, maxLat: -6.2, minLng: 106.7, maxLng: 106.8 }
const CITY_BOUNDS = { minLat: -6.3, maxLat: -6.2, minLng: 106.6, maxLng: 106.8 }

export const REGIONS = [
  {
    code: '99',
    level: 1,
    name: 'Provinsi Uji',
    kind: 'provinsi',
    parentCode: null,
    lat: -6.25,
    lng: 106.7,
    ...CITY_BOUNDS,
    polygon: square(-6.3, -6.2, 106.6, 106.8),
  },
  {
    code: '99.01',
    level: 2,
    name: 'Kota Uji',
    kind: 'kota',
    parentCode: '99',
    lat: -6.25,
    lng: 106.7,
    ...CITY_BOUNDS,
    polygon: square(-6.3, -6.2, 106.6, 106.8),
  },
  {
    code: '99.01.01',
    level: 3,
    name: 'Satu',
    kind: 'kecamatan',
    parentCode: '99.01',
    lat: -6.25,
    lng: 106.65,
    ...KEC1,
    polygon: square(KEC1.minLat, KEC1.maxLat, KEC1.minLng, KEC1.maxLng),
  },
  {
    code: '99.01.02',
    level: 3,
    name: 'Dua',
    kind: 'kecamatan',
    parentCode: '99.01',
    lat: -6.25,
    lng: 106.75,
    ...KEC2,
    polygon: square(KEC2.minLat, KEC2.maxLat, KEC2.minLng, KEC2.maxLng),
  },
  {
    code: '99.01.01.1001',
    level: 4,
    name: 'Pakulonan Uji',
    kind: 'kelurahan',
    parentCode: '99.01.01',
    lat: -6.26,
    lng: 106.64,
    polygon: null,
  },
  {
    code: '99.01.01.2001',
    level: 4,
    name: 'Desa Timur',
    kind: 'desa',
    parentCode: '99.01.01',
    lat: -6.24,
    lng: 106.67,
    polygon: null,
  },
  {
    code: '99.01.02.1001',
    level: 4,
    name: 'Kelurahan Seberang',
    kind: 'kelurahan',
    parentCode: '99.01.02',
    lat: -6.25,
    lng: 106.75,
    polygon: null,
  },
] as const

type PlaceCategory =
  | 'food'
  | 'minimarket'
  | 'laundry'
  | 'print'
  | 'atm'
  | 'pharmacy'
  | 'clinic'
  | 'hospital'
  | 'worship'
  | 'gym'
  | 'cafe'
  | 'transit'
  | 'pasar'
interface FixturePlace {
  n: number
  category: PlaceCategory
  name: string
  north: number
  east: number
  brand?: string
  score?: number
  hidden?: boolean
}

const food = (
  placeNumber: number,
  name: string,
  east: number,
  extra: Partial<FixturePlace> = {},
): FixturePlace => ({ n: placeNumber, category: 'food', name, north: 0, east, ...extra })

export const PLACES: FixturePlace[] = [
  food(1, 'Warung Bu Sri', 100),
  food(2, 'Warteg Bahari', 200),
  food(3, 'Kantin Kampus', 300),
  ...Array.from({ length: 8 }, (_, index) =>
    food(4 + index, `Rumah Makan ${index + 1}`, 600 + index * 40),
  ),
  food(12, 'Depot Jauh', 4000),
  { n: 13, category: 'minimarket', name: 'Indomaret A', north: 100, east: 0, brand: 'Indomaret' },
  { n: 14, category: 'minimarket', name: 'Indomaret B', north: 200, east: 0, brand: 'Indomaret' },
  { n: 15, category: 'minimarket', name: 'Indomaret C', north: 300, east: 0, brand: 'Indomaret' },
  { n: 16, category: 'minimarket', name: 'Toko Pak Joko', north: 350, east: 0 },
  { n: 17, category: 'laundry', name: 'Laundry Kiloan Segar', north: 0, east: -250 },
  { n: 18, category: 'laundry', name: 'Laundry Tersembunyi', north: 0, east: -300, hidden: true },
  { n: 19, category: 'print', name: 'Fotokopi Cepat', north: -150, east: 0 },
  { n: 20, category: 'atm', name: 'ATM BCA', north: 0, east: 500 },
  { n: 21, category: 'atm', name: 'Bank Mandiri', north: 0, east: 900 },
  { n: 22, category: 'pharmacy', name: 'Apotek Sehat', north: -600, east: 0 },
  { n: 23, category: 'clinic', name: 'Klinik Pratama', north: 700, east: 0 },
  { n: 24, category: 'hospital', name: 'RS Umum Uji', north: 0, east: 2500 },
  { n: 25, category: 'hospital', name: 'RS Jauh', north: 0, east: 7000 },
  { n: 26, category: 'worship', name: 'Masjid Al-Ikhlas', north: -200, east: -200 },
  { n: 27, category: 'worship', name: 'Musala Nur', north: 150, east: 150 },
  { n: 28, category: 'worship', name: 'Gereja Uji', north: 1200, east: 0 },
  { n: 29, category: 'gym', name: 'Gym Kuat', north: -800, east: 0 },
  { n: 30, category: 'cafe', name: 'Kopi Tugas', north: 0, east: 400 },
  { n: 31, category: 'cafe', name: 'Coworking Satu', north: 0, east: 1500 },
  { n: 32, category: 'transit', name: 'Halte Uji', north: 300, east: -300 },
  { n: 33, category: 'transit', name: 'Stasiun Uji', north: 2200, east: 0 },
  { n: 34, category: 'pasar', name: 'Pasar Lama', north: 1400, east: 0 },
  { n: 35, category: 'food', name: 'Warung Seberang', north: 0, east: 6000 },
  { n: 36, category: 'food', name: 'Warung Seberang 2', north: 100, east: 6000 },
  { n: 37, category: 'laundry', name: 'Laundry Seberang', north: 0, east: 6100 },
  {
    n: 38,
    category: 'minimarket',
    name: 'Alfamart Seberang',
    north: 0,
    east: 6000,
    brand: 'Alfamart',
  },
  { n: 39, category: 'cafe', name: 'Kafe Seberang', north: 0, east: 6200 },
  { n: 40, category: 'worship', name: 'Masjid Seberang', north: 0, east: 6300 },
]

export const CAMPUSES = [
  {
    id: 'fx-campus-a',
    name: 'Universitas Uji A',
    shortName: 'UUA',
    city: 'Kota Uji',
    ...at(900, 0),
    gate: at(700, 0),
  },
  {
    id: 'fx-campus-b',
    name: 'Institut Uji B',
    shortName: 'IUB',
    city: 'Kota Uji',
    ...at(0, -3000),
    gate: null,
  },
  {
    id: 'fx-campus-c',
    name: 'Politeknik Uji C',
    shortName: 'PUC',
    city: 'Kota Uji',
    ...at(0, 4000),
    gate: null,
  },
  {
    id: 'fx-campus-d',
    name: 'Sekolah Tinggi Uji D',
    shortName: 'STUD',
    city: 'Kota Uji',
    ...at(-2000, 0),
    gate: null,
  },
  {
    id: 'fx-campus-e',
    name: 'Akademi Uji E',
    shortName: 'AUE',
    city: 'Kota Uji',
    ...at(0, 20_000),
    gate: null,
  },
  {
    id: 'fx-campus-f',
    name: 'Universitas Jauh F',
    shortName: 'UJF',
    city: 'Kota Jauh',
    lat: -5.0,
    lng: 107.5,
    gate: null,
  },
] as const

export async function removeFixtureCatalog(prisma: PrismaClient): Promise<void> {
  await prisma.kosPlace.deleteMany({})
  await prisma.region.deleteMany({ where: { dataVersion: FIXTURE_VERSION } })
  await prisma.placeCatalog.deleteMany({ where: { dataVersion: FIXTURE_VERSION } })
  await prisma.kos.updateMany({
    where: { nearestCampusId: { startsWith: 'fx-campus-' } },
    data: { nearestCampusId: null, nearestCampusMeters: null },
  })
  await prisma.campus.deleteMany({ where: { dataVersion: FIXTURE_VERSION } })
  await prisma.catalogMeta.deleteMany({
    where: { version: { startsWith: `places-osm:${FIXTURE_VERSION}` } },
  })
  clearRegionCache()
}

export async function loadFixtureCatalog(prisma: PrismaClient): Promise<void> {
  await removeFixtureCatalog(prisma)
  await prisma.region.createMany({
    data: REGIONS.map((region) => ({
      code: region.code,
      level: region.level,
      name: region.name,
      kind: region.kind,
      parentCode: region.parentCode,
      lat: region.lat,
      lng: region.lng,
      minLat: 'minLat' in region ? region.minLat : null,
      maxLat: 'maxLat' in region ? region.maxLat : null,
      minLng: 'minLng' in region ? region.minLng : null,
      maxLng: 'maxLng' in region ? region.maxLng : null,
      polygon: region.polygon ?? undefined,
      polygonProvenance: region.polygon ? 'fixture' : null,
      dataVersion: FIXTURE_VERSION,
    })),
  })
  await prisma.placeCatalog.createMany({
    data: PLACES.map((place) => {
      const point = at(place.north, place.east)
      return {
        id: `poi-osm-nf${place.n}`,
        source: 'osm',
        sourceId: `nf${place.n}`,
        category: place.category,
        subcategory: null,
        name: place.name,
        brand: place.brand ?? null,
        lat: point.lat,
        lng: point.lng,
        cell: gridCell(point.lat, point.lng),
        desaCode: null,
        score: place.score ?? 4,
        licence: 'ODbL-1.0',
        attribution: '© OpenStreetMap contributors',
        derivedFromOsm: true,
        isHidden: place.hidden ?? false,
        dataVersion: FIXTURE_VERSION,
      }
    }),
  })
  await prisma.campus.createMany({
    data: CAMPUSES.map((campus) => ({
      id: campus.id,
      name: campus.name,
      shortName: campus.shortName,
      city: campus.city,
      lat: campus.lat,
      lng: campus.lng,
      emailDomains: [],
      gateLat: campus.gate?.lat ?? null,
      gateLng: campus.gate?.lng ?? null,
      aliases: [],
      dataVersion: FIXTURE_VERSION,
    })),
    skipDuplicates: true,
  })
  await prisma.catalogMeta.upsert({
    where: { version: `places-osm:${FIXTURE_VERSION}` },
    create: {
      version: `places-osm:${FIXTURE_VERSION}`,
      dataset: 'places-osm',
      status: 'active',
      rowCount: PLACES.length,
    },
    update: { status: 'active', rowCount: PLACES.length },
  })
}
