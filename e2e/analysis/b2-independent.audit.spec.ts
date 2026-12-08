import { writeFileSync } from 'node:fs'

import { outboxCode, ownIp } from '../tests/accounts'
import { expect, test } from './safe-fixtures'

const ARTIFACT_OUTPUT_PATH = 'notes/analysis/2026-10-27-workflow/artifacts/B2-next-ui.json'

test('independent UI registration and return destination', async ({ page }) => {
  await ownIp(page)
  const email = `b2-recheck-${Date.now()}@example.com`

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

  await page.context().clearCookies()
  await page.goto('/masuk?next=%2Fprofile')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Kata Sandi', { exact: true }).fill('Sandi-rahasia-123')
  await page.getByRole('button', { name: 'Masuk ke Akun' }).click()
  await page.waitForURL((destinationUrl) => destinationUrl.pathname !== '/masuk')

  const observedPath = new URL(page.url()).pathname
  writeFileSync(
    ARTIFACT_OUTPUT_PATH,
    JSON.stringify({ expected: '/profile', observed: observedPath }),
  )

  expect(observedPath).toBe('/profile')
})
