import { writeFileSync } from 'node:fs'

import { expect, test } from '@playwright/test'

const LOCAL_HOSTS = ['localhost', '127.0.0.1']
const OFFLINE_WAIT_MS = 5_000
const RECONNECT_TIMEOUT_MS = 20_000
const SCREENSHOT_PATH = 'notes/analysis/2026-10-27-workflow/artifacts/offline-stale-search.png'
const REPORT_PATH = 'notes/analysis/2026-10-27-workflow/artifacts/offline-recheck.json'

test('offline search observations and reconnect', async ({ page }) => {
  await page.route('**/*', (route) => {
    const hostname = new URL(route.request().url()).hostname

    if (LOCAL_HOSTS.includes(hostname)) {
      return route.continue()
    }

    return route.fulfill({ status: 204, body: '' })
  })

  await page.goto('/search')
  await expect(page.locator('.search-cards-grid[aria-busy="false"]')).toBeVisible()
  const initialCount = await page.locator('.search-cards-grid h3').count()

  await page.getByRole('combobox', { name: 'Cari lokasi' }).fill('audit-offline-absent')
  await page.context().setOffline(true)
  await page.getByRole('button', { name: 'Cari', exact: true }).click()
  await expect(page).toHaveURL(/q=audit-offline-absent/)
  await page.waitForTimeout(OFFLINE_WAIT_MS)

  const currentUrl = new URL(page.url())
  const offline = {
    url: currentUrl.pathname + currentUrl.search,
    domCards: await page.locator('.search-cards-grid h3').count(),
    firstCardVisible: await page.locator('.search-cards-grid h3').first().isVisible(),
    alertCount: await page.getByRole('alert').count(),
    loadingVisible: await page.getByText('Memuat daftar kos').isVisible(),
  }

  await page.screenshot({ path: SCREENSHOT_PATH })
  await page.context().setOffline(false)
  await expect(page.getByText('Tidak ada kos yang cocok')).toBeVisible({
    timeout: RECONNECT_TIMEOUT_MS,
  })

  writeFileSync(
    REPORT_PATH,
    JSON.stringify(
      {
        initialCards: initialCount,
        afterFiveSecondsOffline: offline,
        afterReconnect: 'Tidak ada kos yang cocok',
      },
      null,
      2,
    ),
  )

  expect(initialCount).toBeGreaterThan(0)
  expect(offline.domCards).toBeGreaterThan(0)
  expect(offline.firstCardVisible).toBe(true)
  expect(offline.alertCount).toBe(0)
})
