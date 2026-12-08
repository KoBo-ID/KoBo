import { expect, loginAs, test } from './fixtures'

const KOS_ID = 'kos-1'
const OWNER_ID = 'owner-1'

const ROUTES = [
  '/',
  '/search',
  `/kos/${KOS_ID}`,
  `/checkout/${KOS_ID}`,
  '/my-kos',
  '/profile',
  `/owner/${OWNER_ID}`,
]

const OWNER_ROUTES = ['/owner/dashboard', '/owner/kos', '/owner/reviews']

for (const route of ROUTES) {
  test(`route ${route} renders without console errors`, async ({ page }) => {
    await page.goto(route)
    await expect(page.getByRole('status').filter({ hasText: 'Memuat halaman' })).toHaveCount(0)
    await expect(page.locator('#root')).not.toBeEmpty()
    await expect(page.getByRole('heading').first()).toBeVisible()
    await page.waitForLoadState('networkidle')
  })
}

for (const route of OWNER_ROUTES) {
  test(`owner route ${route} renders without console errors when signed in`, async ({ page }) => {
    await loginAs(page, 'owner')
    await page.goto(route)
    await expect(
      page.getByRole('status').filter({ hasText: /Memuat halaman|Memeriksa sesi/ }),
    ).toHaveCount(0)
    await expect(page.locator('#root')).not.toBeEmpty()
    await expect(page.getByRole('heading').first()).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`${route}$`))
    await page.waitForLoadState('networkidle')
  })
}
