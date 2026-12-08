import { type BrowserContext, expect, test } from '@playwright/test'

import { loginAs } from '../tests/fixtures'

const BASE_URL = 'http://localhost:3100'
const LOCAL_HOSTS = ['localhost', '127.0.0.1']

async function allowLocalRequestsOnly(context: BrowserContext) {
  await context.route('**/*', (route) => {
    const hostname = new URL(route.request().url()).hostname
    if (LOCAL_HOSTS.includes(hostname)) {
      return route.continue()
    }

    return route.abort()
  })
}

test('demo survey apply approve and pay', async ({ page, browser }) => {
  await allowLocalRequestsOnly(page.context())
  await loginAs(page, 'student')

  await page.goto('/kos/kos-1')
  await page.getByRole('button', { name: 'Jadwalkan Survey Gratis' }).first().click()
  await page.getByLabel('Nomor WhatsApp').fill('081234567890')
  await page.getByRole('button', { name: 'Konfirmasi Jadwal Survey Gratis' }).click()
  await expect(page.getByText('berhasil dikonfirmasi')).toBeVisible()

  await page.goto('/my-kos')
  await page.getByRole('tab', { name: /Jadwal Survey Gratis/ }).click()
  await expect(page.getByText('Terjadwal').first()).toBeVisible()

  await page.goto('/kos/kos-1')
  await page.getByRole('button', { name: 'Ajukan Sewa' }).click()
  await expect(page).toHaveURL(/\/checkout\/kos-1\?room=/)
  await page.getByLabel('Pekerjaan atau kegiatan utama').fill('Audit mahasiswa')
  await page.getByRole('button', { name: 'Kirim Pengajuan' }).click()
  await expect(page.getByRole('heading', { name: 'Pengajuan Terkirim' })).toBeVisible()

  await page.getByRole('link', { name: 'Pantau Pengajuan' }).click()
  await page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
  const applicationCard = page.getByTestId('application-card').filter({ hasText: 'Wisma Sakura' })
  await expect(applicationCard).toContainText('Menunggu Pemilik')

  const ownerContext = await browser.newContext({
    baseURL: BASE_URL,
    reducedMotion: 'reduce',
  })
  await allowLocalRequestsOnly(ownerContext)
  const ownerPage = await ownerContext.newPage()
  await loginAs(ownerPage, 'owner')
  await ownerPage.goto('/owner/dashboard?kos=kos-1&tab=tindakan')

  const ownerApplication = ownerPage
    .getByTestId('owner-application')
    .filter({ hasText: 'Audit mahasiswa' })
  await ownerApplication.getByRole('button', { name: 'Terima' }).click()
  await ownerPage.getByRole('dialog').getByRole('button', { name: 'Terima Pengajuan' }).click()
  await expect(ownerApplication).toHaveCount(0)

  await page.reload()
  await page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
  await expect(applicationCard).toContainText('Diterima')

  await page.getByRole('tab', { name: /Kamar yang Disewa/ }).click()
  await page.getByRole('button', { name: 'Bayar Sekarang' }).click()
  await page.getByRole('button', { name: 'Selesaikan Pembayaran' }).click()
  await expect(page).toHaveURL(/\/my-kos/)

  const tenancyCard = page.getByTestId('tenancy-card').filter({ hasText: 'Wisma Sakura' }).first()
  await expect(tenancyCard).toHaveAttribute('data-status', 'ACTIVE')

  await page.reload()
  await page.getByRole('tab', { name: /Kamar yang Disewa/ }).click()
  const reloadedCard = page.getByTestId('tenancy-card').filter({ hasText: 'Wisma Sakura' }).first()
  await expect(reloadedCard).toHaveAttribute('data-status', 'ACTIVE')

  await ownerContext.close()
})
