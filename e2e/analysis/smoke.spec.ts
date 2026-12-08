import { expect, test } from '@playwright/test'

import { ownIp } from '../tests/accounts'

const LOCAL_HOSTS = ['localhost', '127.0.0.1']
const DEMO_PERSONAS = [
  ['student', 'Masuk sebagai Mahasiswa'],
  ['owner', 'Masuk sebagai Pemilik'],
] as const

test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) => {
    const parsedUrl = new URL(route.request().url())

    if (LOCAL_HOSTS.includes(parsedUrl.hostname)) {
      return route.continue()
    }

    return route.abort()
  })
  await ownIp(page)
})

for (const [persona, buttonLabel] of DEMO_PERSONAS) {
  test(`${persona} demo login persists`, async ({ page }) => {
    await page.goto('/masuk')
    await page.getByRole('button', { name: buttonLabel }).click()
    await expect(page).not.toHaveURL(/\/masuk/)

    if (persona === 'owner') {
      await expect(page).toHaveURL(/\/owner\/dashboard/)
    }

    await page.reload()

    if (persona === 'owner') {
      await expect(page).toHaveURL(/\/owner\/dashboard/)
      await expect(page.getByRole('heading', { name: 'Papan okupansi' })).toBeVisible()
    } else {
      await expect(page.getByRole('button', { name: 'Menu Pengguna' })).toBeVisible()
    }

    await page.screenshot({
      path: `notes/analysis/2026-10-27-workflow/artifacts/B5-${persona}.png`,
      mask: persona === 'owner' ? [page.locator('aside')] : [],
    })
  })
}
