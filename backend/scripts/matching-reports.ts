import '../src/env.ts'

import os from 'node:os'

import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import {
  actionReport,
  dismissReport,
  listOpenReports,
  ReportReviewError,
  showReport,
} from '../src/matching/safety.ts'

const SHOW_DEPTH = 6
const TIMESTAMP_LENGTH = 16

const [command, id, note] = process.argv.slice(2)
const reviewer = process.env.REVIEWER || os.userInfo().username
const prisma = createPrisma(requireEnv('DATABASE_URL'))

async function listReports() {
  const rows = await listOpenReports(prisma)
  const table = rows.map((row) => ({
    id: row.id,
    since: row.createdAt.toISOString().slice(0, TIMESTAMP_LENGTH),
    reason: row.reason,
    reporter: row.reporter,
    reported: row.reported,
    openAgainst: row.openAgainstReported,
    counts: row.countsForHide,
  }))
  console.table(table)
}

async function takeAction(reportId: string, reviewNote: string) {
  const result = await actionReport(prisma, reportId, { reviewer, note: reviewNote })
  console.log(`Actioned ${reportId}: closed ${result.closed} report(s), profile deactivated`)
}

async function dismiss(reportId: string) {
  const result = await dismissReport(prisma, reportId, { reviewer, note })
  const unhidden = result.cleared ? ' (profile un-hidden, still inactive until the user turns it on)' : ''
  console.log(`Dismissed ${reportId}${unhidden}`)
}

try {
  if (command === 'list') {
    await listReports()
  } else if (command === 'show' && id) {
    console.dir(await showReport(prisma, id), { depth: SHOW_DEPTH })
  } else if (command === 'action' && id && note) {
    await takeAction(id, note)
  } else if (command === 'dismiss' && id) {
    await dismiss(id)
  } else {
    console.error('Usage: list | show <id> | action <id> "note" | dismiss <id> ["note"]')
    process.exitCode = 2
  }
} catch (error) {
  if (!(error instanceof ReportReviewError)) {
    throw error
  }
  console.error(error.message)
  process.exitCode = 1
} finally {
  await prisma.$disconnect()
}
