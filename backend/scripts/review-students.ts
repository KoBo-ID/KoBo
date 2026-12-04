import '../src/env.ts'
import os from 'node:os'
import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import { storageFromEnv } from '../src/storage.ts'
import { approveDocument, KTM_REJECT_REASONS, listPending, rejectDocument, resetKtmAttempts, ReviewError, showDocument } from '../src/studentVerification/review.ts'

const [cmd, id, third, fourth] = process.argv.slice(2)
const reviewer = process.env.REVIEWER || os.userInfo().username
const prisma = createPrisma(requireEnv('DATABASE_URL'))
try {
  if (cmd === 'list') {
    const rows = await listPending(prisma)
    console.table(rows.map((r) => ({ id: r.id, since: r.createdAt.toISOString().slice(0, 16), email: r.email, name: r.name, campus: r.campus, nim: r.nim })))
  } else if (cmd === 'show' && id) {
    const d = await showDocument(prisma, storageFromEnv(), id)
    console.log({ ...d, createdAt: d.createdAt.toISOString() })
    console.log('The link expires in 120 seconds.')
  } else if (cmd === 'approve' && id && third) {
    const r = await approveDocument(prisma, id, { reviewer, validUntil: third })
    console.log(`Approved ${id}: verified until ${r.until.toISOString()}`)
  } else if (cmd === 'reject' && id && third) {
    await rejectDocument(prisma, id, { reviewer, reason: third, note: fourth })
    console.log(`Rejected ${id}`)
  } else if (cmd === 'reset' && id) {
    console.log(`Reset ${await resetKtmAttempts(prisma, id)} rejection(s) for user ${id}`)
  } else {
    console.error('Usage: list | show <id> | approve <id> <YYYY-MM-DD> | reject <id> <CODE> ["catatan"] | reject <id> "<reason>" | reset <userId>')
    console.error(`Codes: ${Object.keys(KTM_REJECT_REASONS).join(', ')}`)
    process.exitCode = 2
  }
} catch (e) {
  if (e instanceof ReviewError) {
    console.error(e.message)
    process.exitCode = 1
  } else throw e
} finally {
  await prisma.$disconnect()
}
