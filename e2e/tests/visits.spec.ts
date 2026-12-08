import { expect, loginAs, test } from './fixtures'

test(
  'demo student schedules a survey, the demo owner sees it and marks it done',
  async ({ page }) => {
    await loginAs(page, 'student')
    await page.goto('/kos/kos-1')
    await page.getByRole('button', { name: 'Jadwalkan Survey Gratis' }).first().click()
    await page.getByLabel('Nomor WhatsApp').fill('081234567890')
    await page.getByRole('button', { name: 'Konfirmasi Jadwal Survey Gratis' }).click()
    await expect(page.getByText('berhasil dibuat')).toBeVisible()

    await page.goto('/my-kos')
    await page.getByRole('tab', { name: /Jadwal Survey Gratis/ }).click()
    await expect(page.getByText('Terjadwal').first()).toBeVisible()

    await loginAs(page, 'owner')
    await page.goto('/owner/dashboard?tab=tindakan')
    const row = page.getByTestId('owner-visit').filter({ hasText: 'Dimas Pratama' }).first()
    await expect(row).toBeVisible()

    await row.getByRole('button', { name: 'Tandai Selesai' }).click()
    await expect(page.getByText('Survey ditandai selesai.')).toBeVisible()
  },
)

test('a signed-out visitor is asked to sign in before scheduling a survey', async ({ page }) => {
  await page.goto('/kos/kos-1')
  await page.getByRole('button', { name: 'Jadwalkan Survey Gratis' }).first().click()
  await expect(page.getByRole('button', { name: 'Masuk' }).last()).toBeVisible()
})
