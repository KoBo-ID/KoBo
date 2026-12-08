import type { PrismaClient } from '../db/client.ts'
import { beat, registerWorker, staleAfter } from '../health.ts'
import { startPeriodic, type StopWorker } from '../worker.ts'
import { approveOwner, ReviewError } from './review.ts'

const WORKER_NAME = 'owner-auto-review'
const TICK_MS = 5_000
const MS_PER_SECOND = 1_000
const MAX_BATCH_SIZE = 100

export async function autoReviewOwners(
  prisma: PrismaClient,
  seconds: number,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - seconds * MS_PER_SECOND)
  const waitingOwners = await prisma.ownerProfile.findMany({
    where: { verificationStatus: 'MENUNGGU' },
    select: { userId: true },
    take: MAX_BATCH_SIZE,
  })
  let approvedCount = 0

  for (const owner of waitingOwners) {
    const newestDocument = await prisma.ownerDocument.findFirst({
      where: { userId: owner.userId, status: 'PENDING', deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })
    if (!newestDocument || newestDocument.createdAt > cutoff) {
      continue
    }

    try {
      await approveOwner(prisma, owner.userId, { reviewer: 'auto-review' }, now)
      approvedCount++
    } catch (error) {
      if (!(error instanceof ReviewError)) {
        throw error
      }
    }
  }

  return approvedCount
}

export function startOwnerAutoReview(prisma: PrismaClient, seconds: number): StopWorker {
  registerWorker(WORKER_NAME, staleAfter(TICK_MS))
  return startPeriodic(WORKER_NAME, TICK_MS, async () => {
    await autoReviewOwners(prisma, seconds)
    beat(WORKER_NAME)
  })
}
