import '../src/env.ts'

import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import { placesNear } from '../src/placeCatalog.ts'
import { clearRegionCache, regionLookup } from '../src/regionLookup.ts'
import { kosRouter } from '../src/trpc/kos.ts'
import { campusRouter } from '../src/trpc/location.ts'
import { createCallerFactory } from '../src/trpc/trpc.ts'

const ITERATIONS = 200
const BYTES_PER_MEGABYTE = 1048576
const MEDIAN_QUANTILE = 0.5
const TAIL_QUANTILE = 0.95
const LABEL_WIDTH = 34
const DENSE_LAT_MIN = -6.45
const DENSE_LAT_MAX = -5.95
const DENSE_LNG_MIN = 106.5
const DENSE_LNG_MAX = 107.2
const SEARCH_LIMIT = 10

const databaseUrl = requireEnv('DATABASE_URL')
if (!/scratch/.test(databaseUrl)) {
  console.error(
    'Refusing to run: DATABASE_URL must point at a scratch database (name contains "scratch").',
  )
  process.exit(2)
}
const prisma = createPrisma(databaseUrl)

function quantile(sorted: number[], ratio: number): number {
  const value = sorted[Math.floor(sorted.length * ratio)]
  if (value === undefined) {
    throw new Error('Cannot compute quantile for empty durations')
  }

  return +value.toFixed(1)
}

function computeStats(durations: number[]) {
  const sorted = [...durations].sort((first, second) => first - second)
  const maxDuration = sorted.at(-1)
  if (maxDuration === undefined) {
    throw new Error('Cannot compute stats for empty durations')
  }

  return {
    p50: quantile(sorted, MEDIAN_QUANTILE),
    p95: quantile(sorted, TAIL_QUANTILE),
    max: +maxDuration.toFixed(1),
  }
}

async function benchmark<T>(label: string, run: (iteration: number) => Promise<T>): Promise<void> {
  const durations: number[] = []

  for (let i = 0; i < ITERATIONS; i++) {
    const startedAt = performance.now()
    await run(i)
    durations.push(performance.now() - startedAt)
  }

  console.log(label.padEnd(LABEL_WIDTH), JSON.stringify(computeStats(durations)))
}

const randomBetween = (min: number, max: number) => min + Math.random() * (max - min)
const randomDensePoint = () => {
  return {
    lat: randomBetween(DENSE_LAT_MIN, DENSE_LAT_MAX),
    lng: randomBetween(DENSE_LNG_MIN, DENSE_LNG_MAX),
  }
}

try {
  const context = { prisma } as never
  const campus = createCallerFactory(campusRouter)(context)
  const kos = createCallerFactory(kosRouter)({
    prisma,
    storage: { publicUrl: () => '' },
    getSession: async () => null,
  } as never)
  const codeRows = await prisma.$queryRaw<{ code: string }[]>`
    SELECT code FROM "Region" WHERE level = 3 ORDER BY random() LIMIT ${ITERATIONS}
  `
  const codes = codeRows.map((row) => row.code)

  await benchmark('placesNear (14 categories)', () => placesNear(prisma, randomDensePoint()))
  clearRegionCache()
  await benchmark('regionLookup (cold)', () => regionLookup(prisma, randomDensePoint()))
  await benchmark('campus.search "universitas"', () => {
    return campus.search({ q: 'universitas', limit: SEARCH_LIMIT })
  })
  await benchmark('campus.search "binus"', () => {
    return campus.search({ q: 'binus', limit: SEARCH_LIMIT })
  })
  await benchmark('kos.search regionCode (kecamatan)', (iteration) => {
    const regionCode = codes[iteration % codes.length]
    if (!regionCode) {
      throw new Error('No kecamatan region codes available for benchmark')
    }
    return kos.search({ regionCode })
  })

  const memory = process.memoryUsage()
  console.log(
    'rss MB',
    Math.round(memory.rss / BYTES_PER_MEGABYTE),
    'heapUsed MB',
    Math.round(memory.heapUsed / BYTES_PER_MEGABYTE),
  )
} finally {
  await prisma.$disconnect()
}
