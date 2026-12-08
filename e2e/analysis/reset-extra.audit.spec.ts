import { outboxLink, ownIp, signUpVerified } from '../tests/accounts'
import { expect, test } from './safe-fixtures'

const ORIGIN_HEADER = { origin: 'http://localhost:3100' }
const RESET_FORM_TIMEOUT_MS = 15_000

test('new password works and reset token cannot be reused', async ({ page, problems }) => {
  await ownIp(page)
  const email = await signUpVerified(page, 'reset-reuse')
  await page.context().clearCookies()
  await page.goto('/masuk')

  await page.getByRole('button', { name: 'Lupa kata sandi?' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Kirim Tautan Atur Ulang' }).click()
  await expect(page.getByText(/telah mengirim tautan untuk mengatur ulang/)).toBeVisible()

  const resetLink = await outboxLink(email, 'reset-password')
  await page.goto(resetLink)

  const submitNewPassword = async () => {
    await page.getByLabel('Kata Sandi Baru', { exact: true }).fill('Sandi-baru-456')
    await page.getByLabel('Ulangi Kata Sandi Baru').fill('Sandi-baru-456')
    await page.getByRole('button', { name: 'Simpan Kata Sandi Baru' }).click()
  }

  await submitNewPassword()
  await expect(page.getByRole('heading', { name: 'Kata sandi diperbarui' })).toBeVisible()

  const response = await page.context().request.post('/api/auth/sign-in/email', {
    data: { email, password: 'Sandi-baru-456' },
    headers: ORIGIN_HEADER,
  })
  expect(response.ok()).toBe(true)

  await page.goto(resetLink)
  const invalidHeading = page.getByRole('heading', { name: 'Tautan tidak valid' })
  await expect(
    invalidHeading.or(page.getByLabel('Kata Sandi Baru', { exact: true })),
  ).toBeVisible({ timeout: RESET_FORM_TIMEOUT_MS })

  if (!(await invalidHeading.isVisible())) {
    await submitNewPassword()
    await expect(page.getByRole('alert')).toBeVisible()
  } else {
    await expect(invalidHeading).toBeVisible()
  }

  const remainingProblems = problems.filter((problem) => !problem.includes('400'))
  problems.splice(0, problems.length, ...remainingProblems)
})
