import '../src/env.ts'

import { readFileSync } from 'node:fs'

import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import { nearestCampuses } from '../src/placeCatalog.ts'
import { regionLookup, sameRegionName } from '../src/regionLookup.ts'
import { parseCsv } from './catalog/files.ts'

const NEAREST_CAMPUS_COUNT = 3

interface SplitTally {
  total: number
  kabKota: number
  kecamatan: number
  kelurahanTotal: number
  kelurahan: number
}

const filePath = process.argv[2]
if (!filePath) {
  console.error('Usage: catalog:golden <golden.csv>')
  process.exit(2)
}

const [headerRow, ...body] = parseCsv(readFileSync(filePath, 'utf8'))
if (!headerRow) {
  console.error('Golden CSV file is empty.')
  process.exit(2)
}

const rows = body.map((cells) => {
  return Object.fromEntries(headerRow.map((column, index) => [column, cells[index] ?? '']))
})
const prisma = createPrisma(requireEnv('DATABASE_URL'))

function isSameName(actual: string | undefined, expected: string): boolean {
  return sameRegionName(actual ?? '', expected)
}

function formatKelurahanFlag(isKelurahanOk: boolean | null): string {
  if (isKelurahanOk === null) {
    return '-  '
  }
  return isKelurahanOk ? 'OK ' : 'NO '
}

const tally: Record<string, SplitTally> = {}
try {
  for (const row of rows) {
    const point = { lat: Number(row.lat), lng: Number(row.lng) }
    const region = await regionLookup(prisma, point)
    const expectedKabKota = row.expected_kabkota ?? ''
    const expectedKecamatan = row.expected_kecamatan ?? ''
    const isKabKotaOk = isSameName(region?.kabKota?.name, expectedKabKota)
    const isKecamatanOk = isSameName(region?.kecamatan.name, expectedKecamatan)
    const isKelurahanOk = row.expected_kelurahan
      ? isSameName(region?.desa?.name, row.expected_kelurahan)
      : null
    const nearest = row.nearest_campus_expected
      ? await nearestCampuses(prisma, point, NEAREST_CAMPUS_COUNT)
      : []
    const campusIds = nearest.map((campus) => campus.id)
    const split = row.split ?? ''
    const splitTally = (tally[split] ??= {
      total: 0,
      kabKota: 0,
      kecamatan: 0,
      kelurahanTotal: 0,
      kelurahan: 0,
    })
    splitTally.total++
    if (isKabKotaOk) {
      splitTally.kabKota++
    }
    if (isKecamatanOk) {
      splitTally.kecamatan++
    }
    if (isKelurahanOk !== null) {
      splitTally.kelurahanTotal++
      if (isKelurahanOk) {
        splitTally.kelurahan++
      }
    }

    const kecamatanName = region?.kecamatan.name ?? '(none)'
    const kabKotaName = region?.kabKota?.name ?? ''
    const desaName = region?.desa?.name ?? ''
    const confidence = region?.confidence ?? ''
    const actualSummary = `${kecamatanName} / ${kabKotaName} / ${desaName} [${confidence}]`
    const expectedSummary = `${expectedKecamatan} / ${expectedKabKota} / ${row.expected_kelurahan}`
    let campusNote = ''
    if (row.nearest_campus_expected) {
      const campusFlag = campusIds.includes(row.nearest_campus_expected) ? 'OK' : 'NO'
      campusNote = `\tcampus ${campusFlag} ${campusIds.join(',')}`
    }
    const flags =
      `kec ${isKecamatanOk ? 'OK ' : 'NO '}` +
      `\tkab ${isKabKotaOk ? 'OK ' : 'NO '}` +
      `\tkel ${formatKelurahanFlag(isKelurahanOk)}`
    console.log(
      `${row.id}\t${split}\t${flags}\tgot: ${actualSummary}\twant: ${expectedSummary}${campusNote}`,
    )
  }

  for (const [split, splitTally] of Object.entries(tally)) {
    const { total, kecamatan, kabKota, kelurahan, kelurahanTotal } = splitTally
    const kecamatanPercent = ((100 * kecamatan) / total).toFixed(0)
    const kelurahanPercent = kelurahanTotal
      ? ` (${((100 * kelurahan) / kelurahanTotal).toFixed(0)}%)`
      : ''
    const kecamatanSummary = `kecamatan ${kecamatan}/${total} (${kecamatanPercent}%)`
    const kabKotaSummary = `kab/kota ${kabKota}/${total}`
    const kelurahanSummary = `kelurahan ${kelurahan}/${kelurahanTotal}${kelurahanPercent}`
    console.log(
      `${split}: n=${total} ${kecamatanSummary}, ${kabKotaSummary}, ${kelurahanSummary}`,
    )
  }
} finally {
  await prisma.$disconnect()
}
