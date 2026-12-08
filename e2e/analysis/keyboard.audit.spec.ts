import { ownIp } from '../tests/accounts'
import { newOwnerWorld, newStudent } from '../tests/seams'
import { expect, test } from './safe-fixtures'

test('keyboard sign in, application and owner approval', async ({ page, browser, problems }) => {
  await ownIp(page)
  await page.goto('/masuk')

  const emailInput = page.getByLabel('Email')
  await emailInput.focus()
  await page.keyboard.type('tidak-ada@example.com')
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Kata Sandi', { exact: true })).toBeFocused()
  await page.keyboard.type('salah-salah-1')

  const signInButton = page.getByRole('button', { name: 'Masuk ke Akun' })
  await signInButton.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('Email atau kata sandi salah')

  const nonAuthProblems = problems.filter((problem) => !problem.includes('401'))
  problems.splice(0, problems.length, ...nonAuthProblems)

  const owner = await newOwnerWorld(browser, { label: 'keyboard-owner', rooms: 2 })
  const student = await newStudent(browser, { label: 'keyboard-student' })

  try {
    await student.page.goto(`/kos/${owner.kosId}`)
    const applyButton = student.page.getByRole('button', { name: 'Ajukan Sewa' })
    await applyButton.focus()
    await student.page.keyboard.press('Enter')

    const occupationInput = student.page.getByLabel('Pekerjaan atau kegiatan utama')
    await occupationInput.focus()
    await student.page.keyboard.type('Mahasiswa keyboard')

    const submitButton = student.page.getByRole('button', { name: 'Kirim Pengajuan' })
    await submitButton.focus()
    await student.page.keyboard.press('Enter')
    await expect(
      student.page.getByRole('heading', { name: 'Pengajuan Terkirim' }),
    ).toBeVisible()

    await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
    const applicationRow = owner.page
      .getByTestId('owner-application')
      .filter({ hasText: 'Mahasiswa keyboard' })
    const acceptButton = applicationRow.getByRole('button', { name: 'Terima' })
    await acceptButton.focus()
    await owner.page.keyboard.press('Enter')

    const confirmButton = owner.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Terima Pengajuan' })
    await confirmButton.focus()
    await owner.page.keyboard.press('Enter')
    await expect(applicationRow).toHaveCount(0)
  } finally {
    await owner.ctx.close()
    await student.ctx.close()
  }
})
