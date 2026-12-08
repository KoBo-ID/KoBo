import '../env.ts'
import { requireEnv } from '../env.ts'
import { attachPlaces, stampKosRegion } from '../placeCatalog.ts'
import { createPrisma } from './client.ts'
import { resetDb } from './seed.ts'

const prisma = createPrisma(requireEnv('DATABASE_URL'))
try {
  const startedAt = Date.now()
  await resetDb(prisma)
  console.log(`seeded in ${Date.now() - startedAt} ms`)

  if ((await prisma.region.count()) > 0) {
    const kosList = await prisma.kos.findMany({ select: { id: true, lat: true, lng: true } })
    for (const kos of kosList) {
      await stampKosRegion(prisma, kos.id, { lat: kos.lat, lng: kos.lng })
      await prisma.$transaction((tx) => attachPlaces(tx, kos.id))
    }
    console.log(`located ${kosList.length} kos from the catalogue`)
  }
} finally {
  await prisma.$disconnect()
}
