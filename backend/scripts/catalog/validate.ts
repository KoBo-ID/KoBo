export const ID_RE = /^(reg|cmp|poi)-[a-z0-9]+-[a-z0-9]+$/
export const REGION_CODE_RE = /^\d{2}(\.\d{2}){0,2}(\.\d{4})?$/
const LAT_BOUNDS = [-11.5, 6.5] as const
const LNG_BOUNDS = [94.5, 141.5] as const
const FIRST_DATA_ROW = 2

export const REGION_COLUMNS = [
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
export const PLACE_COLUMNS = [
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
export const CAMPUS_COLUMNS = [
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
export const PLACE_CATEGORIES_OK = new Set([
  'food',
  'minimarket',
  'laundry',
  'print',
  'atm',
  'pharmacy',
  'clinic',
  'hospital',
  'worship',
  'gym',
  'cafe',
  'transit',
  'pasar',
  'police',
])

export interface Problem {
  row: number
  field: string
  message: string
}

type CsvRow = Record<string, string>

const isInIndonesia = (lat: number, lng: number) => {
  const isLatValid = lat >= LAT_BOUNDS[0] && lat <= LAT_BOUNDS[1]
  const isLngValid = lng >= LNG_BOUNDS[0] && lng <= LNG_BOUNDS[1]
  return isLatValid && isLngValid
}
const parseNumber = (text: string) => (text.trim() === '' ? NaN : Number(text))
const readField = (row: CsvRow, key: string): string => row[key] ?? ''

function findMissingColumns(have: string[], need: string[]): Problem[] {
  const missing = need.filter((column) => !have.includes(column))
  return missing.map((column) => ({ row: 0, field: column, message: 'kolom wajib tidak ada' }))
}

function checkRegionRow(
  row: CsvRow,
  rowNumber: number,
  seen: Set<string>,
  problems: Problem[],
): void {
  const code = readField(row, 'code')
  const lat = readField(row, 'lat')
  const lng = readField(row, 'lng')

  if (!REGION_CODE_RE.test(code)) {
    problems.push({ row: rowNumber, field: 'code', message: `kode tidak valid: ${code}` })
  }
  if (seen.has(code)) {
    problems.push({ row: rowNumber, field: 'code', message: `kode ganda: ${code}` })
  }
  seen.add(code)
  if (Number(row.level) !== code.split('.').length) {
    problems.push({ row: rowNumber, field: 'level', message: 'level tidak cocok dengan kode' })
  }
  if (!row.name) {
    problems.push({ row: rowNumber, field: 'name', message: 'nama kosong' })
  }
  if (!row.licence) {
    problems.push({ row: rowNumber, field: 'licence', message: 'lisensi kosong' })
  }
  if (!isInIndonesia(parseNumber(lat), parseNumber(lng))) {
    problems.push({ row: rowNumber, field: 'lat/lng', message: 'koordinat di luar Indonesia' })
  }
  if (row.polygon) {
    checkPolygon(row.polygon, rowNumber, problems)
  }
}

function checkPolygon(polygon: string, rowNumber: number, problems: Problem[]): void {
  try {
    const geometry = JSON.parse(polygon) as { type?: string; coordinates?: unknown }
    if (geometry.type !== 'MultiPolygon' || !Array.isArray(geometry.coordinates)) {
      problems.push({ row: rowNumber, field: 'polygon', message: 'bukan MultiPolygon' })
    }
  } catch {
    problems.push({ row: rowNumber, field: 'polygon', message: 'JSON rusak' })
  }
}

export function validateRegions(columns: string[], rows: CsvRow[]): Problem[] {
  const problems = findMissingColumns(columns, REGION_COLUMNS)
  if (problems.length) {
    return problems
  }

  const seen = new Set<string>()
  rows.forEach((row, index) => {
    checkRegionRow(row, index + FIRST_DATA_ROW, seen, problems)
  })

  return problems
}

function checkPlaceRow(
  row: CsvRow,
  rowNumber: number,
  seen: Set<string>,
  problems: Problem[],
): void {
  const id = readField(row, 'id')
  const category = readField(row, 'category')
  const lat = readField(row, 'lat')
  const lng = readField(row, 'lng')
  const score = readField(row, 'score')
  const sourceId = readField(row, 'source_id')

  if (!ID_RE.test(id)) {
    problems.push({ row: rowNumber, field: 'id', message: `id tidak valid: ${id}` })
  }
  if (seen.has(id)) {
    problems.push({ row: rowNumber, field: 'id', message: `id ganda: ${id}` })
  }
  seen.add(id)
  if (!PLACE_CATEGORIES_OK.has(category)) {
    problems.push({
      row: rowNumber,
      field: 'category',
      message: `kategori tidak dikenal: ${category}`,
    })
  }
  if (!row.name) {
    problems.push({ row: rowNumber, field: 'name', message: 'nama kosong' })
  }
  if (!row.licence) {
    problems.push({ row: rowNumber, field: 'licence', message: 'lisensi kosong' })
  }
  if (!row.attribution) {
    problems.push({ row: rowNumber, field: 'attribution', message: 'atribusi kosong' })
  }
  if (!isInIndonesia(parseNumber(lat), parseNumber(lng))) {
    problems.push({ row: rowNumber, field: 'lat/lng', message: 'koordinat di luar Indonesia' })
  }
  if (!Number.isInteger(parseNumber(score))) {
    problems.push({ row: rowNumber, field: 'score', message: 'skor bukan bilangan bulat' })
  }
  const isOsm = row.source === 'osm'
  if ((row.derived_from_osm === '1') !== isOsm) {
    problems.push({
      row: rowNumber,
      field: 'derived_from_osm',
      message: 'derived_from_osm tidak konsisten dengan source',
    })
  }
  if (isOsm && !/^[nwr]\d+$/.test(sourceId)) {
    problems.push({ row: rowNumber, field: 'source_id', message: 'source_id OSM tidak valid' })
  }
}

export function validatePlaces(columns: string[], rows: CsvRow[]): Problem[] {
  const problems = findMissingColumns(columns, PLACE_COLUMNS)
  if (problems.length) {
    return problems
  }

  const seen = new Set<string>()
  rows.forEach((row, index) => {
    checkPlaceRow(row, index + FIRST_DATA_ROW, seen, problems)
  })

  return problems
}

function checkCampusRow(
  row: CsvRow,
  rowNumber: number,
  seen: Set<string>,
  problems: Problem[],
): void {
  const id = readField(row, 'id')
  const licence = readField(row, 'licence')
  const lat = readField(row, 'lat')
  const lng = readField(row, 'lng')
  const gateLng = readField(row, 'gate_lng')

  if (!id) {
    problems.push({ row: rowNumber, field: 'id', message: 'id kosong' })
  }
  if (seen.has(id)) {
    problems.push({ row: rowNumber, field: 'id', message: `id ganda: ${id}` })
  }
  seen.add(id)
  if (!row.name) {
    problems.push({ row: rowNumber, field: 'name', message: 'nama kosong' })
  }
  if (!licence) {
    problems.push({ row: rowNumber, field: 'licence', message: 'lisensi kosong' })
  }
  if (!row.source) {
    problems.push({ row: rowNumber, field: 'source', message: 'source kosong' })
  }
  if (row.source === 'osm' && !licence.startsWith('ODbL')) {
    problems.push({ row: rowNumber, field: 'licence', message: 'baris OSM harus berlisensi ODbL' })
  }
  if (!isInIndonesia(parseNumber(lat), parseNumber(lng))) {
    problems.push({ row: rowNumber, field: 'lat/lng', message: 'koordinat di luar Indonesia' })
  }
  if ((row.gate_lat === '') !== (row.gate_lng === '')) {
    problems.push({
      row: rowNumber,
      field: 'gate',
      message: 'gate_lat dan gate_lng harus berpasangan',
    })
  }
  if (row.gate_lat && !isInIndonesia(parseNumber(row.gate_lat), parseNumber(gateLng))) {
    problems.push({ row: rowNumber, field: 'gate', message: 'gerbang di luar Indonesia' })
  }
}

export function validateCampuses(columns: string[], rows: CsvRow[]): Problem[] {
  const problems = findMissingColumns(columns, CAMPUS_COLUMNS)
  if (problems.length) {
    return problems
  }

  const seen = new Set<string>()
  rows.forEach((row, index) => {
    checkCampusRow(row, index + FIRST_DATA_ROW, seen, problems)
  })

  return problems
}
