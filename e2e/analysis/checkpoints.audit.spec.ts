import { expect, loginAs, test } from './safe-fixtures'

const BASE_URL = 'http://localhost:3100'
const ARTIFACTS_DIR = 'notes/analysis/2026-10-27-workflow/artifacts'
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1280, height: 650 },
]

test('priority visual checkpoints', async ({ browser }) => {
  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({
      baseURL: BASE_URL,
      viewport,
      reducedMotion: 'reduce',
    })
    const page = await context.newPage()
    await loginAs(page, 'student')

    await page.goto('/kos/kos-1')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.screenshot({ path: `${ARTIFACTS_DIR}/detail-${viewport.width}.png` })

    await page.goto('/my-kos')
    await expect(page.getByRole('tab', { name: /Pengajuan Sewa/ })).toBeVisible()
    await page.locator('main').screenshot({
      path: `${ARTIFACTS_DIR}/my-kos-${viewport.width}.png`,
    })

    await page.goto('/kos/kos-1')
    const applyButton = page.getByRole('button', { name: 'Ajukan Sewa' })
    if (await applyButton.isEnabled()) {
      await applyButton.click()
      await expect(page.getByLabel('Pekerjaan atau kegiatan utama')).toBeVisible()
      await page.evaluate(() => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          const node = walker.currentNode
          const text = node.textContent ?? ''
          node.textContent = text.replace(
            /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
            '[redacted]',
          )
        }
      })
      await page.locator('main').screenshot({
        path: `${ARTIFACTS_DIR}/checkout-${viewport.width}.png`,
      })
    }

    await context.close()
  }
})
