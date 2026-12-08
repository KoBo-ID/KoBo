import '../src/env.ts'
import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import { listStuckRefunds, requeueRefund, resolveRefund } from '../src/payment/refunds.ts'

const [command, refundId, outcome] = process.argv.slice(2)
const isResolveOutcome = outcome === 'succeeded' || outcome === 'failed'
const prisma = createPrisma(requireEnv('DATABASE_URL'))
try {
  if (command === 'list') {
    console.table(await listStuckRefunds(prisma))
  } else if (command === 'resolve' && refundId && isResolveOutcome) {
    const status = outcome === 'succeeded' ? 'SUCCEEDED' : 'FAILED'
    console.log(await resolveRefund(prisma, refundId, status))
  } else if (command === 'requeue' && refundId) {
    const confirmNotRefunded = process.argv.includes('--confirm-not-refunded')
    console.log(await requeueRefund(prisma, refundId, { confirmNotRefunded }))
  } else {
    console.error(
      'Usage: list | resolve <refundId> succeeded|failed | requeue <refundId> --confirm-not-refunded',
    )
    process.exitCode = 2
  }
} finally {
  await prisma.$disconnect()
}
