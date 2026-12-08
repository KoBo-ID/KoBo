import { writeFileSync } from 'node:fs'

import { expect, test } from '@playwright/test'

const LOCAL_HOSTS = ['localhost', '127.0.0.1']
const OFFLINE_ALERT_TIMEOUT_MS = 20_000
const SLOW_DELAY_MS = 1_500
const REPORT_PATH = 'notes/analysis/2026-10-27-workflow/artifacts/offline-slow.json'

test('browser offline search and slow local response', async ({ page }) => {
  await page.route('**/*', (route) => {
    const hostname = new URL(route.request().url()).hostname

    if (LOCAL_HOSTS.includes(hostname)) {
      return route.continue()
    }

    return route.fulfill({ status: 204, body: '' })
  })

  await page.goto('/search')
  await expect(page.getByRole('combobox', { name: 'Cari lokasi' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Cari lokasi' }).fill('audit-offline-absent')
  await page.context().setOffline(true)
  await page.getByRole('button', { name: 'Cari', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible({ timeout: OFFLINE_ALERT_TIMEOUT_MS })
  const offlineAlert = (await page.getByRole('alert').innerText()).trim()

  await page.context().setOffline(false)
  await page.getByRole('button', { name: 'Coba Lagi' }).click()
  await expect(page.getByText('Tidak ada kos yang cocok')).toBeVisible()

  await page.route('**/api/trpc/kos.search*', async (route) => {
    const response = await route.fetch()
    await new Promise((resolve) => setTimeout(resolve, SLOW_DELAY_MS))
    await route.fulfill({ response })
  })

  await page.getByRole('combobox', { name: 'Cari lokasi' }).fill('audit-slow-absent')
  await page.getByRole('button', { name: 'Cari', exact: true }).click()
  await expect(page.getByText('Memuat daftar kos')).toBeVisible()
  await expect(page.getByText('Tidak ada kos yang cocok')).toBeVisible({
    timeout: OFFLINE_ALERT_TIMEOUT_MS,
  })

  writeFileSync(
    REPORT_PATH,
    JSON.stringify(
      {
        offline_alert: offlineAlert,
        offline_retry: 'empty results',
        slow_mock_delay_ms: SLOW_DELAY_MS,
        slow_feedback: 'Memuat daftar kos',
        slow_outcome: 'empty results',
      },
      null,
      2,
    ),
  )
})
