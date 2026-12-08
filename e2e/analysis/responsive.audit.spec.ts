import type { Locator, Page } from '@playwright/test'

import { expect, loginAs, test } from './safe-fixtures'

const PHONE_WIDTH = 390
const PHONE_HEIGHT = 844
const LAPTOP_WIDTH = 1280
const MIN_TAP_TARGET_PX = 40
const WIDE_REVIEW_MIN_WIDTH = 600

const VIEWPORTS = [
  { name: '390 phone', width: PHONE_WIDTH, height: PHONE_HEIGHT },
  { name: '768 tablet', width: 768, height: 1024 },
  { name: '1280x650 laptop', width: LAPTOP_WIDTH, height: 650 },
  { name: '1600x900 desktop', width: 1600, height: 900 },
] as const

const STUDENT_ROUTES = [
  '/',
  '/search',
  '/kos/kos-1',
  '/my-kos',
  '/profile',
  '/does-not-exist',
  '/verifikasi-email',
  '/reset-password',
  '/owner/owner-1',
  '/kontak',
  '/syarat',
  '/privasi',
]

const OWNER_ROUTES = [
  '/owner/dashboard',
  '/owner/dashboard?tab=tindakan',
  '/owner/kos',
  '/owner/reviews',
]

const getHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

async function requireBoundingBox(locator: Locator, label: string) {
  const box = await locator.boundingBox()

  if (!box) {
    throw new Error(`Expected bounding box for ${label}`)
  }

  return box
}

async function settle(page: Page, url: string) {
  await page.goto(url)
  await page.waitForLoadState('networkidle')
}

const buildTrpcResponse = (data: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ result: { data } }),
})

const formatIsoOffset = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString()

const buildPayment = (overrides: Record<string, unknown> = {}) => ({
  id: 'pay-1',
  provider: 'XENDIT',
  status: 'PENDING',
  checkoutUrl: 'https://checkout-staging.xendit.co/x',
  expiresAt: formatIsoOffset(20 * 60_000),
  paidAt: null,
  receiptNumber: null,
  receiptNo: null,
  ...overrides,
})

const buildInvoice = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  status: 'UNPAID',
  dueDate: '2026-11-01',
  amount: 1_650_000,
  receiptNo: null,
  receiptNumber: null,
  activePayment: null,
  latestPayment: null,
  canPay: true,
  ...overrides,
})

const buildTenancy = (
  id: string,
  status: string,
  derivedStatus: string,
  invoices: unknown[],
) => ({
  id,
  status,
  derivedStatus,
  startDate: '2026-11-01',
  durationMonths: 3,
  expiresAt: formatIsoOffset(6 * 3_600_000),
  kos: {
    id: 'kos-1',
    name: 'Kost Wisma Sakura Syahdan Panjang Sekali',
    address: 'Jl. Syahdan No. 12, Kemanggisan, Jakarta Barat',
    image: null,
    ownerName: 'Ibu Ratna Hendrawan',
    ownerPhone: '081234567890',
  },
  room: {
    id: `room-${id}`,
    roomNumber: '101',
    floor: 1,
    type: 'Deluxe AC',
    priceMonthly: 1_650_000,
  },
  invoices,
  canReview: false,
  review: null,
})

for (const viewport of VIEWPORTS) {
  test.describe(`responsive @ ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } })

    test('student routes do not scroll sideways', async ({ page }) => {
      await loginAs(page, 'student')

      for (const url of STUDENT_ROUTES) {
        await settle(page, url)
        expect(
          await getHorizontalOverflow(page),
          `${url} at ${viewport.name}`,
        ).toBeLessThanOrEqual(0)
      }
    })

    test('kos detail sections wrap, stay in page flow, and remain reachable', async ({ page }) => {
      await page.goto('/kos/kos-1')
      const poi = page.locator('.kos-poi')
      const categories = poi.locator('.kos-poi__categories button')
      await expect(categories).toHaveCount(7)

      const poiBox = await requireBoundingBox(poi, 'poi section')
      const poiColumns = await poi
        .locator('.kos-poi__categories')
        .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length)
      expect(poiColumns).toBe(viewport.width <= PHONE_WIDTH ? 2 : 12)

      const firstRowTiles = await categories.evaluateAll((elements) => {
        const topEdge = elements[0].getBoundingClientRect().top
        return elements.filter((element) => element.getBoundingClientRect().top === topEdge).length
      })
      expect(firstRowTiles).toBe(viewport.width <= PHONE_WIDTH ? 2 : 4)

      for (const button of await categories.all()) {
        const box = await requireBoundingBox(button, 'poi category button')
        expect(box.x).toBeGreaterThanOrEqual(poiBox.x)
        expect(box.x + box.width).toBeLessThanOrEqual(poiBox.x + poiBox.width + 1)

        if (viewport.width <= PHONE_WIDTH) {
          expect(box.height).toBeGreaterThanOrEqual(MIN_TAP_TARGET_PX)
        }
      }

      await page.screenshot({ path: test.info().outputPath('poi.png') })

      const amenities = page.locator('.kos-amenities')
      await expect(amenities.locator('.kos-amenities__scope')).not.toHaveCount(0)
      await page.screenshot({ path: test.info().outputPath('amenities.png') })

      const ruleButtons = page.locator('.kos-rules__toggle')
      await expect(ruleButtons).not.toHaveCount(0)
      const ruleButtonCount = await ruleButtons.count()

      for (let i = 0; i < ruleButtonCount; i++) {
        const button = ruleButtons.nth(i)
        await expect(button).toHaveAttribute('aria-expanded', 'false')
        const controlsId = await button.getAttribute('aria-controls')
        const panel = page.locator(`#${controlsId}`)
        await button.click()
        await expect(panel).toBeVisible()
        expect(await panel.evaluate((element) => getComputedStyle(element).overflowY)).toBe(
          'visible',
        )
        await panel.scrollIntoViewIfNeeded()
        const clause = panel.locator('.kos-rules__clause')

        if (await clause.count()) {
          await clause.scrollIntoViewIfNeeded()
          const bounds = await requireBoundingBox(clause, 'rule clause')
          expect(bounds.x).toBeGreaterThanOrEqual(0)
          expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width)
        }
      }

      if (viewport.width === LAPTOP_WIDTH) {
        const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight)
        expect(scrollHeight).toBeGreaterThan(viewport.height)
      }

      await page.screenshot({ path: test.info().outputPath('rules.png') })

      const reviews = page.locator('.kos-reviews')
      const aspectColumns = await reviews
        .locator('.kos-reviews__aspects')
        .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length)
      const reviewWidth = (await requireBoundingBox(reviews, 'reviews section')).width
      expect(aspectColumns).toBe(reviewWidth >= WIDE_REVIEW_MIN_WIDTH ? 2 : 1)
      await reviews.scrollIntoViewIfNeeded()
      await page.screenshot({ path: test.info().outputPath('reviews.png') })
    })

    test('owner routes do not scroll sideways', async ({ page }) => {
      await loginAs(page, 'owner')

      for (const url of OWNER_ROUTES) {
        await settle(page, url)
        expect(
          await getHorizontalOverflow(page),
          `${url} at ${viewport.name}`,
        ).toBeLessThanOrEqual(0)
      }
    })

    test('signed-out pages and the sign-in page fit', async ({ page }) => {
      await settle(page, '/owner/login')
      expect(
        await getHorizontalOverflow(page),
        `/owner/login at ${viewport.name}`,
      ).toBeLessThanOrEqual(0)

      await settle(page, '/')
      await page.getByRole('button', { name: 'Masuk', exact: true }).click()
      await expect(page).toHaveURL(/[/]masuk/)
      const form = page.locator('main .auth-main')
      await expect(form).toBeVisible()
      const box = await requireBoundingBox(form, 'sign-in form')
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
      expect(await getHorizontalOverflow(page)).toBeLessThanOrEqual(0)
    })

    test('my kos invoice rows wrap in every payment state', async ({ page }) => {
      await loginAs(page, 'student')
      const rentals = [
        buildTenancy('t-1', 'PENDING', 'booking', [buildInvoice('i-1')]),
        buildTenancy('t-2', 'PENDING', 'booking', [
          buildInvoice('i-2', { activePayment: buildPayment(), canPay: false }),
        ]),
        buildTenancy('t-3', 'ACTIVE', 'paid', [
          buildInvoice('i-3', {
            status: 'PAID',
            receiptNo: 'KB-0001',
            receiptNumber: 1,
            latestPayment: buildPayment({ status: 'REFUND_PENDING' }),
          }),
          buildInvoice('i-4', {
            dueDate: '2026-12-01',
            latestPayment: buildPayment({ id: 'p4', status: 'REFUND_FAILED' }),
            canPay: false,
          }),
        ]),
      ]
      await page.route('**/api/trpc/booking.mine*', (route) =>
        route.fulfill(buildTrpcResponse(rentals)),
      )
      await settle(page, '/my-kos')
      await expect(page.getByTestId('tenancy-card')).toHaveCount(rentals.length)
      expect(
        await getHorizontalOverflow(page),
        `/my-kos stubbed at ${viewport.name}`,
      ).toBeLessThanOrEqual(0)

      const cards = page.getByTestId('tenancy-card')

      for (let i = 0; i < rentals.length; i++) {
        const cardBox = await requireBoundingBox(cards.nth(i), `tenancy card ${i}`)

        for (const button of await cards.nth(i).getByRole('button').all()) {
          const buttonBox = await button.boundingBox()

          if (!buttonBox) {
            continue
          }

          expect(buttonBox.x, `button inside card ${i}`).toBeGreaterThanOrEqual(cardBox.x - 1)
          expect(buttonBox.x + buttonBox.width, `button inside card ${i}`).toBeLessThanOrEqual(
            cardBox.x + cardBox.width + 1,
          )
        }
      }
    })

    test(
      'owner mark-paid modal fits the viewport and its buttons are reachable',
      async ({ page }) => {
        await loginAs(page, 'owner')
        await settle(page, '/owner/dashboard')
        await page.getByRole('button', { name: /Tandai Lunas/ }).first().click()
        const dialog = page.getByRole('dialog')
        await expect(dialog).toBeVisible()
        const box = await requireBoundingBox(dialog, 'mark-paid dialog')
        expect(box.y).toBeGreaterThanOrEqual(0)
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)

        const cancelButton = dialog.getByRole('button', { name: 'Batal' })
        await cancelButton.scrollIntoViewIfNeeded()
        await expect(cancelButton).toBeInViewport()
      },
    )
  })
}

test.describe('phone-only layout', () => {
  test.use({ viewport: { width: PHONE_WIDTH, height: PHONE_HEIGHT } })

  test('mobile dock tap targets are at least 40px and clear the page end', async ({ page }) => {
    await loginAs(page, 'student')
    await settle(page, '/profile')
    const links = page.locator('.mobile-only-dock a')
    expect(await links.count()).toBeGreaterThanOrEqual(3)

    for (const link of await links.all()) {
      const linkBox = await requireBoundingBox(link, 'mobile dock link')
      expect(linkBox.height).toBeGreaterThanOrEqual(MIN_TAP_TARGET_PX)
      expect(linkBox.width).toBeGreaterThanOrEqual(MIN_TAP_TARGET_PX)
    }

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const dockBox = await requireBoundingBox(page.locator('.mobile-only-dock'), 'mobile dock')
    const footerBox = await requireBoundingBox(page.locator('footer'), 'footer')
    expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(dockBox.y + 1)
  })

  test('owner room board becomes stacked cards on a phone', async ({ page }) => {
    await loginAs(page, 'owner')
    await settle(page, '/owner/dashboard')
    const row = page.getByRole('row').filter({ hasText: 'Kamar 101' })
    await expect(row).toBeVisible()
    const rowBox = await requireBoundingBox(row, 'room board row')
    expect(rowBox.width).toBeLessThanOrEqual(PHONE_WIDTH)

    await row.getByRole('button', { name: /Aksi lainnya/ }).click()
    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    const menuBox = await requireBoundingBox(menu, 'room actions menu')
    expect(menuBox.x).toBeGreaterThanOrEqual(0)
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(PHONE_WIDTH)
  })

  test('search filter popover stays inside the viewport', async ({ page }) => {
    await loginAs(page, 'student')
    await settle(page, '/search')
    await page.getByRole('button', { name: /^Filter/ }).click()
    const panel = page.locator('.kobo-popover').first()
    await expect(panel).toBeVisible()
    const panelBox = await requireBoundingBox(panel, 'search filter popover')
    expect(panelBox.x).toBeGreaterThanOrEqual(0)
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(PHONE_WIDTH)
  })

  test('owner room list becomes label/value cards on a phone', async ({ page }) => {
    await loginAs(page, 'owner')
    await settle(page, '/owner/kos')
    const row = page.getByRole('row').filter({ hasText: 'Lt. 1' }).first()
    await expect(row).toBeVisible()
    const rowBox = await requireBoundingBox(row, 'owner room row')
    expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(PHONE_WIDTH)
    expect(await getHorizontalOverflow(page)).toBeLessThanOrEqual(0)

    const action = row.getByRole('button', { name: /Aksi Kamar/ })
    const actionBox = await requireBoundingBox(action, 'room action button')
    expect(actionBox.width).toBeGreaterThanOrEqual(MIN_TAP_TARGET_PX)
    expect(actionBox.height).toBeGreaterThanOrEqual(MIN_TAP_TARGET_PX)
  })

  test('toasts sit above the dock, full width', async ({ page }) => {
    await loginAs(page, 'student')
    await settle(page, '/profile')
    await page.evaluate(() => {
      const container = document.createElement('div')
      container.className = 'kobo-toasts'
      container.innerHTML = '<div id="probe" style="pointer-events:auto;height:40px">probe</div>'
      document.body.appendChild(container)
    })

    const probeBox = await requireBoundingBox(page.locator('#probe'), 'toast probe')
    const dockBox = await requireBoundingBox(page.locator('.mobile-only-dock'), 'mobile dock')
    expect(probeBox.y + probeBox.height).toBeLessThanOrEqual(dockBox.y)
    expect(probeBox.width).toBeGreaterThanOrEqual(PHONE_WIDTH - MIN_TAP_TARGET_PX)
  })
})
