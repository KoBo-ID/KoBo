import { writeFileSync } from 'node:fs'

import { expect, test } from '@playwright/test'

const LOCAL_HOSTS = ['localhost', '127.0.0.1']
const CHECKED_PATHS = ['/', '/search', '/kos/kos-1', '/masuk']
const MIN_BODY_TEXT_LENGTH = 60
const ALERT_TIMEOUT_MS = 20_000
const BODY_PREVIEW_LENGTH = 700
const REPORT_PATH = 'notes/analysis/2026-10-27-workflow/artifacts/failure-network.json'

interface FailureEvent {
  kind: string
  path: string
  status?: number
}

test('local failure and browser signals', async ({ page }) => {
  const events: FailureEvent[] = []
  await page.route('**/*', (route) => {
    const hostname = new URL(route.request().url()).hostname
    if (LOCAL_HOSTS.includes(hostname)) {
      return route.continue()
    }

    return route.fulfill({ status: 204, body: '' })
  })
  page.on('pageerror', () => {
    events.push({ kind: 'pageerror', path: 'redacted' })
  })
  page.on('response', (response) => {
    if (response.status() >= 400) {
      const responseUrl = new URL(response.url())
      events.push({
        kind: 'http-error',
        path: responseUrl.pathname,
        status: response.status(),
      })
    }
  })
  page.on('requestfailed', (request) => {
    const requestUrl = new URL(request.url())
    const path = requestUrl.hostname === 'localhost' ? requestUrl.pathname : 'external-redacted'
    events.push({ kind: 'requestfailed', path })
  })

  for (const path of CHECKED_PATHS) {
    await page.goto(path)
    await page.waitForFunction(
      (minLength) => {
        const bodyText = document.body.innerText
        return bodyText.trim().length > minLength && !bodyText.includes('Memuat halaman…')
      },
      MIN_BODY_TEXT_LENGTH,
    )
  }

  await page.route('**/api/trpc/kos.search*', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          message: 'audit simulated failure',
          data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 },
        },
      }),
    }),
  )
  const failureResponsePromise = page.waitForResponse(
    (response) => response.url().includes('/api/trpc/kos.search') && response.status() === 500,
  )
  await page.goto('/search?q=audit-failure')
  await failureResponsePromise
  await expect(page.getByRole('alert')).toBeVisible({ timeout: ALERT_TIMEOUT_MS })

  const state = await page.evaluate((previewLength) => {
    const alertElements = Array.from(document.querySelectorAll('[role=alert]'))
    const alerts = alertElements.map((element) => element.textContent?.trim())
    const bodyText = document.body.innerText
    let text = 'other'
    if (bodyText.includes('Tidak ada kos yang cocok')) {
      text = 'empty-results'
    } else if (bodyText.includes('Memuat daftar kos')) {
      text = 'loading'
    }

    return { alerts, text, body: bodyText.slice(0, previewLength) }
  }, BODY_PREVIEW_LENGTH)

  await page.unroute('**/api/trpc/kos.search*')
  await page.getByRole('button', { name: 'Coba Lagi' }).click()
  await expect(page.getByText('Tidak ada kos yang cocok')).toBeVisible()

  writeFileSync(
    REPORT_PATH,
    JSON.stringify(
      { events, state, retry: 'empty results state visible' },
      null,
      2,
    ),
  )
})
