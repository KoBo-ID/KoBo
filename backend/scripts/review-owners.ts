import '../src/env.ts'

import os from 'node:os'

import { OWNER_DOC_KINDS, type OwnerDocKind } from '@kobo/shared/schemas'

import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'
import {
  approveOwner,
  isRejectCode,
  listPendingOwners,
  OWNER_REJECT_REASONS,
  rejectOwner,
  resetOwner,
  ReviewError,
  showOwner,
} from '../src/ownerVerification/review.ts'
import { storageFromEnv } from '../src/storage.ts'

const KINDS_FLAG_PREFIX = '--kinds='
const TIMESTAMP_LENGTH = 16

const args = process.argv.slice(2)
const kindsFlag = args.find((arg) => arg.startsWith(KINDS_FLAG_PREFIX))
const positional = args.filter((arg) => !arg.startsWith(KINDS_FLAG_PREFIX))
const [command, userId, third, fourth] = positional
const reviewer = process.env.REVIEWER || os.userInfo().username
const prisma = createPrisma(requireEnv('DATABASE_URL'))

async function listOwners() {
  const rows = await listPendingOwners(prisma)
  const table = rows.map((row) => ({
    userId: row.userId,
    since: row.since.toISOString().slice(0, TIMESTAMP_LENGTH),
    email: row.email,
    name: row.name,
    role: row.ownershipType,
    attempts: row.attempts,
    docs: row.kinds.join(','),
  }))
  console.table(table)
}

async function showOwnerDetails(id: string) {
  const owner = await showOwner(prisma, storageFromEnv(), id)
  console.log({ ...owner, documents: undefined })

  for (const document of owner.documents) {
    const createdAt = document.createdAt.toISOString()
    console.log(`${document.kind} [${document.status}] ${createdAt}\n  ${document.url}`)
  }

  console.log('The links expire in 120 seconds.')
}

function parseKinds(): string[] | undefined {
  if (!kindsFlag) {
    return undefined
  }

  const names = kindsFlag.slice(KINDS_FLAG_PREFIX.length).split(',')
  return names.map((name) => name.trim())
}

async function rejectWithCode(id: string, code: string) {
  if (!isRejectCode(code)) {
    const validCodes = Object.keys(OWNER_REJECT_REASONS).join(', ')
    throw new ReviewError(`Unknown code. Use one of: ${validCodes}`)
  }

  const kinds = parseKinds()
  const knownKinds = OWNER_DOC_KINDS as readonly string[]
  const unknown = kinds?.find((kind) => !knownKinds.includes(kind))
  if (unknown) {
    throw new ReviewError(`Unknown document kind ${unknown}. Use: ${OWNER_DOC_KINDS.join(', ')}`)
  }

  await rejectOwner(prisma, id, {
    reviewer,
    code,
    note: fourth,
    kinds: kinds as OwnerDocKind[] | undefined,
  })
  console.log(`Rejected ${id} (${code})`)
}

try {
  if (command === 'list') {
    await listOwners()
  } else if (command === 'show' && userId) {
    await showOwnerDetails(userId)
  } else if (command === 'approve' && userId) {
    await approveOwner(prisma, userId, { reviewer })
    console.log(`Approved ${userId}`)
  } else if (command === 'reject' && userId && third) {
    await rejectWithCode(userId, third)
  } else if (command === 'reset' && userId) {
    await resetOwner(prisma, userId)
    console.log(`Attempts reset for ${userId}`)
  } else {
    console.error(
      'Usage: list | show <userId> | approve <userId> | reject <userId> <CODE> ["note"] [--kinds=KTP,SHM] | reset <userId>',
    )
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
