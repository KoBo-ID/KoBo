import { writeFileSync } from 'node:fs'

import { loginAs } from '../tests/fixtures'
import { test } from './safe-fixtures'

interface OwnerRoom {
  id: string
  status: string
}

interface OwnerKos {
  id: string
  rooms: OwnerRoom[]
}

interface WindowWithLcp extends Window {
  lcpStartTime: number | null
}

const TEST_TIMEOUT_MS = 240_000
const BASE_URL = 'http://localhost:3100'
const VIEWPORT = { width: 1280, height: 650 }
const SAMPLE_COUNT = 3
const SETTLE_WAIT_MS = 3_000
const PROFILES = ['local', 'slow4g-4xcpu'] as const
const SLOW_NETWORK_CONDITIONS = {
  offline: false,
  latency: 150,
  downloadThroughput: 200_000,
  uploadThroughput: 93_750,
}
const CPU_THROTTLE_RATE = 4
const REPORT_PATH = 'notes/analysis/2026-10-27-workflow/artifacts/perf-extra-samples.json'

const hasVacantRoom = (kos: OwnerKos) => kos.rooms.some((room) => room.status === 'vacant')

test('additional priority navigation samples', async ({ browser }) => {
  test.setTimeout(TEST_TIMEOUT_MS)
  const setupContext = await browser.newContext({
    baseURL: BASE_URL,
    reducedMotion: 'reduce',
  })
  const setupPage = await setupContext.newPage()
  await loginAs(setupPage, 'owner')

  const myKosResponse = await setupPage.request.get('/api/trpc/owner.myKos')
  const body = (await myKosResponse.json()) as {
    result: { data: { json?: OwnerKos[] } & OwnerKos[] }
  }
  const kosList = (body.result.data.json ?? body.result.data) as OwnerKos[]
  const kos = kosList.find(hasVacantRoom)

  if (!kos) {
    throw Error('No vacant fixture room')
  }

  const room = kos.rooms.find((candidate) => candidate.status === 'vacant')

  if (!room) {
    throw Error('No vacant fixture room')
  }

  await setupPage.goto('/owner/dashboard?kos=kos-1')
  const receiptHref = await setupPage
    .getByRole('link', { name: /Lihat kuitansi Kamar/ })
    .first()
    .getAttribute('href')

  if (!receiptHref) {
    throw Error('No existing owner receipt')
  }

  const paths = [
    { label: 'kos detail', url: `/kos/${kos.id}`, persona: 'student' },
    { label: 'checkout', url: `/checkout/${kos.id}?room=${room.id}`, persona: 'student' },
    { label: 'my-kos', url: '/my-kos', persona: 'student' },
    { label: 'owner dashboard', url: `/owner/dashboard?kos=${kos.id}`, persona: 'owner' },
    { label: 'owner kos', url: '/owner/kos', persona: 'owner' },
    { label: 'receipt', url: receiptHref, persona: 'owner' },
  ] as const
  await setupContext.close()

  const samples: object[] = []

  for (const profile of PROFILES) {
    for (const path of paths) {
      for (let sampleIndex = 0; sampleIndex < SAMPLE_COUNT; sampleIndex++) {
        const context = await browser.newContext({
          baseURL: BASE_URL,
          viewport: VIEWPORT,
          reducedMotion: 'reduce',
        })
        const page = await context.newPage()
        await loginAs(page, path.persona)

        if (profile !== 'local') {
          const cdp = await context.newCDPSession(page)
          await cdp.send('Network.enable')
          await cdp.send('Network.emulateNetworkConditions', SLOW_NETWORK_CONDITIONS)
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_THROTTLE_RATE })
        }

        await page.addInitScript(() => {
          const trackedWindow = window as unknown as WindowWithLcp
          trackedWindow.lcpStartTime = null
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              trackedWindow.lcpStartTime = entry.startTime
            }
          }).observe({ type: 'largest-contentful-paint', buffered: true })
        })

        await page.goto(path.url, { waitUntil: 'load' })
        await page.waitForTimeout(SETTLE_WAIT_MS)
        const metrics = await page.evaluate(() => {
          const trackedWindow = window as unknown as WindowWithLcp
          const navigation = performance.getEntriesByType(
            'navigation',
          )[0] as PerformanceNavigationTiming | undefined
          const fcpEntry = performance.getEntriesByName('first-contentful-paint')[0]

          return {
            lcp: trackedWindow.lcpStartTime,
            load: navigation?.loadEventEnd,
            fcp: fcpEntry?.startTime ?? null,
          }
        })

        samples.push({
          profile,
          route: path.label,
          n: sampleIndex + 1,
          viewport: '1280x650',
          cache: 'fresh browser context after demo login',
          ...metrics,
        })
        writeFileSync(REPORT_PATH, JSON.stringify(samples, null, 2))
        await context.close()
      }
    }
  }
})
