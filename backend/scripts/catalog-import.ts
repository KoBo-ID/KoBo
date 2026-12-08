import '../src/env.ts'

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import {
  CatalogImportError,
  importCampuses,
  importPlaces,
  importRegions,
} from './catalog/import.ts'
import type { ImportSummary } from './catalog/import.ts'

const args = process.argv.slice(2)
const flags = new Set(args.filter((arg) => arg.startsWith('--')))
const positional = args.filter((arg) => !arg.startsWith('--'))
const isDryRun = flags.has('--dry-run')
const shaArg = args.find((arg) => arg.startsWith('--sha256='))
const sha = shaArg?.slice('--sha256='.length)
const [what, target] = positional

const log = (line: string) => console.log(line)
const prisma = createPrisma(requireEnv('DATABASE_URL'))

function pick(dir: string, prefix: string): string[] {
  if (!existsSync(dir)) {
    return []
  }
  const matching = readdirSync(dir).filter((name) => {
    return name.startsWith(prefix) && /\.csv(\.gz)?$/.test(name)
  })
  const sorted = matching.sort()
  return sorted.map((name) => join(dir, name))
}

async function importAll(
  dir: string,
  options: { dryRun: boolean; expectedSha256: string | undefined; log: typeof log },
): Promise<ImportSummary[]> {
  const summaries: ImportSummary[] = []
  const importers = [
    ['region', importRegions],
    ['campus', importCampuses],
    ['places', importPlaces],
  ] as const
  for (const [name, importer] of importers) {
    const files = pick(dir, name)
    for (const file of files) {
      summaries.push(await importer(prisma, { ...options, file }))
    }
    if (files.length === 0) {
      log(`(lewati ${name}: tidak ada file di ${dir})`)
    }
  }
  return summaries
}

async function run(): Promise<ImportSummary[]> {
  const options = { dryRun: isDryRun, expectedSha256: sha, log }
  if (what === 'regions' && target) {
    return [await importRegions(prisma, { ...options, file: target })]
  }
  if (what === 'places' && target) {
    return [await importPlaces(prisma, { ...options, file: target })]
  }
  if (what === 'campuses' && target) {
    return [await importCampuses(prisma, { ...options, file: target })]
  }
  if (what === 'all') {
    const dir = target ?? join(import.meta.dirname, '..', 'data', 'catalog')
    return importAll(dir, options)
  }
  console.error(
    'Usage: regions|places|campuses <file> [--dry-run] [--sha256=<hex>]  |  all [dir] [--dry-run]',
  )
  process.exitCode = 2
  return []
}

try {
  const results = await run()
  for (const result of results) {
    console.log(JSON.stringify(result))
  }
} catch (error) {
  if (!(error instanceof CatalogImportError)) {
    throw error
  }
  console.error(`GAGAL: ${error.message}`)
  process.exitCode = 1
} finally {
  await prisma.$disconnect()
}
