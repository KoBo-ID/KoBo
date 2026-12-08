import { test, expect } from './fixtures'

test('home loads and lists kos from the API @postdeploy', async ({ page }) => {
  const listResponse = page.waitForResponse(
    (response) =>
      response.url().includes('/api/trpc/kos.list') && response.request().method() === 'GET',
  )
  await page.goto('/')
  const response = await listResponse
  expect(response.status()).toBe(200)

  const body = await response.json()
  const payload = Array.isArray(body) ? body[0] : body
  const data = payload.result.data
  const cards: { name: string }[] = data.json ?? data
  expect(cards.length).toBeGreaterThan(0)

  await expect(page.getByRole('heading', { name: cards[0].name }).first()).toBeVisible()
})

test('navbar is transparent at top and solid after the hero @postdeploy', async ({ page }) => {
  await page.goto('/')
  const nav = page.getByRole('navigation').first()
  const header = page.locator('header').first()
  const target = (await header.count()) ? header : nav
  const readBackground = () =>
    target.evaluate((element) => getComputedStyle(element).backgroundColor)
  const alphaOf = (color: string) => {
    const match = color.match(/rgba?\(([^)]+)\)/)
    if (!match) {
      return 1
    }
    const parts = match[1].split(/[,/ ]+/).filter(Boolean)
    return parts.length > 3 ? Number(parts[3]) : 1
  }

  await expect.poll(async () => alphaOf(await readBackground())).toBe(0)

  const hero = page.locator('#kobo-hero')
  const heroHeight = await hero.evaluate((element) => element.getBoundingClientRect().height)
  await page.evaluate((offset) => window.scrollTo(0, offset + 200), heroHeight)
  await expect.poll(async () => alphaOf(await readBackground())).toBeGreaterThan(0.8)
})
