import '../src/env.ts'
import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import { rollbackTo } from './catalog/import.ts'
import type { Dataset } from './catalog/import.ts'

const LIST_LIMIT = 30

const [first, file] = process.argv.slice(2)
const prisma = createPrisma(requireEnv('DATABASE_URL'))
try {
  if (first === 'list') {
    const metas = await prisma.catalogMeta.findMany({
      orderBy: { loadedAt: 'desc' },
      take: LIST_LIMIT,
    })
    const table = metas.map((meta) => ({
      version: meta.version,
      status: meta.status,
      rows: meta.rowCount,
      loadedAt: meta.loadedAt.toISOString(),
    }))
    console.table(table)
  } else if ((first === 'regions' || first === 'places' || first === 'campuses') && file) {
    console.log(JSON.stringify(await rollbackTo(prisma, first as Dataset, file, console.log)))
  } else {
    console.error('Usage: list | <regions|places|campuses> <file>')
    process.exitCode = 2
  }
} finally {
  await prisma.$disconnect()
}
