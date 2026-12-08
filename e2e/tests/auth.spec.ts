import { ownIp } from './accounts'
import { test, expect } from './fixtures'

test.beforeEach(({ page }) => ownIp(page))

test(
  'demo owner button signs in and lands on the owner dashboard @postdeploy',
  async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Masuk', exact: true }).click()
  const dialog = page.locator('main')
  await expect(dialog.getByRole('button', { name: 'Masuk sebagai Mahasiswa' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Masuk sebagai Pemilik' }).click()
  await expect(page).toHaveURL(/\/owner\/dashboard$/)
  await expect(page).not.toHaveURL(/[/]masuk/)
  await expect(page.getByRole('heading', { level: 1, name: 'Papan okupansi' })).toBeVisible()
})

test(
  'demo student signs in, sees their account in the navbar, and can sign out',
  async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Masuk', exact: true }).click()
  await page.getByRole('button', { name: 'Masuk sebagai Mahasiswa' }).click()
  await expect(page).not.toHaveURL(/[/]masuk/)

  await page.getByRole('button', { name: 'Menu Pengguna' }).click()
  await expect(page.getByText('Dimas Pratama', { exact: true })).toBeVisible()
  const userName = page.getByText('Dimas Pratama', { exact: true })
  await expect(userName.locator('xpath=..').getByText('Mahasiswa Terverifikasi')).toBeVisible()
  await page.getByRole('button', { name: 'Keluar' }).click()
  await expect(page.getByRole('button', { name: 'Masuk', exact: true })).toBeVisible()

  await page.reload()
  await expect(page.getByRole('button', { name: 'Masuk', exact: true })).toBeVisible()
})

test(
  'demo Teman Sekamar pair buttons sign into Nadia and Clara pre-connected chat and shared shortlist',
  async ({ browser }) => {
  const contextA = await browser.newContext()
  const contextB = await browser.newContext()
  const pageA = await contextA.newPage()
  const pageB = await contextB.newPage()
  ownIp(pageA)
  ownIp(pageB)

  await pageA.goto('/masuk')
  await pageA.getByRole('button', { name: 'Teman Sekamar 1 (Nadia)' }).click()
  await expect(pageA).toHaveURL(/\/teman-sekamar\/pesan\/match-conn-demo-teman$/)
  await expect(pageA.getByRole('heading', { level: 2, name: 'Clara' })).toBeVisible()

  await pageB.goto('/masuk')
  await pageB.getByRole('button', { name: 'Teman Sekamar 2 (Clara)' }).click()
  await expect(pageB).toHaveURL(/\/teman-sekamar\/pesan\/match-conn-demo-teman$/)
  await expect(pageB.getByRole('heading', { level: 2, name: 'Nadia' })).toBeVisible()

  await pageA.getByRole('link', { name: 'Cari kos bersama' }).click()
  await expect(pageA).toHaveURL(/\/teman-sekamar\/kos\/match-conn-demo-teman$/)
  await expect(pageA.getByText('Kost Cempaka Anggrek Premium').first()).toBeVisible()
  await expect(pageA.getByText('Kost Wisma Sakura Syahdan').first()).toBeVisible()

  await contextA.close()
  await contextB.close()
})

for (const route of ['/owner/dashboard', '/owner/kos', '/owner/reviews']) {
  test(`${route} redirects to the owner sign-in page and returns after login`, async ({ page }) => {
    await page.goto(route)
    await expect(page).toHaveURL(/\/masuk\?peran=pemilik&next=/)
    const ownerTab = page.getByRole('button', { name: 'Pemilik kos' })
    await expect(ownerTab).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Masuk sebagai Pemilik' }).click()
    await expect(page).toHaveURL(new RegExp(route + '$'))
  })
}

test('a student session cannot enter the owner workspace', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Masuk', exact: true }).click()
  await page.getByRole('button', { name: 'Masuk sebagai Mahasiswa' }).click()
  await expect(page).not.toHaveURL(/\/masuk/)
  await page.goto('/owner/dashboard')
  await expect(page).toHaveURL(/\/owner\/login$/)
})

test('wrong password shows an inline Indonesian error', async ({ page, problems }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Masuk', exact: true }).click()
  const dialog = page.locator('main')
  await dialog.getByLabel('Email').fill('tidak-ada@example.com')
  await dialog.getByLabel('Kata Sandi', { exact: true }).fill('salah-salah-1')
  await dialog.getByRole('button', { name: 'Masuk ke Akun' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Email atau kata sandi salah')
  expect(problems.filter((problem) => problem.includes('401'))).toHaveLength(1)
  problems.splice(0)
})

type PageHandle = import('@playwright/test').Page

const openLoginDialog = async (page: PageHandle) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Masuk', exact: true }).click()
}

const openLoginPage = async (page: PageHandle) => {
  await page.goto('/masuk')
}

for (const [label, open] of [
  ['dialog', openLoginDialog],
  ['/masuk page', openLoginPage],
] as const) {
  test(
    `${label}: Google button is always there; unconfigured click shows a notice and starts no round trip`,
    async ({ page }) => {
    await page.route('**/api/trpc/auth.providers*', async (route) => {
      const response = await route.fetch()
      const body = (await response.text()).replace('"google":true', '"google":false')
      await route.fulfill({ response, body })
    })
    await open(page)
    const google = page.getByRole('button', { name: 'Lanjutkan dengan Google' })
    await expect(google).toBeVisible()
    let leftSite = false
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && !frame.url().includes('localhost')) {
        leftSite = true
      }
    })
    await google.click()
    await expect(page.getByRole('alert')).toContainText(
      'Masuk dengan Google belum tersedia saat ini.',
    )
    await expect(page.getByRole('button', { name: 'Masuk ke Akun' })).toBeVisible()
    expect(leftSite).toBe(false)
  })
}

test(
  'Google OAuth requires agreeing to Syarat dan Ketentuan before starting sign-in',
  async ({ page }) => {
  await page.route('**/api/trpc/auth.providers*', async (route) => {
    const response = await route.fetch()
    const body = (await response.text()).replace('"google":false', '"google":true')
    await route.fulfill({ response, body })
  })
  let socialCalls = 0
  await page.route('**/api/auth/sign-in/social*', async (route) => {
    socialCalls++
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ redirect: false }),
    })
  })
  await page.goto('/masuk')
  await page.getByRole('button', { name: 'Lanjutkan dengan Google' }).click()
  const dialog = page.getByRole('dialog', { name: 'Syarat dan Ketentuan' })
  await expect(dialog).toBeVisible()
  const proceed = dialog.getByRole('button', { name: 'Setuju & Lanjutkan' })
  await expect(proceed).toBeDisabled()
  expect(socialCalls).toBe(0)
  await dialog.getByLabel(/Saya menyetujui/).check()
  await expect(proceed).toBeEnabled()
  await proceed.click()
  await expect.poll(() => socialCalls).toBe(1)
})

test('/masuk role toggle keeps the typed email and honours ?peran and ?next', async ({ page }) => {
  await page.goto('/masuk?peran=pemilik&next=%2Fowner%2Fkos')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Masuk ke Portal Pemilik Kos' }),
  ).toBeVisible()
  await page.getByLabel('Email').fill('ketik@example.com')
  await page.getByRole('button', { name: 'Mahasiswa', exact: true }).click()
  await expect(page).toHaveURL(/next=%2Fowner%2Fkos/)
  await expect(page).not.toHaveURL(/peran=/)
  await expect(page.getByLabel('Email')).toHaveValue('ketik@example.com')
  await expect(page.getByRole('heading', { level: 1, name: 'Masuk ke Akun KoBo' })).toBeVisible()
})
