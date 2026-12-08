import { writeFileSync } from 'node:fs'

import { test } from '@playwright/test'

const ARTIFACTS_DIR = 'notes/analysis/2026-10-27-workflow/artifacts'
const LOCAL_HOSTS = ['localhost', '127.0.0.1']
const BASE_URL = 'http://localhost:3100'
const PHONE_VIEWPORT_WIDTH = 390
const RENDER_TIMEOUT_MS = 15_000
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1280, height: 650 },
  { width: 1600, height: 900 },
]
const ANONYMOUS_PATHS = [
  '/',
  '/search',
  '/masuk',
  '/masuk?google=gagal',
  '/syarat',
  '/privasi',
  '/kontak',
  '/audit-no-such-page',
  '/kuitansi/invalid',
]
const PHONE_SCREENSHOT_PATHS = ['/', '/search', '/masuk']

test('anonymous routes and representative viewports', async ({ browser }) => {
  const observations: object[] = []

  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce' })
    const page = await context.newPage()
    let externalBlocked = 0

    await page.route('**/*', (route) => {
      const requestUrl = new URL(route.request().url())

      if (LOCAL_HOSTS.includes(requestUrl.hostname)) {
        return route.continue()
      }

      externalBlocked++
      return route.abort()
    })

    for (const routePath of ANONYMOUS_PATHS) {
      const response = await page.goto(`${BASE_URL}${routePath}`, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(
        () =>
          document.body.innerText.trim().length > 60
          && !document.body.innerText.includes('Memuat halaman?'),
        null,
        { timeout: RENDER_TIMEOUT_MS },
      )

      const snapshot = await page.evaluate(() => ({
        title: document.title,
        url: location.pathname + location.search,
        heading: document.querySelector('h1')?.textContent?.trim() || '',
        body: document.body.innerText.slice(0, 1600),
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }))

      observations.push({
        viewport,
        requested: routePath,
        status: response?.status(),
        externalBlocked,
        ...snapshot,
      })

      const shouldCapturePhone =
        viewport.width === PHONE_VIEWPORT_WIDTH && PHONE_SCREENSHOT_PATHS.includes(routePath)

      if (shouldCapturePhone) {
        const routeSlug = routePath === '/' ? 'home' : routePath.slice(1)
        await page.screenshot({ path: `${ARTIFACTS_DIR}/F1-${routeSlug}-phone.png` })
      }
    }

    await context.close()
  }

  writeFileSync(`${ARTIFACTS_DIR}/anonymous-sweep.json`, JSON.stringify(observations, null, 2))
})
