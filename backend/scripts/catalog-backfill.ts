import '../src/env.ts'
import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import { attachPlaces, stampKosRegion } from '../src/placeCatalog.ts'

const shouldBackfillAll = process.argv.includes('--all')
const prisma = createPrisma(requireEnv('DATABASE_URL'))
try {
  const kosList = await prisma.kos.findMany({
    where: shouldBackfillAll ? {} : { desaCode: null },
    select: { id: true, name: true, lat: true, lng: true },
    orderBy: { id: 'asc' },
  })
  let located = 0
  let missed = 0
  for (const kos of kosList) {
    const stamped = await stampKosRegion(prisma, kos.id, { lat: kos.lat, lng: kos.lng })
    if (stamped.desaCode) {
      located++
    } else {
      missed++
    }
    await prisma.$transaction((tx) => attachPlaces(tx, kos.id))
  }
  console.log(`kos: ${kosList.length}, dengan wilayah: ${located}, tanpa wilayah: ${missed}`)
} finally {
  await prisma.$disconnect()
}
