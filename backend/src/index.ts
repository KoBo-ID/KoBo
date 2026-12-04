import { serve } from '@hono/node-server'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.ts'
import { createPrisma } from './db/client.ts'
import { startDemoReset } from './demoSchedule.ts'
import { e2eHooksEnabled, ktmAutoReviewSeconds, ownerAutoReviewSeconds, requireEnv } from './env.ts'
import { startKtmAutoReview } from './studentVerification/ktmAutoReview.ts'
import { startOwnerDocRetention } from './ownerDocRetention.ts'
import { startOwnerAutoReview } from './ownerVerification/autoReview.ts'
import { startMatchingMaintenance } from './matching/maintenance.ts'
import { startNotificationWorker, whatsappFromEnv } from './notifications.ts'
import { startOutboxWorker, transportFromEnv } from './outbox.ts'
import { startPaymentSweep } from './payment/reconcile.ts'
import { startRefundWorker } from './payment/refunds.ts'
import { paymentServiceFromEnv } from './payment/service.ts'
import { storageFromEnv } from './storage.ts'
import { startStudentDocRetention } from './studentDocRetention.ts'
import { startUnverifiedCleanup } from './unverifiedCleanup.ts'
import { startWaitlistWorker } from './waitlist.ts'

const prisma = createPrisma(requireEnv('DATABASE_URL'))
const port = Number(process.env.PORT ?? 3000)
const distDir =
  process.env.NODE_ENV === 'production'
    ? (process.env.FRONTEND_DIST ?? fileURLToPath(new URL('../../frontend/dist', import.meta.url)))
    : undefined

const e2e = e2eHooksEnabled() ? (await import('./e2eHooks.ts')).wireE2e(prisma) : null
const paymentService = e2e?.paymentService ?? paymentServiceFromEnv()
const storage = storageFromEnv()
const server = serve({ fetch: createApp({ prisma, distDir, paymentService, e2eMount: e2e?.mount, storage }).fetch, port }, (info) => {
  console.log(`KoBo server listening on :${info.port}${distDir ? ` (serving ${distDir})` : ''}`)
})

const stopOutbox = startOutboxWorker(prisma, transportFromEnv(), 15_000)

const stopRefunds = startRefundWorker(prisma, paymentService, 15_000)

const stopPaymentSweep = startPaymentSweep(prisma, paymentService)

const stopNotifications = startNotificationWorker(prisma, { whatsapp: whatsappFromEnv() })

const stopWaitlist = startWaitlistWorker(prisma)

const stopDemoReset: () => void = e2e ? () => {} : startDemoReset(prisma)

const stopStudentDocs: () => void = e2e ? () => {} : startStudentDocRetention(prisma, storage)
const stopOwnerDocs: () => void = e2e ? () => {} : startOwnerDocRetention(prisma, storage)
const ownerAutoSeconds = ownerAutoReviewSeconds()
const stopOwnerAutoReview = ownerAutoSeconds ? startOwnerAutoReview(prisma, ownerAutoSeconds) : () => Promise.resolve()
const ktmAutoSeconds = ktmAutoReviewSeconds()
const stopKtmAutoReview = ktmAutoSeconds ? startKtmAutoReview(prisma, ktmAutoSeconds) : () => Promise.resolve()
const stopUnverified: () => void = e2e ?() => {} : startUnverifiedCleanup(prisma)
const stopMatching: () => void = e2e ? () => {} : startMatchingMaintenance(prisma)

const SHUTDOWN_WAIT_MS = 8_000
let shuttingDown = false
const shutdown = async () => {
  if (shuttingDown) return
  shuttingDown = true
  const httpClosed = new Promise<void>((resolve) => server.close(() => resolve()))
  const workers = [stopOutbox(), stopNotifications(), stopRefunds(), stopPaymentSweep(), stopWaitlist(), Promise.resolve(stopDemoReset()), Promise.resolve(stopStudentDocs()), Promise.resolve(stopOwnerDocs()), stopOwnerAutoReview(), stopKtmAutoReview(), Promise.resolve(stopUnverified()), Promise.resolve(stopMatching())]
  await Promise.race([Promise.allSettled([httpClosed, ...workers]), new Promise((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS).unref())])
  await prisma.$disconnect().catch(() => undefined)
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())
