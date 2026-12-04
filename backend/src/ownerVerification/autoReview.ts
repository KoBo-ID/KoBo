import type { PrismaClient } from '../db/client.ts'
import { beat, registerWorker, staleAfter } from '../health.ts'
import { startPeriodic, type StopWorker } from '../worker.ts'
import { approveOwner, ReviewError } from './review.ts'

const WORKER = 'owner-auto-review'
const TICK_MS = 5_000

export async function autoReviewOwners(prisma: PrismaClient, seconds: number, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - seconds * 1000)
  const waiting = await prisma.ownerProfile.findMany({ where: { verificationStatus: 'MENUNGGU' }, select: { userId: true }, take: 100 })
  let approved = 0
  for (const w of waiting) {
    const newest = await prisma.ownerDocument.findFirst({ where: { userId: w.userId, status: 'PENDING', deletedAt: null }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } })
    if (!newest || newest.createdAt > cutoff) continue
    try {
      await approveOwner(prisma, w.userId, { reviewer: 'auto-review' }, now)
      approved++
    } catch (e) {
      if (!(e instanceof ReviewError)) throw e
    }
  }
  return approved
}

export function startOwnerAutoReview(prisma: PrismaClient, seconds: number): StopWorker {
  registerWorker(WORKER, staleAfter(TICK_MS))
  return startPeriodic(WORKER, TICK_MS, async () => {
    await autoReviewOwners(prisma, seconds)
    beat(WORKER)
  })
}
