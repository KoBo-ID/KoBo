import { expect, loginAs, test } from './safe-fixtures'

const MAX_STICKY_TOP_PX = 120
const SCROLL_SETTLE_MS = 1_100

test(
  'Kelola properti: sticky section nav jumps to Tata tertib dan denda and follows the scroll',
  async ({ page }) => {
    await loginAs(page, 'owner')
    await page.goto('/owner/kos')
    const nav = page.getByRole('navigation', { name: 'Bagian halaman' })
    await expect(nav.getByRole('link')).toHaveText(['Properti', 'Kamar', 'Tata tertib dan denda'])
    await expect(nav.getByRole('link', { name: 'Properti' })).toHaveAttribute(
      'aria-current',
      'true',
    )

    await nav.getByRole('link', { name: 'Tata tertib dan denda' }).click()
    await expect(page).toHaveURL(/#tata-tertib$/)
    await expect(nav.getByRole('link', { name: 'Tata tertib dan denda' })).toHaveAttribute(
      'aria-current',
      'true',
    )
    await expect(page.getByRole('heading', { name: /Tata tertib dan denda/ })).toBeInViewport()

    const navBox = await nav.boundingBox()

    if (!navBox) {
      throw new Error('Section navigation has no bounding box')
    }

    expect(navBox.y).toBeLessThan(MAX_STICKY_TOP_PX)
    await page.waitForTimeout(SCROLL_SETTLE_MS)
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(nav.getByRole('link', { name: 'Properti' })).toHaveAttribute(
      'aria-current',
      'true',
    )
  },
)
