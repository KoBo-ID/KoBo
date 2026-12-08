import { writeFileSync } from 'node:fs'

import { test, expect } from '@playwright/test'

const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1']
const SEARCH_DELAY_MS = 1500
const OBSERVE_AFTER_MS = 500
const OUTPUT_PATH = 'notes/analysis/2026-10-27-workflow/artifacts/slow-search.json'

test('slow local search feedback', async ({ page }) => {
  await page.route('**/*', (route) => {
    const { hostname } = new URL(route.request().url())
    if (LOCAL_HOSTNAMES.includes(hostname)) {
      return route.continue()
    }
    return route.fulfill({ status: 204, body: '' })
  })
  await page.goto('/search')
  await expect(page.locator('.search-cards-grid[aria-busy="false"]')).toBeVisible()

  await page.route('**/api/trpc/kos.search*', async (route) => {
    const response = await route.fetch()
    await new Promise((resolve) => setTimeout(resolve, SEARCH_DELAY_MS))
    await route.fulfill({ response })
  })
  await page.getByRole('combobox', { name: 'Cari lokasi' }).fill('audit-slow-absent')
  const searchResponse = page.waitForResponse(
    (response) => response.url().includes('/api/trpc/kos.search') && response.status() === 200,
  )
  await page.getByRole('button', { name: 'Cari', exact: true }).click()
  await page.waitForTimeout(OBSERVE_AFTER_MS)

  const currentUrl = new URL(page.url())
  const during = {
    url: currentUrl.pathname + currentUrl.search,
    loadingVisible: await page.getByText('Memuat daftar kos').isVisible(),
    alertCount: await page.getByRole('alert').count(),
    firstCardVisible: await page.locator('.search-cards-grid h3').first().isVisible(),
  }
  await searchResponse
  await expect(page.getByText('Tidak ada kos yang cocok')).toBeVisible()

  const summary = {
    delay_ms: SEARCH_DELAY_MS,
    observed_after_ms: OBSERVE_AFTER_MS,
    during,
    outcome: 'Tidak ada kos yang cocok',
  }
  writeFileSync(OUTPUT_PATH, JSON.stringify(summary, null, 2))
})
