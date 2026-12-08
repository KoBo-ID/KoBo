import type { PrismaClient } from '../../src/db/client.ts'
import { Prisma } from '../../src/generated/prisma/client.ts'
import { clearRegionCache } from '../../src/regionLookup.ts'
import { type CatalogFile, readCatalogFile } from './files.ts'
import { type Problem, validateCampuses, validatePlaces, validateRegions } from './validate.ts'

export type Dataset = 'regions' | 'places' | 'campuses'

export interface ImportOptions {
  file: string
  dryRun?: boolean
  batchSize?: number
  expectedSha256?: string
  log?: (line: string) => void
}

export interface ImportSummary {
  dataset: Dataset
  version: string
  rows: number
  written: number
  removedStale: number
  dryRun: boolean
  sha256: string
}

export class CatalogImportError extends Error {
  readonly problems: Problem[]
  constructor(message: string, problems: Problem[] = []) {
    super(message)
    this.name = 'CatalogImportError'
    this.problems = problems
  }
}

const DEFAULT_REGION_BATCH_SIZE = 500
const DEFAULT_PLACE_BATCH_SIZE = 1000
const DEFAULT_CAMPUS_BATCH_SIZE = 500
const MAX_SAMPLE_PROBLEMS = 3

function nullIfEmpty(text: string | undefined): string | null {
  return text === undefined || text === '' ? null : text
}

function chunkItems<T>(items: T[], size: number): T[][] {
  const chunkCount = Math.ceil(items.length / size)
  return Array.from({ length: chunkCount }, (_, index) => {
    return items.slice(index * size, (index + 1) * size)
  })
}

function validateDataset(dataset: Dataset, file: CatalogFile): Problem[] {
  if (dataset === 'regions') {
    return validateRegions(file.columns, file.rows)
  }
  if (dataset === 'places') {
    return validatePlaces(file.columns, file.rows)
  }
  return validateCampuses(file.columns, file.rows)
}

function checkFile(file: CatalogFile, dataset: Dataset, expected?: string): string {
  if (expected && expected !== file.sha256) {
    throw new CatalogImportError(
      `Checksum tidak cocok untuk ${file.path}: ${file.sha256} (diharapkan ${expected}).`,
    )
  }

  const problems = validateDataset(dataset, file)
  if (problems.length) {
    const samples = problems.slice(0, MAX_SAMPLE_PROBLEMS)
    const sampleText = samples
      .map((problem) => `baris ${problem.row} ${problem.field}: ${problem.message}`)
      .join(' | ')
    throw new CatalogImportError(
      `${problems.length} masalah validasi di ${file.path}; contoh: ${sampleText}`,
      problems,
    )
  }

  const versions = new Set(file.rows.map((row) => row.data_version))
  const [version] = versions
  if (versions.size !== 1 || !version) {
    const foundVersions = [...versions].join(', ') || 'kosong'
    throw new CatalogImportError(
      `${file.path} harus memuat tepat satu data_version (ditemukan: ${foundVersions}).`,
    )
  }

  return version
}

function createEmptySummary(
  dataset: Dataset,
  version: string,
  file: CatalogFile,
  options: ImportOptions,
): ImportSummary {
  return {
    dataset,
    version,
    rows: file.rows.length,
    written: 0,
    removedStale: 0,
    dryRun: Boolean(options.dryRun),
    sha256: file.sha256,
  }
}

interface MarkActiveInput {
  dataset: string
  version: string
  rows: number
  sha256: string
  summary: unknown
}

async function markActive(prisma: PrismaClient, input: MarkActiveInput): Promise<void> {
  const { dataset, version, rows, sha256, summary } = input
  const sourceSummary = summary as Prisma.InputJsonValue
  await prisma.$transaction([
    prisma.catalogMeta.updateMany({
      where: { dataset, status: 'active', NOT: { version: `${dataset}:${version}` } },
      data: { status: 'superseded' },
    }),
    prisma.catalogMeta.upsert({
      where: { version: `${dataset}:${version}` },
      create: {
        version: `${dataset}:${version}`,
        dataset,
        status: 'active',
        rowCount: rows,
        checksum: sha256,
        sourceSummary,
      },
      update: {
        status: 'active',
        rowCount: rows,
        checksum: sha256,
        loadedAt: new Date(),
        sourceSummary,
      },
    }),
  ])
}

export async function importRegions(
  prisma: PrismaClient,
  options: ImportOptions,
): Promise<ImportSummary> {
  const file = readCatalogFile(options.file)
  const version = checkFile(file, 'regions', options.expectedSha256)
  const summary = createEmptySummary('regions', version, file, options)
  if (options.dryRun) {
    return summary
  }

  const batchSize = options.batchSize ?? DEFAULT_REGION_BATCH_SIZE
  for (const [index, batch] of chunkItems(file.rows, batchSize).entries()) {
    const column = (key: string) => batch.map((row) => nullIfEmpty(row[key]))
    await prisma.$executeRaw`
      INSERT INTO "Region" (
        code, level, name, kind, "parentCode", lat, lng,
        "minLat", "maxLat", "minLng", "maxLng", "postalCode",
        polygon, "polygonProvenance", "dataVersion"
      )
      SELECT
        code, level::int, name, kind, "parentCode", lat::float8, lng::float8,
        "minLat"::float8, "maxLat"::float8, "minLng"::float8, "maxLng"::float8,
        "postalCode", polygon::jsonb, prov, ver
      FROM unnest(
        ${column('code')}::text[],
        ${column('level')}::text[],
        ${column('name')}::text[],
        ${column('kind')}::text[],
        ${column('parent_code')}::text[],
        ${column('lat')}::text[],
        ${column('lng')}::text[],
        ${column('min_lat')}::text[],
        ${column('max_lat')}::text[],
        ${column('min_lng')}::text[],
        ${column('max_lng')}::text[],
        ${column('postal_code')}::text[],
        ${column('polygon')}::text[],
        ${column('polygon_provenance')}::text[],
        ${column('data_version')}::text[]
      ) AS t(
        code, level, name, kind, "parentCode", lat, lng,
        "minLat", "maxLat", "minLng", "maxLng", "postalCode", polygon, prov, ver
      )
      ON CONFLICT (code) DO UPDATE SET
        level = EXCLUDED.level,
        name = EXCLUDED.name,
        kind = EXCLUDED.kind,
        "parentCode" = EXCLUDED."parentCode",
        lat = EXCLUDED.lat,
        lng = EXCLUDED.lng,
        "minLat" = EXCLUDED."minLat",
        "maxLat" = EXCLUDED."maxLat",
        "minLng" = EXCLUDED."minLng",
        "maxLng" = EXCLUDED."maxLng",
        "postalCode" = EXCLUDED."postalCode",
        polygon = EXCLUDED.polygon,
        "polygonProvenance" = EXCLUDED."polygonProvenance",
        "dataVersion" = EXCLUDED."dataVersion"`
    summary.written += batch.length
    options.log?.(`regions batch ${index + 1}: ${summary.written}/${summary.rows}`)
  }

  summary.removedStale = await prisma.$executeRaw`
    DELETE FROM "Region" WHERE "dataVersion" <> ${version}
  `
  await markActive(prisma, {
    dataset: 'regions',
    version,
    rows: summary.rows,
    sha256: file.sha256,
    summary: { source: 'cahyadsn/wilayah + wilayah_boundaries', licence: 'MIT' },
  })
  await prisma.$executeRaw`ANALYZE "Region"`
  clearRegionCache()

  return summary
}

export async function importPlaces(
  prisma: PrismaClient,
  options: ImportOptions,
): Promise<ImportSummary> {
  const file = readCatalogFile(options.file)
  const version = checkFile(file, 'places', options.expectedSha256)
  const sources = Array.from(new Set(file.rows.map((row) => row.source)))
  const summary = createEmptySummary('places', version, file, options)
  if (options.dryRun) {
    return summary
  }

  const batchSize = options.batchSize ?? DEFAULT_PLACE_BATCH_SIZE
  for (const [index, batch] of chunkItems(file.rows, batchSize).entries()) {
    const column = (key: string) => batch.map((row) => nullIfEmpty(row[key]))
    await prisma.$executeRaw`
      INSERT INTO "PlaceCatalog" (
        id, source, "sourceId", category, subcategory, name, "nameAlt", brand,
        lat, lng, cell, "desaCode", "hoursRaw", website, "osmType", "osmId",
        score, licence, attribution, "derivedFromOsm", "firstSeen", "updatedAt",
        "isHidden", "dataVersion"
      )
      SELECT
        id, source, sid, category, subcategory, name, alt, brand,
        lat::float8, lng::float8, cell, desa, hours, website, otype, oid::bigint,
        score::int, licence, attribution, (derived = '1'), first::timestamptz,
        upd::timestamptz, (hidden = '1'), ver
      FROM unnest(
        ${column('id')}::text[],
        ${column('source')}::text[],
        ${column('source_id')}::text[],
        ${column('category')}::text[],
        ${column('subcategory')}::text[],
        ${column('name')}::text[],
        ${column('name_alt')}::text[],
        ${column('brand')}::text[],
        ${column('lat')}::text[],
        ${column('lng')}::text[],
        ${column('cell')}::text[],
        ${column('desa_code')}::text[],
        ${column('hours_raw')}::text[],
        ${column('website')}::text[],
        ${column('osm_type')}::text[],
        ${column('osm_id')}::text[],
        ${column('score')}::text[],
        ${column('licence')}::text[],
        ${column('attribution')}::text[],
        ${column('derived_from_osm')}::text[],
        ${column('first_seen')}::text[],
        ${column('updated_at')}::text[],
        ${column('is_hidden')}::text[],
        ${column('data_version')}::text[]
      ) AS t(
        id, source, sid, category, subcategory, name, alt, brand,
        lat, lng, cell, desa, hours, website, otype, oid,
        score, licence, attribution, derived, first, upd, hidden, ver
      )
      ON CONFLICT (id) DO UPDATE SET
        source = EXCLUDED.source,
        "sourceId" = EXCLUDED."sourceId",
        category = EXCLUDED.category,
        subcategory = EXCLUDED.subcategory,
        name = EXCLUDED.name,
        "nameAlt" = EXCLUDED."nameAlt",
        brand = EXCLUDED.brand,
        lat = EXCLUDED.lat,
        lng = EXCLUDED.lng,
        cell = EXCLUDED.cell,
        "desaCode" = EXCLUDED."desaCode",
        "hoursRaw" = EXCLUDED."hoursRaw",
        website = EXCLUDED.website,
        "osmType" = EXCLUDED."osmType",
        "osmId" = EXCLUDED."osmId",
        score = EXCLUDED.score,
        licence = EXCLUDED.licence,
        attribution = EXCLUDED.attribution,
        "derivedFromOsm" = EXCLUDED."derivedFromOsm",
        "firstSeen" = EXCLUDED."firstSeen",
        "updatedAt" = EXCLUDED."updatedAt",
        "isHidden" = EXCLUDED."isHidden",
        "dataVersion" = EXCLUDED."dataVersion"`
    summary.written += batch.length
    options.log?.(`places batch ${index + 1}: ${summary.written}/${summary.rows}`)
  }

  summary.removedStale = await prisma.$executeRaw`
    DELETE FROM "PlaceCatalog"
    WHERE source = ANY(${sources}::text[]) AND "dataVersion" <> ${version}
  `
  const licences = Array.from(new Set(file.rows.map((row) => row.licence)))
  await markActive(prisma, {
    dataset: `places-${sources.join('+')}`,
    version,
    rows: summary.rows,
    sha256: file.sha256,
    summary: { sources, licences },
  })
  await prisma.$executeRaw`ANALYZE "PlaceCatalog"`

  return summary
}

export async function importCampuses(
  prisma: PrismaClient,
  options: ImportOptions,
): Promise<ImportSummary> {
  const file = readCatalogFile(options.file)
  const version = checkFile(file, 'campuses', options.expectedSha256)
  const summary = createEmptySummary('campuses', version, file, options)
  if (options.dryRun) {
    return summary
  }

  const batchSize = options.batchSize ?? DEFAULT_CAMPUS_BATCH_SIZE
  for (const [index, batch] of chunkItems(file.rows, batchSize).entries()) {
    const column = (key: string) => batch.map((row) => nullIfEmpty(row[key]))
    await prisma.$executeRaw`
      INSERT INTO "Campus" (
        id, name, "shortName", city, lat, lng, "emailDomains", kind,
        "parentId", "pddiktiId", "osmId", "wikidataId", "desaCode",
        "gateLat", "gateLng", "coordMethod", "verifiedAt", website,
        aliases, "dataVersion", source, licence, "derivedFromOsm"
      )
      SELECT
        id, name, short, city, lat::float8, lng::float8,
        string_to_array(NULLIF(email, ''), '|'), kind, parent, pddikti,
        osm, wikidata, desa, glat::float8, glng::float8, method,
        verified::timestamptz, website,
        COALESCE(string_to_array(NULLIF(alias, ''), '|'), ARRAY[]::text[]),
        ver, src, lic, (src = 'osm')
      FROM unnest(
        ${column('id')}::text[],
        ${column('name')}::text[],
        ${column('short_name')}::text[],
        ${column('city')}::text[],
        ${column('lat')}::text[],
        ${column('lng')}::text[],
        ${column('email_domains')}::text[],
        ${column('kind')}::text[],
        ${column('parent_id')}::text[],
        ${column('pddikti_id')}::text[],
        ${column('osm_id')}::text[],
        ${column('wikidata_id')}::text[],
        ${column('desa_code')}::text[],
        ${column('gate_lat')}::text[],
        ${column('gate_lng')}::text[],
        ${column('coord_method')}::text[],
        ${column('verified_at')}::text[],
        ${column('website')}::text[],
        ${column('aliases')}::text[],
        ${column('data_version')}::text[],
        ${column('source')}::text[],
        ${column('licence')}::text[]
      ) AS t(
        id, name, short, city, lat, lng, email, kind, parent, pddikti,
        osm, wikidata, desa, glat, glng, method, verified, website,
        alias, ver, src, lic
      )
      ON CONFLICT (id) DO UPDATE SET
        kind = EXCLUDED.kind,
        "parentId" = COALESCE("Campus"."parentId", EXCLUDED."parentId"),
        "pddiktiId" = EXCLUDED."pddiktiId",
        "osmId" = EXCLUDED."osmId",
        "wikidataId" = EXCLUDED."wikidataId",
        "desaCode" = EXCLUDED."desaCode",
        "gateLat" = EXCLUDED."gateLat",
        "gateLng" = EXCLUDED."gateLng",
        "coordMethod" = EXCLUDED."coordMethod",
        "verifiedAt" = EXCLUDED."verifiedAt",
        website = EXCLUDED.website,
        aliases = EXCLUDED.aliases,
        "dataVersion" = EXCLUDED."dataVersion"`
    summary.written += batch.length
    options.log?.(`campuses batch ${index + 1}: ${summary.written}/${summary.rows}`)
  }

  const licences = Array.from(new Set(file.rows.map((row) => row.licence)))
  await markActive(prisma, {
    dataset: 'campuses',
    version,
    rows: summary.rows,
    sha256: file.sha256,
    summary: { licence: licences },
  })
  await prisma.$executeRaw`ANALYZE "Campus"`

  return summary
}

const IMPORTERS = {
  regions: importRegions,
  places: importPlaces,
  campuses: importCampuses,
}

export async function rollbackTo(
  prisma: PrismaClient,
  dataset: Dataset,
  file: string,
  log?: (line: string) => void,
): Promise<ImportSummary> {
  const importer = IMPORTERS[dataset]
  return importer(prisma, { file, log })
}
