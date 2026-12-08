import { test, expect, loginAs } from './fixtures'

test('demo student applies, gets owner approval, pays and sees an active rental', async ({
  page,
  browser,
}) => {
  await loginAs(page, 'student')

  const search = await page.request.get('/api/trpc/kos.list')
  const cards = (await search.json()).result.data as {
    id: string
    name: string
    availableRooms: number
  }[]
  const kos = cards.find((card) => card.availableRooms > 0)
  if (!kos) {
    throw new Error('expected a kos with a vacant room')
  }

  await page.goto(`/kos/${kos.id}`)
  await page.getByRole('button', { name: 'Ajukan Sewa' }).click()
  await expect(page).toHaveURL(new RegExp(`/checkout/${kos.id}\\?room=`))

  await page.getByLabel('Jurusan').fill('Mahasiswa BINUS')
  await page.getByRole('button', { name: 'Kirim Pengajuan' }).click()
  await expect(page.getByRole('heading', { name: 'Pengajuan Terkirim' })).toBeVisible()
  await page.getByRole('link', { name: 'Pantau Pengajuan' }).click()
  await page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
  const applicationCard = page.getByTestId('application-card').filter({ hasText: kos.name })
  await expect(applicationCard).toContainText('Menunggu Pemilik')

  const ownerContext = await browser.newContext({ baseURL: test.info().project.use.baseURL })
  const ownerPage = await ownerContext.newPage()
  await loginAs(ownerPage, 'owner')
  await ownerPage.goto(`/owner/dashboard?kos=${kos.id}&tab=tindakan`)
  const ownerApplication = ownerPage
    .getByTestId('owner-application')
    .filter({ hasText: 'Mahasiswa BINUS' })
  await ownerApplication.getByRole('button', { name: 'Terima' }).click()
  await ownerPage.getByRole('dialog').getByRole('button', { name: 'Terima Pengajuan' }).click()
  await expect(ownerApplication).toHaveCount(0)
  await ownerContext.close()

  await page.reload()
  await page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
  await expect(applicationCard).toContainText('Diterima')
  await page.getByRole('tab', { name: /Kamar yang Disewa/ }).click()
  await page.getByRole('button', { name: 'Bayar Sekarang' }).click()
  await page.getByRole('button', { name: 'Selesaikan Pembayaran' }).click()
  await expect(page).toHaveURL(/\/my-kos/)
  const card = page.getByTestId('tenancy-card').filter({ hasText: kos.name }).first()
  await expect(card).toHaveAttribute('data-status', 'ACTIVE')
  await expect(card.getByText('Sewa Aktif')).toBeVisible()
})

test('checkout asks a signed-out visitor to sign in instead of booking', async ({ page }) => {
  await page.goto('/kos/kos-1')
  await page.getByRole('button', { name: 'Ajukan Sewa' }).click()
  await expect(page).toHaveURL(/\/checkout\/kos-1/)
  await expect(page.getByRole('button', { name: 'Masuk untuk Mengajukan' })).toBeVisible()
})
