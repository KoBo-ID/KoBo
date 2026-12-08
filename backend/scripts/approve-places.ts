import '../src/env.ts'
import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import { attachPlaces } from '../src/placeCatalog.ts'

const [command, id] = process.argv.slice(2)
const prisma = createPrisma(requireEnv('DATABASE_URL'))

async function listPending() {
  const rows = await prisma.ownerPlace.findMany({
    where: { status: 'pending' },
    orderBy: { createdAt: 'asc' },
    include: { kos: { select: { name: true, city: true } } },
  })
  const table = rows.map((row) => ({
    id: row.id,
    since: row.createdAt.toISOString().slice(0, 10),
    kos: `${row.kos.name} (${row.kos.city})`,
    category: row.category,
    name: row.name,
    note: row.note,
  }))
  console.table(table)
}

async function decide(placeId: string, isApprove: boolean) {
  const row = await prisma.ownerPlace.findUnique({ where: { id: placeId } })
  if (!row || row.status !== 'pending') {
    console.log(`Tidak ada tempat pending dengan id ${placeId}`)
    process.exitCode = 1
    return
  }

  await prisma.$transaction(async (tx) => {
    await tx.ownerPlace.update({
      where: { id: placeId },
      data: { status: isApprove ? 'approved' : 'rejected' },
    })
    if (isApprove) {
      await attachPlaces(tx, row.kosId)
    }
  })
  console.log(`${isApprove ? 'Disetujui' : 'Ditolak'}: ${row.name}`)
}

try {
  if (command === 'list') {
    await listPending()
  } else if ((command === 'approve' || command === 'reject') && id) {
    await decide(id, command === 'approve')
  } else {
    console.error('Usage: list | approve <id> | reject <id>')
    process.exitCode = 2
  }
} finally {
  await prisma.$disconnect()
}
