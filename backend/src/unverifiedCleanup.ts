import { Cron } from 'croner'

import type { PrismaClient } from './db/client.ts'
import { beat, DAILY_STALE_MS, registerWorker } from './health.ts'

export const UNVERIFIED_MAX_AGE_DAYS = 7
export const UNVERIFIED_CLEANUP_CRON = '40 4 * * *'

const MS_PER_DAY = 86_400_000

export async function purgeUnverifiedUsers(prisma: PrismaClient, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - UNVERIFIED_MAX_AGE_DAYS * MS_PER_DAY)
  const { count } = await prisma.user.deleteMany({
    where: {
      emailVerified: false,
      isDemo: false,
      createdAt: { lt: cutoff },
      ownerProfile: { is: null },
      tenancies: { none: {} },
      rentalApplications: { none: {} },
      visits: { none: {} },
      waitlistEntries: { none: {} },
      recordedPayments: { none: {} },
      profileViewsMade: { none: {} },
      profileViewsOfMe: { none: {} },
      studentDocuments: { none: {} },
    },
  })
  return count
}

export function startUnverifiedCleanup(prisma: PrismaClient): () => void {
  registerWorker('unverified-cleanup', DAILY_STALE_MS)
  const job = new Cron(
    UNVERIFIED_CLEANUP_CRON,
    { timezone: 'Asia/Jakarta', protect: true },
    async () => {
      try {
        const purgedCount = await purgeUnverifiedUsers(prisma, new Date())
        console.log(`[auth] purged ${purgedCount} unverified account(s)`)
        beat('unverified-cleanup')
      } catch (error) {
        console.error(
          '[auth] unverified cleanup failed:',
          error instanceof Error ? error.message : error,
        )
      }
    },
  )

  return () => job.stop()
}
