import { test, expect, loginAs } from '../gap/fixtures'

test.skip(
  !!process.env.BASE_URL,
  'uses the shared demo accounts and the seeded kos of the local e2e server',
)

test('the Detail page never nests a button inside a link', async ({ page }) => {
  await loginAs(page, 'student')
  await page.goto('/kos/kos-1')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('a button, button a')).toHaveCount(0)
})

test('the Detail page headings never skip a level', async ({ page }) => {
  await page.goto('/kos/kos-1')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const headings = page.locator('main h1, main h2, main h3, main h4, main h5, main h6')
  const levels = await headings.evaluateAll((elements) =>
    elements.map((element) => Number(element.tagName.slice(1))),
  )
  expect(levels.length).toBeGreaterThan(1)
  levels.forEach((level, index) => {
    const previous = index === 0 ? 0 : levels[index - 1]
    expect(level, `heading #${index + 1} (h${level}) follows h${previous}`).toBeLessThanOrEqual(
      previous + 1,
    )
  })
})

test('the phone dock is a labelled navigation landmark', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByRole('navigation', { name: 'Navigasi seluler' })).toBeVisible()
})

test('the photo gallery controls have accessible names', async ({ page }) => {
  await page.goto('/kos/kos-1')
  await page.getByRole('button', { name: /^Lihat Semua \(\d+ Foto\)$/ }).click()
  const gallery = page.getByRole('dialog')
  await expect(gallery.getByRole('button', { name: 'Tutup galeri foto' })).toBeVisible()
  await expect(gallery.getByRole('button', { name: 'Foto sebelumnya' })).toBeVisible()
  await expect(gallery.getByRole('button', { name: 'Foto berikutnya' })).toBeVisible()
})

test('the visit notes field has a label and an ellipsis placeholder', async ({ page }) => {
  await loginAs(page, 'student')
  await page.goto('/kos/kos-1')
  await page.getByRole('button', { name: 'Jadwalkan Survey Gratis' }).first().click()
  const notes = page.getByRole('dialog').getByLabel(/Catatan Khusus/)
  await expect(notes).toBeVisible()
  await expect(notes).toHaveAttribute('placeholder', /…$/)
})

test('at 390px the header does not repeat "Kos Saya" next to the dock', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await loginAs(page, 'student')
  await page.goto('/search')
  const dock = page.getByRole('navigation', { name: 'Navigasi seluler' })
  await expect(dock).toBeVisible()

  const headerLabel = page.locator('header').getByText('Kos Saya', { exact: true })
  await expect(headerLabel.filter({ visible: true })).toHaveCount(0)
  await expect(dock.getByText('Kos Saya', { exact: true })).toBeVisible()
})
