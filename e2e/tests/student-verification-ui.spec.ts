import { test, expect, loginAs } from './fixtures'
import { signUpVerified } from './accounts'

test('[F-11] an owner\'s /profile has no student-verification card', async ({ page }) => {
  await loginAs(page, 'owner')
  await page.goto('/profile')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByTestId('student-verification')).toHaveCount(0)
})

test('[F-11] with the gate off, an unverified student sees no VerifyPrompt on a kos page', async ({ page }) => {
  await signUpVerified(page, 'f11')
  await page.route('**/api/trpc/kos.detail*', async (route) => {
    const res = await route.fetch()
    const body = await res.json()
    const data = body?.result?.data
    if (data?.rooms) for (const r of data.rooms) { r.status = 'vacant'; r.reservedForWaitlist = false }
    await route.fulfill({ response: res, json: body })
  })
  await page.goto('/kos/kos-1')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Ajukan' }).first()).toBeVisible()
  await expect(page.getByTestId('verify-prompt')).toHaveCount(0)
})
