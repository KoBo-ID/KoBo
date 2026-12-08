import { ownIp } from '../tests/accounts'
import { newOwnerWorld, newStudent } from '../tests/seams'
import { expect, type Locator, type Page, test } from './safe-fixtures'

const MAX_TAB_PRESSES = 100

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible()

  for (let i = 0; i < MAX_TAB_PRESSES; i++) {
    const isFocused = await target.evaluate((element) => element === document.activeElement)
    if (isFocused) {
      return
    }
    await page.keyboard.press('Tab')
  }

  throw new Error(`Target not reachable within ${MAX_TAB_PRESSES} Tab presses`)
}

test('tab traversal for sign in, application and approval', async ({ page, browser, problems }) => {
  await ownIp(page)
  await page.goto('/masuk')

  const emailInput = page.getByLabel('Email')
  await tabTo(page, emailInput)
  await expect(emailInput).toBeFocused()
  await page.keyboard.type('tidak-ada@example.com')

  const passwordInput = page.getByLabel('Kata Sandi', { exact: true })
  await tabTo(page, passwordInput)
  await page.keyboard.type('salah-salah-1')

  const signInButton = page.getByRole('button', { name: 'Masuk ke Akun' })
  await tabTo(page, signInButton)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('Email atau kata sandi salah')

  const nonAuthProblems = problems.filter((problem) => !problem.includes('401'))
  problems.splice(0, problems.length, ...nonAuthProblems)

  const owner = await newOwnerWorld(browser, { label: 'audit-tab-owner', rooms: 1 })
  const student = await newStudent(browser, { label: 'audit-tab-student' })

  try {
    const studentPage = student.page
    await studentPage.goto(`/kos/${owner.kosId}`)

    const applyButton = studentPage.getByRole('button', { name: 'Ajukan Sewa' })
    await tabTo(studentPage, applyButton)
    await studentPage.keyboard.press('Enter')

    const occupationInput = studentPage.getByLabel('Pekerjaan atau kegiatan utama')
    await tabTo(studentPage, occupationInput)
    await studentPage.keyboard.type('Mahasiswa tab')

    const submitButton = studentPage.getByRole('button', { name: 'Kirim Pengajuan' })
    await tabTo(studentPage, submitButton)
    await studentPage.keyboard.press('Enter')
    await expect(
      studentPage.getByRole('heading', { name: 'Pengajuan Terkirim' }),
    ).toBeVisible()

    const ownerPage = owner.page
    await ownerPage.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
    const applicationRow = ownerPage
      .getByTestId('owner-application')
      .filter({ hasText: 'Mahasiswa tab' })
    const acceptButton = applicationRow.getByRole('button', { name: 'Terima' })
    await tabTo(ownerPage, acceptButton)
    await ownerPage.keyboard.press('Enter')

    const confirmButton = ownerPage
      .getByRole('dialog')
      .getByRole('button', { name: 'Terima Pengajuan' })
    await tabTo(ownerPage, confirmButton)
    await ownerPage.keyboard.press('Enter')
    await expect(applicationRow).toHaveCount(0)
  } finally {
    await owner.ctx.close()
    await student.ctx.close()
  }
})
