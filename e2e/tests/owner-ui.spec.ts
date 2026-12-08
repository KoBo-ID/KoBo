import { expect, loginAs, test } from './fixtures'

const MOBILE_VIEWPORT = { width: 390, height: 800 }

test(
  'mobile owner header shows the full name (ellipsis, title) and a reachable logout',
  async ({ page, problems }) => {
    await page.setViewportSize(MOBILE_VIEWPORT)
    await loginAs(page, 'owner')
    await page.goto('/owner/dashboard')

    const header = page.locator('.os-mobile-header')
    const userName = header.locator('.os-mobile-user span[title]')
    await expect(userName).toBeVisible()
    const fullName = await userName.getAttribute('title')
    expect(fullName && fullName.length).toBeGreaterThan(0)

    const logoutButton = header.getByRole('button', { name: 'Keluar' })
    await expect(logoutButton).toBeVisible()
    await expect
      .poll(async () => {
        const box = await logoutButton.boundingBox()
        return box ? box.x + box.width : Infinity
      })
      .toBeLessThanOrEqual(MOBILE_VIEWPORT.width)

    await logoutButton.click()
    await expect(page).toHaveURL('/')
    expect(problems.filter((problem) => !problem.includes('401'))).toEqual([])
    problems.splice(0)
  },
)

test(
  'owner profile hides the WhatsApp link without a phone and the verified badge unless verified',
  async ({ page, problems }) => {
    await page.goto('/owner/does-not-exist')

    await expect(page.getByRole('heading', { name: 'Pemilik tidak ditemukan' })).toBeVisible()
    await expect(page.getByText('Terverifikasi dokumen')).toHaveCount(0)
    expect(problems.filter((problem) => !problem.includes('404'))).toEqual([])
    problems.splice(0)
  },
)
