import { expect, test } from './fixtures'

test('unknown /api path returns JSON 404', async ({ request }) => {
  const response = await request.get('/api/definitely-not-a-route')

  expect(response.status()).toBe(404)
  expect(response.headers()['content-type']).toContain('application/json')
  await response.json()
})

test('unknown client route still serves the SPA', async ({ page }) => {
  const response = await page.goto('/some/unknown/client-route')

  expect(response?.status()).toBe(200)
  expect(response?.headers()['content-type']).toContain('text/html')
  await expect(page.locator('script[type=module]')).toHaveCount(1)
  await expect(page).toHaveTitle(/KoBo/i)
  await page.waitForLoadState('networkidle')
})
