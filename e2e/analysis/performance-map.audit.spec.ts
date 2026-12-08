import { writeFileSync } from 'node:fs'

import { test, expect } from './safe-fixtures'

const ARTIFACTS_DIR = 'notes/analysis/2026-10-27-workflow/artifacts'
const PHONE_VIEWPORT = { width: 390, height: 844 }
const THROTTLED_PROFILE = 'slow4g-4xcpu'
const NETWORK_LATENCY_MS = 150
const DOWNLOAD_BYTES_PER_SECOND = 200000
const UPLOAD_BYTES_PER_SECOND = 93750
const CPU_THROTTLE_RATE = 4

type Sample = { profile: string; ms: number; sample: number }

test('phone search map toggle samples', async ({ browser }) => {
  const samples: Sample[] = []
  const isExtraRun = process.env.AUDIT_MAP_EXTRA === '1'
  const profiles = isExtraRun ? ['local'] : ['local', THROTTLED_PROFILE]
  const firstSample = isExtraRun ? 4 : 1
  const lastSample = isExtraRun ? 5 : 3
  const outputName = isExtraRun ? 'perf-map-extra.json' : 'perf-map.json'

  for (const profile of profiles) {
    for (let sample = firstSample; sample <= lastSample; sample++) {
      const context = await browser.newContext({
        baseURL: 'http://localhost:3100',
        viewport: PHONE_VIEWPORT,
        reducedMotion: 'reduce',
      })
      const page = await context.newPage()
      if (profile !== 'local') {
        const session = await context.newCDPSession(page)
        await session.send('Network.enable')
        await session.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: NETWORK_LATENCY_MS,
          downloadThroughput: DOWNLOAD_BYTES_PER_SECOND,
          uploadThroughput: UPLOAD_BYTES_PER_SECOND,
        })
        await session.send('Emulation.setCPUThrottlingRate', { rate: CPU_THROTTLE_RATE })
      }

      await page.goto('/search')
      const toggle = page.getByRole('button', { name: 'Lihat Peta' })
      await expect(toggle).toBeVisible()

      const startedAt = performance.now()
      await toggle.click()
      await expect(page.getByRole('button', { name: 'Lihat Daftar' })).toBeVisible()
      await expect(page.locator('.leaflet-container')).toBeVisible()
      samples.push({ profile, ms: performance.now() - startedAt, sample })

      writeFileSync(`${ARTIFACTS_DIR}/${outputName}`, JSON.stringify(samples, null, 2))
      await context.close()
    }
  }
})
