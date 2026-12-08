import { addDays, todayWIB } from '@kobo/shared/domain'

import type { PrismaClient } from '../db/client.ts'
import { beat, registerWorker, staleAfter } from '../health.ts'
import { startPeriodic, type StopWorker } from '../worker.ts'
import { approveDocument, ReviewError } from './review.ts'

const WORKER_NAME = 'ktm-auto-review'
const TICK_MS = 15_000
const MS_PER_SECOND = 1000
const MAX_VALIDITY_DAYS = 364
const BATCH_SIZE = 50

function resolveValidUntil(
  claimedValidUntil: Date | null,
  today: string,
  maxValidUntil: string,
): string {
  const claimed = claimedValidUntil?.toISOString().slice(0, 10)
  if (!claimed || claimed < today) {
    return maxValidUntil
  }

  return claimed > maxValidUntil ? maxValidUntil : claimed
}

export async function autoReviewKtm(
  prisma: PrismaClient,
  seconds: number,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - seconds * MS_PER_SECOND)
  const today = todayWIB(now)
  const maxValidUntil = addDays(today, MAX_VALIDITY_DAYS)
  const waitingDocuments = await prisma.studentDocument.findMany({
    where: { kind: 'KTM', status: 'PENDING', deletedAt: null, createdAt: { lte: cutoff } },
    orderBy: { createdAt: 'asc' },
    take: BATCH_SIZE,
    select: { id: true, claimedValidUntil: true },
  })

  let approved = 0
  for (const document of waitingDocuments) {
    const validUntil = resolveValidUntil(document.claimedValidUntil, today, maxValidUntil)
    try {
      await approveDocument(prisma, document.id, { reviewer: 'auto-review', validUntil }, now)
      approved++
    } catch (error) {
      if (!(error instanceof ReviewError)) {
        throw error
      }
    }
  }

  return approved
}

export function startKtmAutoReview(prisma: PrismaClient, seconds: number): StopWorker {
  registerWorker(WORKER_NAME, staleAfter(TICK_MS))
  return startPeriodic(WORKER_NAME, TICK_MS, async () => {
    await autoReviewKtm(prisma, seconds)
    beat(WORKER_NAME)
  })
}
