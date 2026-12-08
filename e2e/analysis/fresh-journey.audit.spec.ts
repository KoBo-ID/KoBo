import { outboxCode, ownIp } from '../tests/accounts'
import {
  latestPayment,
  newOwnerWorld,
  sessionCompleted,
  sql,
  stubXenditCheckout,
  webhook,
} from '../tests/seams'
import { expect, test } from './safe-fixtures'

test('fresh registration to mocked settlement and receipts', async ({ page, browser }) => {
  const owner = await newOwnerWorld(browser, { label: 'audit-fresh-owner', rooms: 1 })

  try {
    await ownIp(page)
    const email = `audit-fresh-${Date.now()}@example.com`
    await page.goto('/masuk')
    await page.getByRole('button', { name: 'Daftar baru' }).click()
    await page.getByLabel('Nama Lengkap').fill('Penguji Audit')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Kata Sandi', { exact: true }).fill('Sandi-rahasia-123')
    await page.getByLabel(/Saya menyetujui/).check()
    await page.getByRole('button', { name: 'Daftar Sekarang' }).click()
    await expect(
      page.getByText(`Masukkan kode 6 digit yang kami kirim ke ${email}`),
    ).toBeVisible()
    await page.getByLabel('Kode verifikasi').fill(await outboxCode(email, 'verify-email'))
    await page.getByRole('button', { name: 'Verifikasi', exact: true }).click()
    await expect(page).toHaveURL(/langkah=3/)

    await page.goto('/profile')
    const campusEmail = `audit${Date.now()}@binus.ac.id`
    await page.getByLabel('Email Kampus').fill(campusEmail)
    await page.getByRole('button', { name: 'Kirim kode' }).click()
    await expect(page.getByText(`Kode dikirim ke ${campusEmail}`)).toBeVisible()
    await page.getByLabel('Kode 6 digit').fill(await outboxCode(campusEmail, 'campus-email'))
    await page.getByRole('button', { name: 'Verifikasi', exact: true }).click()
    await expect(page.getByText('Terverifikasi lewat').first()).toBeVisible()

    const contactCard = page.getByTestId('emergency-contact-card')
    await contactCard.getByRole('button', { name: 'Isi kontak darurat' }).click()
    await contactCard.getByLabel('Nama', { exact: true }).fill('Kontak Uji')
    await contactCard.getByLabel('Hubungan').fill('Keluarga')
    await contactCard.getByLabel('Nomor WhatsApp').fill('0812 3456 7890')
    await contactCard.getByLabel(/Saya sudah memberi tahu orang ini/).check()
    await contactCard.getByRole('button', { name: 'Simpan' }).click()
    await page.reload()
    await expect(contactCard).toContainText('Kontak Uji')

    await page.goto(`/kos/${owner.kosId}`)
    await page.getByRole('button', { name: 'Ajukan Sewa' }).click()
    await page.getByLabel('Pekerjaan atau kegiatan utama').fill('Mahasiswa audit fresh')
    await page.getByRole('button', { name: 'Kirim Pengajuan' }).click()
    await expect(page.getByRole('heading', { name: 'Pengajuan Terkirim' })).toBeVisible()

    await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
    const applicationCard = owner.page
      .getByTestId('owner-application')
      .filter({ hasText: 'Mahasiswa audit fresh' })
    await applicationCard.getByRole('button', { name: 'Terima' }).click()
    await owner.page.getByRole('dialog').getByRole('button', { name: 'Terima Pengajuan' }).click()
    await expect(applicationCard).toHaveCount(0)

    const [invoice] = await sql<{ id: string }>(
      `SELECT i.id FROM "Invoice" i JOIN "Tenancy" t ON t.id=i."tenancyId" JOIN "User" u ON u.id=t."userId" WHERE u.email=$1 AND t."roomId"=$2`,
      [email, owner.rooms[0].id],
    )
    expect(invoice).toBeTruthy()

    await stubXenditCheckout(page.context())
    await page.goto('/my-kos')
    const tenancyCard = page.getByTestId('tenancy-card').filter({ hasText: owner.kosName })
    const firstBillRow = tenancyCard.getByRole('row').filter({ hasText: 'Bulan 1' })
    await firstBillRow.getByRole('button', { name: 'Bayar Sekarang' }).click()
    await page.waitForURL(/^https:\/\/checkout-staging\.xendit\.co\//)

    const payment = await latestPayment(invoice.id)
    const webhookResult = await webhook(
      page.request,
      sessionCompleted(payment.id, payment.amount),
    )
    expect(webhookResult.json.result).toBe('SETTLED')

    await page.getByRole('link', { name: 'Bayar (simulasi)' }).click()
    await expect(page).toHaveURL(/\/my-kos/)
    await expect(tenancyCard).toHaveAttribute('data-status', 'ACTIVE')
    await tenancyCard.getByRole('link', { name: /Kuitansi/ }).first().click()
    await expect(page.getByTestId('kuitansi-no')).toHaveText(/^KB\/\d{4}\/\d{2}\/\d{4}$/)
    await page.reload()
    await expect(page.getByTestId('kuitansi-no')).toBeVisible()

    await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}`)
    const roomRow = owner.page
      .getByRole('row')
      .filter({ hasText: `Kamar ${owner.rooms[0].roomNumber}` })
    await expect(roomRow.getByText('Lunas', { exact: true })).toBeVisible()
    await roomRow.getByRole('link', { name: /Lihat kuitansi Kamar/ }).click()
    await expect(owner.page.getByTestId('kuitansi-no')).toHaveText(/^KB\/\d{4}\/\d{2}\/\d{4}$/)
  } finally {
    await owner.ctx.close()
  }
})
