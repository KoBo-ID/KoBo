import { Cron } from 'croner'
import type { PrismaClient } from './db/client.ts'
import { resetDemo } from './demoReset.ts'
import { beat, DAILY_STALE_MS, registerWorker } from './health.ts'

export const DEMO_RESET_CRON = '30 3 * * *'
export const DEMO_RESET_TZ = 'Asia/Jakarta'

export function nextDemoReset(from: Date): Date {
  return new Cron(DEMO_RESET_CRON, { timezone: DEMO_RESET_TZ, paused: true }).nextRun(from)!
}

export function startDemoReset(prisma: PrismaClient): () => void {
  registerWorker('demo-reset', DAILY_STALE_MS)
  const job = new Cron(DEMO_RESET_CRON, { timezone: DEMO_RESET_TZ, protect: true }, async () => {
    try {
      await resetDemo(prisma, new Date())
      beat('demo-reset')
      console.log('[demo] nightly reset done')
    } catch (err) {
      console.error('[demo] nightly reset failed:', err instanceof Error ? err.message : err)
    }
  })
  return () => job.stop()
}
