import '../src/env.ts'
import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'

const LIST_LIMIT = 500

const [command, campusId, label] = process.argv.slice(2)
const prisma = createPrisma(requireEnv('DATABASE_URL'))

async function listAffiliations() {
  const rows = await prisma.campusAffiliation.findMany({
    orderBy: { createdAt: 'asc' },
    take: LIST_LIMIT,
  })
  const table = rows.map((row) => ({
    campusId: row.campusId,
    label: row.label,
    active: row.active,
  }))
  console.table(table)
}

async function addAffiliation(id: string, affiliationLabel: string) {
  const campus = await prisma.campus.findUnique({ where: { id }, select: { id: true } })
  if (!campus) {
    console.error(`Campus ${id} not found.`)
    process.exitCode = 1
    return
  }

  await prisma.campusAffiliation.upsert({
    where: { campusId: id },
    create: { campusId: id, label: affiliationLabel },
    update: { label: affiliationLabel, active: true },
  })
  console.log(`Added ${id} (${affiliationLabel})`)
}

async function removeAffiliation(id: string) {
  const result = await prisma.campusAffiliation.updateMany({
    where: { campusId: id },
    data: { active: false },
  })
  if (result.count === 0) {
    console.error(`Campus ${id} is not on the list.`)
    process.exitCode = 1
    return
  }

  console.log(`Deactivated ${id}`)
}

try {
  if (command === 'list') {
    await listAffiliations()
  } else if (command === 'add' && campusId && label) {
    await addAffiliation(campusId, label)
  } else if (command === 'remove' && campusId) {
    await removeAffiliation(campusId)
  } else {
    console.error('Usage: list | add <campusId> "<label>" | remove <campusId>')
    process.exitCode = 2
  }
} finally {
  await prisma.$disconnect()
}
