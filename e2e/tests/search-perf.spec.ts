import { expect, test, type Page } from './fixtures'

const COUNT_CARD_RENDERS = `
  window.__cardRenders = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject() {
      return 1;
    },
    onCommitFiberRoot(rendererId, root) {
      const walk = (fiber) => {
        while (fiber) {
          const isCommittedCard =
            fiber.alternate &&
            (fiber.flags & 1) &&
            fiber.memoizedProps &&
            fiber.memoizedProps.kos &&
            fiber.memoizedProps.kos.id;
          if (isCommittedCard) {
            window.__cardRenders++;
          }
          if (fiber.child) {
            walk(fiber.child);
          }
          fiber = fiber.sibling;
        }
      };
      walk(root.current);
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    checkDCE() {},
  };
`

const getCardRenders = (page: Page) =>
  page.evaluate(() => (window as unknown as { __cardRenders: number }).__cardRenders)

async function openSearch(page: Page) {
  await page.goto('/search')
  await expect(page.locator('.search-cards-grid > div').nth(5)).toBeVisible()
  await page.waitForTimeout(500)
}

test('hovering a card re-renders only that card, not the whole list', async ({ page }) => {
  await page.addInitScript(COUNT_CARD_RENDERS)
  await page.setViewportSize({ width: 1280, height: 800 })
  await openSearch(page)
  const cards = page.locator('.search-cards-grid > div')
  expect(await cards.count()).toBeGreaterThanOrEqual(6)

  const rendersBefore = await getCardRenders(page)
  await cards.nth(0).hover()
  await cards.nth(1).hover()
  await page.waitForTimeout(200)

  const renderCount = (await getCardRenders(page)) - rendersBefore
  expect(
    renderCount,
    `card renders for two hovers over ${await cards.count()} cards`,
  ).toBeLessThanOrEqual(4)
})

test('typing in the search box does not re-render the card list per keystroke', async ({ page }) => {
  await page.addInitScript(COUNT_CARD_RENDERS)
  await openSearch(page)
  const totalCards = await page.locator('.search-cards-grid > div').count()
  const rendersBefore = await getCardRenders(page)

  await page
    .getByPlaceholder('Cari area atau lokasi…')
    .pressSequentially('kemanggisan', { delay: 40 })
  await page.waitForTimeout(500)

  const renderCount = (await getCardRenders(page)) - rendersBefore
  expect(renderCount, `card renders while typing 11 keys over ${totalCards} cards`).toBeLessThan(
    totalCards,
  )
  await expect(page.getByPlaceholder('Cari area atau lokasi…')).toHaveValue('kemanggisan')
  await page.getByPlaceholder('Cari area atau lokasi…').press('Enter')
  await expect(page).toHaveURL(/loc=loc-kemanggisan|q=kemanggisan/)
})

test('card photos are sized and lazy below the first row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openSearch(page)
  const images = page.locator('.search-cards-grid > div img')
  expect(await images.count()).toBeGreaterThanOrEqual(6)

  for (let i = 0; i < 6; i++) {
    const image = images.nth(i)
    await expect(image, `card ${i} width attr`).toHaveAttribute('width', /\d+/)
    await expect(image, `card ${i} height attr`).toHaveAttribute('height', /\d+/)
    await expect(image, `card ${i} decoding`).toHaveAttribute('decoding', 'async')
    if (i >= 3) {
      await expect(image, `card ${i} loading`).toHaveAttribute('loading', 'lazy')
    }
  }
  await expect(images.nth(0)).not.toHaveAttribute('loading', 'lazy')
})

test(
  'Back from a kos restores the search scroll position, also when the list is fetched again',
  async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openSearch(page)
    await page.evaluate(() => window.scrollTo(0, 700))
    await page.waitForTimeout(300)
    const link = page.locator('.search-cards-grid a[href^="/kos/"]').nth(3)
    await link.scrollIntoViewIfNeeded()
    await page.waitForTimeout(200)
    const scrollBeforeLeave = await page.evaluate(() => Math.round(window.scrollY))
    expect(scrollBeforeLeave).toBeGreaterThan(400)

    await link.click()
    await expect(page).toHaveURL(/\/kos\//)
    await page.reload()
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/search/)
    await expect(page.locator('.search-cards-grid > div').nth(3)).toBeVisible()
    await page.waitForTimeout(800)

    const scrollAfterBack = await page.evaluate(() => Math.round(window.scrollY))
    expect(
      Math.abs(scrollAfterBack - scrollBeforeLeave),
      `scrollY after Back (${scrollAfterBack}) vs before leaving (${scrollBeforeLeave})`,
    ).toBeLessThanOrEqual(50)
  },
)
