import '../src/env.ts'

import os from 'node:os'

import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import { storageFromEnv } from '../src/storage.ts'
import {
  approveDocument,
  KTM_REJECT_REASONS,
  listPending,
  rejectDocument,
  resetKtmAttempts,
  ReviewError,
  showDocument,
} from '../src/studentVerification/review.ts'

const TIMESTAMP_LENGTH = 16

const [command, id, third, fourth] = process.argv.slice(2)
const reviewer = process.env.REVIEWER || os.userInfo().username
const prisma = createPrisma(requireEnv('DATABASE_URL'))

async function listDocuments() {
  const rows = await listPending(prisma)
  const table = rows.map((row) => ({
    id: row.id,
    since: row.createdAt.toISOString().slice(0, TIMESTAMP_LENGTH),
    email: row.email,
    name: row.name,
    campus: row.campus,
    nim: row.nim,
  }))
  console.table(table)
}

try {
  if (command === 'list') {
    await listDocuments()
  } else if (command === 'show' && id) {
    const document = await showDocument(prisma, storageFromEnv(), id)
    console.log({ ...document, createdAt: document.createdAt.toISOString() })
    console.log('The link expires in 120 seconds.')
  } else if (command === 'approve' && id && third) {
    const approved = await approveDocument(prisma, id, { reviewer, validUntil: third })
    console.log(`Approved ${id}: verified until ${approved.until.toISOString()}`)
  } else if (command === 'reject' && id && third) {
    await rejectDocument(prisma, id, { reviewer, reason: third, note: fourth })
    console.log(`Rejected ${id}`)
  } else if (command === 'reset' && id) {
    console.log(`Reset ${await resetKtmAttempts(prisma, id)} rejection(s) for user ${id}`)
  } else {
    console.error(
      'Usage: list | show <id> | approve <id> <YYYY-MM-DD> | reject <id> <CODE> ["catatan"] | reject <id> "<reason>" | reset <userId>',
    )
    console.error(`Codes: ${Object.keys(KTM_REJECT_REASONS).join(', ')}`)
    process.exitCode = 2
  }
} catch (error) {
  if (!(error instanceof ReviewError)) {
    throw error
  }
  console.error(error.message)
  process.exitCode = 1
} finally {
  await prisma.$disconnect()
}
