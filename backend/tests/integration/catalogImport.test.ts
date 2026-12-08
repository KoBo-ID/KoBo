import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import { gridCell } from '@kobo/shared/domain'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import { parseCsv } from '../../scripts/catalog/files.ts'
import {
  CatalogImportError,
  importCampuses,
  importPlaces,
  importRegions,
  rollbackTo,
} from '../../scripts/catalog/import.ts'
import { prisma } from '../helpers.ts'

const REGION_COLUMNS = [
  'code',
  'level',
  'name',
  'kind',
  'parent_code',
  'lat',
  'lng',
  'min_lat',
  'max_lat',
  'min_lng',
  'max_lng',
  'postal_code',
  'polygon',
  'polygon_provenance',
  'data_version',
  'source',
  'licence',
]

const PLACE_COLUMNS = [
  'id',
  'source',
  'source_id',
  'category',
  'subcategory',
  'name',
  'name_alt',
  'brand',
  'lat',
  'lng',
  'cell',
  'desa_code',
  'hours_raw',
  'website',
  'osm_type',
  'osm_id',
  'score',
  'licence',
  'attribution',
  'derived_from_osm',
  'first_seen',
  'updated_at',
  'is_hidden',
  'data_version',
]

const CAMPUS_COLUMNS = [
  'id',
  'name',
  'short_name',
  'city',
  'lat',
  'lng',
  'kind',
  'parent_id',
  'pddikti_id',
  'osm_id',
  'wikidata_id',
  'desa_code',
  'gate_lat',
  'gate_lng',
  'coord_method',
  'verified_at',
  'email_domains',
  'website',
  'aliases',
  'licence',
  'source',
  'data_version',
]

const tempDir = mkdtempSync(join(tmpdir(), 'kobo-catalog-'))
afterAll(() => rmSync(tempDir, { recursive: true, force: true }))

function escapeCsvCell(value: string | number): string {
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function formatCsvRow(columns: string[], row: Record<string, string | number>): string {
  return columns.map((column) => escapeCsvCell(row[column] ?? '')).join(',')
}

function writeCsv(
  name: string,
  columns: string[],
  rows: Record<string, string | number>[],
): string {
  const dataLines = rows.map((row) => formatCsvRow(columns, row))
  const text = [columns.join(','), ...dataLines].join('\n') + '\n'
  const filePath = join(tempDir, name)
  const content = name.endsWith('.gz') ? gzipSync(text) : text

  writeFileSync(filePath, content)

  return filePath
}

function buildRegionRow(
  code: string,
  version: string,
  overrides: Record<string, string | number> = {},
) {
  return {
    code,
    level: code.split('.').length,
    name: `Wilayah ${code}`,
    kind: 'kecamatan',
    parent_code: code.includes('.') ? code.slice(0, code.lastIndexOf('.')) : '',
    lat: -6.25,
    lng: 106.65,
    min_lat: -6.3,
    max_lat: -6.2,
    min_lng: 106.6,
    max_lng: 106.7,
    postal_code: '',
    polygon:
      '{"type":"MultiPolygon","coordinates":[[[[106.6,-6.3],[106.7,-6.3],[106.7,-6.2],[106.6,-6.3]]]]}',
    polygon_provenance: 'unconfirmed',
    data_version: version,
    source: 'cahyadsn/wilayah',
    licence: 'MIT',
    ...overrides,
  }
}

function buildPlaceRow(
  index: number,
  version: string,
  overrides: Record<string, string | number> = {},
) {
  return {
    id: `poi-osm-nz${index}`,
    source: 'osm',
    source_id: `n${9000 + index}`,
    category: 'food',
    subcategory: 'restoran',
    name: `Warung, "Uji" ${index}`,
    name_alt: '',
    brand: '',
    lat: -6.25 + index * 0.0001,
    lng: 106.65,
    cell: gridCell(-6.25 + index * 0.0001, 106.65),
    desa_code: '',
    hours_raw: '',
    website: '',
    osm_type: 'n',
    osm_id: index,
    score: 4,
    licence: 'ODbL-1.0',
    attribution: '© OpenStreetMap contributors',
    derived_from_osm: 1,
    first_seen: '',
    updated_at: '2026-01-01',
    is_hidden: 0,
    data_version: version,
    ...overrides,
  }
}

async function cleanImportData() {
  await prisma.region.deleteMany({ where: { code: { startsWith: '98' } } })
  await prisma.placeCatalog.deleteMany({ where: { id: { startsWith: 'poi-osm-nz' } } })
  await prisma.campus.deleteMany({ where: { id: { startsWith: 'cmp-imp-' } } })
  await prisma.catalogMeta.deleteMany({
    where: {
      version: {
        in: ['regions:t1', 'regions:t2', 'places-osm:t1', 'places-osm:t2', 'campuses:t1'],
      },
    },
  })
}

beforeEach(cleanImportData)
afterEach(cleanImportData)

describe('csv parser', () => {
  it('handles quotes, commas, newlines in fields and CRLF', () => {
    expect(parseCsv('a,b\r\n"x,1","he said ""hi""\nthere"\n')).toEqual([
      ['a', 'b'],
      ['x,1', 'he said "hi"\nthere'],
    ])
  })
})

describe('importRegions', () => {
  it('loads a gzipped file, is idempotent on re-run and stores the polygon as jsonb', async () => {
    const filePath = writeCsv('region.t1.csv.gz', REGION_COLUMNS, [
      buildRegionRow('98', 't1', { kind: 'provinsi' }),
      buildRegionRow('98.01', 't1'),
      buildRegionRow('98.01.01', 't1'),
    ])

    const first = await importRegions(prisma, { file: filePath })
    expect(first).toMatchObject({ dataset: 'regions', version: 't1', rows: 3, written: 3 })

    const again = await importRegions(prisma, { file: filePath })
    expect(again.written).toBe(3)
    expect(await prisma.region.count({ where: { code: { startsWith: '98' } } })).toBe(3)

    const row = await prisma.region.findUniqueOrThrow({ where: { code: '98.01.01' } })
    expect((row.polygon as { type: string }).type).toBe('MultiPolygon')
    expect(row.level).toBe(3)
  })

  it('--dry-run validates but writes nothing', async () => {
    const filePath = writeCsv('region.t1.csv', REGION_COLUMNS, [
      buildRegionRow('98', 't1', { kind: 'provinsi' }),
    ])

    const result = await importRegions(prisma, { file: filePath, dryRun: true })

    expect(result.dryRun).toBe(true)
    expect(await prisma.region.count({ where: { code: '98' } })).toBe(0)
  })

  it('a bad row aborts the whole file before any write', async () => {
    const filePath = writeCsv('region.bad.csv', REGION_COLUMNS, [
      buildRegionRow('98', 't1', { kind: 'provinsi' }),
      buildRegionRow('98.01', 't1', { lat: 48.8, lng: 2.3 }),
    ])

    await expect(importRegions(prisma, { file: filePath })).rejects.toBeInstanceOf(
      CatalogImportError,
    )
    expect(await prisma.region.count({ where: { code: { startsWith: '98' } } })).toBe(0)
  })

  it('refuses a checksum mismatch', async () => {
    const filePath = writeCsv('region.sum.csv', REGION_COLUMNS, [
      buildRegionRow('98', 't1', { kind: 'provinsi' }),
    ])

    await expect(
      importRegions(prisma, { file: filePath, expectedSha256: 'deadbeef' }),
    ).rejects.toThrow(/Checksum/)
    expect(await prisma.region.count({ where: { code: '98' } })).toBe(0)
  })

  it('a new version replaces the old rows; rollback restores the earlier file exactly', async () => {
    const firstFile = writeCsv('region.t1.csv', REGION_COLUMNS, [
      buildRegionRow('98', 't1', { kind: 'provinsi' }),
      buildRegionRow('98.01', 't1'),
    ])
    const secondFile = writeCsv('region.t2.csv', REGION_COLUMNS, [
      buildRegionRow('98', 't2', { kind: 'provinsi', name: 'Baru' }),
      buildRegionRow('98.02', 't2'),
    ])

    await importRegions(prisma, { file: firstFile })
    const secondResult = await importRegions(prisma, { file: secondFile })

    expect(secondResult.removedStale).toBeGreaterThanOrEqual(1)
    const afterUpdate = await prisma.region.findMany({
      where: { code: { startsWith: '98' } },
      orderBy: { code: 'asc' },
    })
    expect(afterUpdate.map((regionRow) => regionRow.code)).toEqual(['98', '98.02'])
    expect(
      (await prisma.catalogMeta.findUniqueOrThrow({ where: { version: 'regions:t2' } })).status,
    ).toBe('active')
    expect(
      (await prisma.catalogMeta.findUniqueOrThrow({ where: { version: 'regions:t1' } })).status,
    ).toBe('superseded')

    await rollbackTo(prisma, 'regions', firstFile)

    const afterRollback = await prisma.region.findMany({
      where: { code: { startsWith: '98' } },
      orderBy: { code: 'asc' },
    })
    expect(afterRollback.map((regionRow) => [regionRow.code, regionRow.name])).toEqual([
      ['98', 'Wilayah 98'],
      ['98.01', 'Wilayah 98.01'],
    ])
    expect(
      (await prisma.catalogMeta.findUniqueOrThrow({ where: { version: 'regions:t1' } })).status,
    ).toBe('active')
  })

  it('rejects a file with two data_versions', async () => {
    const filePath = writeCsv('region.mixed.csv', REGION_COLUMNS, [
      buildRegionRow('98', 't1', { kind: 'provinsi' }),
      buildRegionRow('98.01', 't2'),
    ])

    await expect(importRegions(prisma, { file: filePath })).rejects.toThrow(/data_version/)
  })
})

describe('importPlaces', () => {
  it('loads quoted names, keeps one row per source id and removes rows a newer version dropped', async () => {
    const firstFile = writeCsv('places.t1.csv.gz', PLACE_COLUMNS, [
      buildPlaceRow(1, 't1'),
      buildPlaceRow(2, 't1'),
    ])
    const secondFile = writeCsv('places.t2.csv.gz', PLACE_COLUMNS, [
      buildPlaceRow(2, 't2'),
      buildPlaceRow(3, 't2'),
    ])

    await importPlaces(prisma, { file: firstFile })
    const loadedPlace = await prisma.placeCatalog.findUniqueOrThrow({
      where: { id: 'poi-osm-nz1' },
    })
    expect(loadedPlace.name).toBe('Warung, "Uji" 1')

    await importPlaces(prisma, { file: firstFile })
    expect(await prisma.placeCatalog.count({ where: { id: { startsWith: 'poi-osm-nz' } } })).toBe(2)

    const result = await importPlaces(prisma, { file: secondFile })
    expect(result.removedStale).toBe(1)
    const remainingPlaces = await prisma.placeCatalog.findMany({
      where: { id: { startsWith: 'poi-osm-nz' } },
      orderBy: { id: 'asc' },
    })
    expect(remainingPlaces.map((placeRow) => placeRow.id)).toEqual(['poi-osm-nz2', 'poi-osm-nz3'])
  })

  it('refuses an empty licence, a derived flag that disagrees with the source, an unknown category and a bad id', async () => {
    const invalidOverrides: Record<string, string | number>[] = [
      { licence: '' },
      { derived_from_osm: 0 },
      { category: 'casino' },
      { id: 'POI_1' },
    ]

    for (const override of invalidOverrides) {
      const filePath = writeCsv('places.bad.csv', PLACE_COLUMNS, [buildPlaceRow(1, 't1', override)])
      await expect(importPlaces(prisma, { file: filePath })).rejects.toBeInstanceOf(
        CatalogImportError,
      )
    }

    expect(await prisma.placeCatalog.count({ where: { id: { startsWith: 'poi-osm-nz' } } })).toBe(0)
  })

  it('the database itself refuses an OSM row that is not flagged as OSM-derived', async () => {
    await expect(
      prisma.placeCatalog.create({
        data: {
          id: 'poi-osm-nz9',
          source: 'osm',
          sourceId: 'nz9',
          category: 'food',
          name: 'x',
          lat: -6,
          lng: 106,
          cell: '1:1',
          score: 3,
          licence: 'ODbL-1.0',
          attribution: 'a',
          derivedFromOsm: false,
          dataVersion: 't1',
        },
      }),
    ).rejects.toThrow()
  })
})

describe('two place sources', () => {
  it('keeps one active version per source and never touches the other source when one is replaced', async () => {
    const buildOvertureRow = (index: number, version: string) =>
      buildPlaceRow(index, version, {
        id: `poi-ovt-z${index}`,
        source: 'overture',
        source_id: `uuid-${index}`,
        osm_type: '',
        osm_id: '',
        derived_from_osm: 0,
        licence: 'CDLA-Permissive-2.0',
        attribution: 'Overture Maps Foundation',
      })
    const osmFile = writeCsv('places.osm.t1.csv', PLACE_COLUMNS, [buildPlaceRow(1, 't1')])
    const overtureFile = writeCsv('places.ovt.t1.csv', PLACE_COLUMNS, [
      buildOvertureRow(7, 'o1'),
      buildOvertureRow(8, 'o1'),
    ])
    const overtureNewFile = writeCsv('places.ovt.t2.csv', PLACE_COLUMNS, [
      buildOvertureRow(8, 'o2'),
    ])

    try {
      await importPlaces(prisma, { file: osmFile })
      await importPlaces(prisma, { file: overtureFile })

      const activeMeta = await prisma.catalogMeta.findMany({
        where: {
          status: 'active',
          dataset: { startsWith: 'places' },
          version: { in: ['places-osm:t1', 'places-overture:o1'] },
        },
      })
      const activeVersions = activeMeta.map((meta) => meta.version)
      activeVersions.sort()
      expect(activeVersions).toEqual(['places-osm:t1', 'places-overture:o1'])

      const result = await importPlaces(prisma, { file: overtureNewFile })
      expect(result.removedStale).toBe(1)
      expect(await prisma.placeCatalog.count({ where: { id: 'poi-osm-nz1' } })).toBe(1)
      expect(
        (await prisma.catalogMeta.findUniqueOrThrow({ where: { version: 'places-osm:t1' } }))
          .status,
      ).toBe('active')
      expect(
        (await prisma.catalogMeta.findUniqueOrThrow({ where: { version: 'places-overture:o1' } }))
          .status,
      ).toBe('superseded')
    } finally {
      await prisma.placeCatalog.deleteMany({ where: { id: { startsWith: 'poi-ovt-z' } } })
      await prisma.catalogMeta.deleteMany({
        where: { version: { in: ['places-overture:o1', 'places-overture:o2'] } },
      })
    }
  })
})

describe('importCampuses', () => {
  const buildCampusRow = (id: string, overrides: Record<string, string | number> = {}) => ({
    id,
    name: 'Universitas Impor',
    short_name: 'UI2',
    city: 'Kota',
    lat: -6.2,
    lng: 106.8,
    kind: 'universitas',
    parent_id: '',
    pddikti_id: '',
    osm_id: 'w1',
    wikidata_id: 'Q1',
    desa_code: '',
    gate_lat: '',
    gate_lng: '',
    coord_method: 'osm-centroid',
    verified_at: '',
    email_domains: 'impor.ac.id|mhs.impor.ac.id',
    website: '',
    aliases: 'Univ Impor|UI Dua',
    licence: 'ODbL-1.0',
    source: 'osm',
    data_version: 't1',
    ...overrides,
  })

  it('inserts new campuses with aliases and email domains split on |', async () => {
    const filePath = writeCsv('campus.t1.csv', CAMPUS_COLUMNS, [buildCampusRow('cmp-imp-w1')])

    await importCampuses(prisma, { file: filePath })

    const row = await prisma.campus.findUniqueOrThrow({ where: { id: 'cmp-imp-w1' } })
    expect(row.aliases).toEqual(['Univ Impor', 'UI Dua'])
    expect(row.emailDomains).toEqual(['impor.ac.id', 'mhs.impor.ac.id'])
    expect(row.dataVersion).toBe('t1')
    expect(row).toMatchObject({ source: 'osm', licence: 'ODbL-1.0', derivedFromOsm: true })

    const [{ n: osmDerivedCount }] = await prisma.$queryRaw<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM v_osm_derived_campuses WHERE id = 'cmp-imp-w1'`
    expect(osmDerivedCount).toBe(1)
  })

  it('for an existing seeded id, fills catalogue fields but keeps name, coordinates and email domains', async () => {
    const seeded = await prisma.campus.findFirstOrThrow({
      where: { dataVersion: null, NOT: { emailDomains: { isEmpty: true } } },
    })
    const filePath = writeCsv('campus.t1.csv', CAMPUS_COLUMNS, [
      buildCampusRow(seeded.id, {
        gate_lat: seeded.lat + 0.001,
        gate_lng: seeded.lng,
        coord_method: 'gate-osm',
        wikidata_id: 'Q99',
      }),
    ])

    try {
      await importCampuses(prisma, { file: filePath })

      const after = await prisma.campus.findUniqueOrThrow({ where: { id: seeded.id } })
      expect(after.name).toBe(seeded.name)
      expect(after.emailDomains).toEqual(seeded.emailDomains)
      expect(after.lat).toBe(seeded.lat)
      expect(after.wikidataId).toBe('Q99')
      expect(after.derivedFromOsm).toBe(false)
      expect(after.gateLat).toBeCloseTo(seeded.lat + 0.001, 6)
    } finally {
      await prisma.campus.update({
        where: { id: seeded.id },
        data: {
          dataVersion: null,
          wikidataId: null,
          gateLat: null,
          gateLng: null,
          coordMethod: null,
          osmId: null,
          kind: null,
          aliases: [],
        },
      })
    }
  })

  it('refuses a half-filled gate', async () => {
    const filePath = writeCsv('campus.bad.csv', CAMPUS_COLUMNS, [
      buildCampusRow('cmp-imp-w2', { gate_lat: -6.2 }),
    ])

    await expect(importCampuses(prisma, { file: filePath })).rejects.toBeInstanceOf(
      CatalogImportError,
    )
  })
})
