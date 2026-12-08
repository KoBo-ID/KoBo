import { expect, test } from '@playwright/test'

import { outboxCode, outboxLink, ownIp, signUpVerified } from '../tests/accounts'

const LOCAL_HOSTS = ['localhost', '127.0.0.1']

test.use({ trace: 'off', screenshot: 'off' })

test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) => {
    const { hostname } = new URL(route.request().url())

    if (LOCAL_HOSTS.includes(hostname)) {
      return route.continue()
    }

    return route.abort()
  })
  await ownIp(page)
})

test('register and verify through outbox', async ({ page }) => {
  const email = `audit-${Date.now()}@example.com`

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

  const code = await outboxCode(email, 'verify-email')
  await page.getByLabel('Kode verifikasi').fill(code)
  await page.getByRole('button', { name: 'Verifikasi', exact: true }).click()

  await expect(page).toHaveURL(/langkah=3/)
})

test('password reset and old password invalidation', async ({ page }) => {
  const email = await signUpVerified(page, 'audit-reset')

  await page.context().clearCookies()
  await page.goto('/masuk')
  await page.getByRole('button', { name: 'Lupa kata sandi?' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Kirim Tautan Atur Ulang' }).click()

  await expect(
    page.getByText(/telah mengirim tautan untuk mengatur ulang/),
  ).toBeVisible()

  const resetUrl = await outboxLink(email, 'reset-password')
  await page.goto(resetUrl)
  await page.getByLabel('Kata Sandi Baru', { exact: true }).fill('Sandi-baru-456')
  await page.getByLabel('Ulangi Kata Sandi Baru').fill('Sandi-baru-456')
  await page.getByRole('button', { name: 'Simpan Kata Sandi Baru' }).click()

  await expect(page.getByRole('heading', { name: 'Kata sandi diperbarui' })).toBeVisible()

  await page.goto('/masuk')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Kata Sandi', { exact: true }).fill('Sandi-rahasia-123')
  await page.getByRole('button', { name: 'Masuk ke Akun' }).click()

  await expect(page.getByRole('alert')).toContainText('Email atau kata sandi salah')
})
