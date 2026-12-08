import { Cron } from 'croner'

import type { PrismaClient } from './db/client.ts'
import { resetDemo } from './demoReset.ts'
import { beat, DAILY_STALE_MS, registerWorker } from './health.ts'

export const DEMO_RESET_CRON = '30 3 * * *'
export const DEMO_RESET_TZ = 'Asia/Jakarta'

export function nextDemoReset(from: Date): Date {
  const nextRun = new Cron(DEMO_RESET_CRON, { timezone: DEMO_RESET_TZ, paused: true }).nextRun(from)
  if (!nextRun) {
    throw new Error(`No next run found for cron ${DEMO_RESET_CRON} after ${from.toISOString()}`)
  }
  return nextRun
}

export function startDemoReset(prisma: PrismaClient): () => void {
  registerWorker('demo-reset', DAILY_STALE_MS)
  const job = new Cron(DEMO_RESET_CRON, { timezone: DEMO_RESET_TZ, protect: true }, async () => {
    try {
      await resetDemo(prisma, new Date())
      beat('demo-reset')
      console.log('[demo] nightly reset done')
    } catch (error) {
      console.error('[demo] nightly reset failed:', error instanceof Error ? error.message : error)
    }
  })
  return () => job.stop()
}
