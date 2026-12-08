import { writeFileSync } from 'node:fs'

import { test } from '@playwright/test'

interface WindowWithLcp extends Window {
  lcpStartTime: number | null
}

const TEST_TIMEOUT_MS = 120_000
const BASE_URL = 'http://localhost:3100'
const LOCAL_HOSTS = ['localhost', '127.0.0.1']
const PROFILES = ['local', 'slow4g-4xcpu'] as const
const ROUTES = ['/', '/search', '/masuk'] as const
const SAMPLE_COUNT = 3
const VIEWPORT = { width: 1280, height: 650 }
const SETTLE_WAIT_MS = 3_000
const SLOW_NETWORK_CONDITIONS = {
  offline: false,
  latency: 150,
  downloadThroughput: 200_000,
  uploadThroughput: 93_750,
}
const CPU_THROTTLE_RATE = 4
const REPORT_PATH = 'notes/analysis/2026-10-27-workflow/artifacts/perf-samples.json'

test('priority anonymous navigation samples', async ({ browser }) => {
  test.setTimeout(TEST_TIMEOUT_MS)
  const samples: object[] = []

  for (const profile of PROFILES) {
    for (const routePath of ROUTES) {
      for (let sampleIndex = 0; sampleIndex < SAMPLE_COUNT; sampleIndex++) {
        const context = await browser.newContext({
          viewport: VIEWPORT,
          reducedMotion: 'reduce',
        })
        await context.route('**/*', (route) => {
          const hostname = new URL(route.request().url()).hostname

          if (LOCAL_HOSTS.includes(hostname)) {
            return route.continue()
          }

          return route.abort()
        })
        const page = await context.newPage()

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

        await page.goto(`${BASE_URL}${routePath}`, { waitUntil: 'load' })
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
          route: routePath,
          n: sampleIndex + 1,
          viewport: '1280x650',
          cache: 'fresh context',
          ...metrics,
        })
        await context.close()
      }
    }
  }

  writeFileSync(REPORT_PATH, JSON.stringify(samples, null, 2))
})
