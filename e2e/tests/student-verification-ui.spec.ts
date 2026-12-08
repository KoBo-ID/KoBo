import { signUpVerified } from './accounts'
import { expect, loginAs, test } from './fixtures'

test('an owner\'s /profile has no student-verification card', async ({ page }) => {
  await loginAs(page, 'owner')
  await page.goto('/profile')

  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByTestId('student-verification')).toHaveCount(0)
})

test(
  'when verification is optional, an unverified student sees no VerifyPrompt on a kos page',
  async ({ page }) => {
    await signUpVerified(page, 'unverified')
    await page.route('**/api/trpc/kos.detail*', async (route) => {
      const response = await route.fetch()
      const body = await response.json()
      const data = body?.result?.data

      if (data?.rooms) {
        for (const room of data.rooms) {
          room.status = 'vacant'
          room.reservedForWaitlist = false
        }
      }

      await route.fulfill({ response, json: body })
    })

    await page.goto('/kos/kos-1')

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Ajukan' }).first()).toBeVisible()
    await expect(page.getByTestId('verify-prompt')).toHaveCount(0)
  },
)
