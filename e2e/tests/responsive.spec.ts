import type { Locator, Page } from '@playwright/test'

import { ownIp } from './accounts'
import { expect, loginAs, test } from './fixtures'

const VIEWPORTS = [
  { name: '320 reflow', width: 320, height: 640 },
  { name: '390 phone', width: 390, height: 844 },
  { name: '768 tablet', width: 768, height: 1024 },
  { name: '1280x650 laptop', width: 1280, height: 650 },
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
  '/teman-sekamar',
  '/teman-sekamar/profil',
  '/teman-sekamar/pesan',
]

const OWNER_ROUTES = [
  '/owner/dashboard',
  '/owner/dashboard?tab=tindakan',
  '/owner/kos',
  '/owner/reviews',
]

const getHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

async function settle(page: Page, url: string) {
  await page.goto(url)
  await page.waitForLoadState('networkidle')
}

async function requireBoundingBox(locator: Locator) {
  const box = await locator.boundingBox()

  if (!box) {
    throw new Error('Expected element to have a bounding box')
  }

  return box
}

const buildTrpcResponse = (data: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ result: { data } }),
})

const formatOffsetIso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString()

const buildPayment = (overrides: Record<string, unknown> = {}) => ({
  id: 'pay-1',
  provider: 'XENDIT',
  status: 'PENDING',
  checkoutUrl: 'https://checkout-staging.xendit.co/x',
  expiresAt: formatOffsetIso(20 * 60_000),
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
  expiresAt: formatOffsetIso(6 * 3600_000),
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
        expect(await getHorizontalOverflow(page), `${url} at ${viewport.name}`).toBeLessThanOrEqual(
          0,
        )
      }
    })

    test('kos detail sections wrap, stay in page flow, and remain reachable', async ({ page }) => {
      await page.goto('/kos/kos-1')
      const poi = page.locator('.kos-poi')
      const categories = poi.locator('.kos-poi__categories button')
      await expect(categories).toHaveCount(7)
      const poiBox = await requireBoundingBox(poi)
      const poiColumns = await poi
        .locator('.kos-poi__categories')
        .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length)
      expect(poiColumns).toBe(viewport.width <= 390 ? 2 : 12)
      const firstRowTiles = await categories.evaluateAll(
        (elements) =>
          elements.filter(
            (element) =>
              element.getBoundingClientRect().top === elements[0].getBoundingClientRect().top,
          ).length,
      )
      expect(firstRowTiles).toBe(viewport.width <= 390 ? 2 : 4)

      for (const button of await categories.all()) {
        const box = await requireBoundingBox(button)
        expect(box.x).toBeGreaterThanOrEqual(poiBox.x)
        expect(box.x + box.width).toBeLessThanOrEqual(poiBox.x + poiBox.width + 1)
        if (viewport.width <= 390) {
          expect(box.height).toBeGreaterThanOrEqual(40)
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
        const panel = page.locator(`#${await button.getAttribute('aria-controls')}`)
        await button.click()
        await expect(panel).toBeVisible()
        expect(await panel.evaluate((element) => getComputedStyle(element).overflowY)).toBe(
          'visible',
        )
        await panel.scrollIntoViewIfNeeded()
        const clause = panel.locator('.kos-rules__clause')
        if (await clause.count()) {
          await clause.scrollIntoViewIfNeeded()
          const bounds = await requireBoundingBox(clause)
          expect(bounds.x).toBeGreaterThanOrEqual(0)
          expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width)
        }
      }
      if (viewport.width === 1280) {
        const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight)
        expect(scrollHeight).toBeGreaterThan(viewport.height)
      }
      await page.screenshot({ path: test.info().outputPath('rules.png') })

      const reviews = page.locator('.kos-reviews')
      const aspectColumns = await reviews
        .locator('.kos-reviews__aspects')
        .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length)
      const reviewWidth = (await requireBoundingBox(reviews)).width
      expect(aspectColumns).toBe(reviewWidth >= 600 ? 2 : 1)
      await reviews.scrollIntoViewIfNeeded()
      await page.screenshot({ path: test.info().outputPath('reviews.png') })
    })

    test('owner routes do not scroll sideways', async ({ page }) => {
      await loginAs(page, 'owner')

      for (const url of OWNER_ROUTES) {
        await settle(page, url)
        expect(await getHorizontalOverflow(page), `${url} at ${viewport.name}`).toBeLessThanOrEqual(
          0,
        )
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
      const box = await requireBoundingBox(form)
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
      expect(await getHorizontalOverflow(page)).toBeLessThanOrEqual(0)
    })

    test('the stepped sign-in (steps 1 and 2) and a long kuitansi fit', async ({ page }) => {
      await ownIp(page)
      await settle(page, '/masuk')
      expect(
        await getHorizontalOverflow(page),
        `/masuk step 1 at ${viewport.name}`,
      ).toBeLessThanOrEqual(0)

      await settle(page, '/masuk?peran=pemilik')
      await page.locator('main').getByRole('button', { name: 'Daftar baru' }).click()
      expect(
        await getHorizontalOverflow(page),
        `/masuk register at ${viewport.name}`,
      ).toBeLessThanOrEqual(0)

      const email = `resp-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`
      const form = page.locator('main')
      await form
        .getByLabel('Nama Lengkap')
        .fill('Penguji Responsif Dengan Nama Yang Sangat Panjang Sekali')
      await form.getByLabel('Email').fill(email)
      await form.getByLabel('Kata Sandi', { exact: true }).fill('Sandi-rahasia-123')
      await form.getByLabel(/Saya menyetujui/).check()
      await form.getByRole('button', { name: 'Daftar Sekarang' }).click()
      await expect(page).toHaveURL(/langkah=2/)
      await expect(form.getByLabel('Kode verifikasi')).toBeVisible()
      expect(
        await getHorizontalOverflow(page),
        `/masuk step 2 at ${viewport.name}`,
      ).toBeLessThanOrEqual(0)

      await loginAs(page, 'student')
      const repeatLongText = (count: number) => 'Sangat Panjang '.repeat(count).trim()
      await page.route('**/api/trpc/kuitansi.get*', (route) =>
        route.fulfill(
          buildTrpcResponse({
            receiptNumber: 7,
            receiptNo: 'KB/2026/11/0007',
            paidAt: '2026-11-03T05:00:00.000Z',
            amount: 1_425_000,
            status: 'PAID',
            breakdown: {
              rent: 1_500_000,
              applicationFee: 25_000,
              discount: 100_000,
              total: 1_425_000,
            },
            reference: 'py_e2e_' + 'x'.repeat(60),
            method: 'XENDIT',
            manual: null,
            payer: { name: repeatLongText(3), campus: 'BINUS' },
            kos: {
              id: 'kos-1',
              name: repeatLongText(4),
              address: `Jl. ${repeatLongText(5)} No. 12`,
              city: 'Jakarta Barat',
            },
            room: { roomNumber: '101', floor: 1, type: 'Deluxe AC' },
            period: {
              periodStart: '2026-11-03',
              periodEnd: '2026-12-02',
              dueDate: '2026-11-03',
            },
            owner: { name: repeatLongText(3) },
          }),
        ),
      )
      await settle(page, '/kuitansi/7')
      await expect(page.getByTestId('kuitansi-no')).toBeVisible()
      expect(
        await getHorizontalOverflow(page),
        `/kuitansi/7 at ${viewport.name}`,
      ).toBeLessThanOrEqual(0)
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
        const cardBox = await requireBoundingBox(cards.nth(i))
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

    test('owner mark-paid modal fits the viewport and its buttons are reachable', async ({
      page,
    }) => {
      await loginAs(page, 'owner')
      await settle(page, '/owner/dashboard')
      await page.getByRole('button', { name: /Tandai Lunas/ }).first().click()

      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      const box = await requireBoundingBox(dialog)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)

      const cancel = dialog.getByRole('button', { name: 'Batal' })
      await cancel.scrollIntoViewIfNeeded()
      await expect(cancel).toBeInViewport()
    })
  })
}

test.describe('phone-only layout', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('mobile dock tap targets are at least 40px and clear the page end', async ({ page }) => {
    await loginAs(page, 'student')
    await settle(page, '/profile')

    const links = page.locator('.mobile-only-dock a')
    expect(await links.count()).toBeGreaterThanOrEqual(3)
    for (const link of await links.all()) {
      const linkBox = await requireBoundingBox(link)
      expect(linkBox.height).toBeGreaterThanOrEqual(40)
      expect(linkBox.width).toBeGreaterThanOrEqual(40)
    }

    await expect
      .poll(async () => {
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
        const dock = await requireBoundingBox(page.locator('.mobile-only-dock'))
        const footer = await requireBoundingBox(page.locator('footer'))
        return footer.y + footer.height - (dock.y + 1)
      })
      .toBeLessThanOrEqual(0)
  })

  test('owner room board becomes stacked cards on a phone', async ({ page }) => {
    await loginAs(page, 'owner')
    await settle(page, '/owner/dashboard')

    const row = page.getByRole('row').filter({ hasText: 'Kamar 101' })
    await expect(row).toBeVisible()
    const rowBox = await requireBoundingBox(row)
    expect(rowBox.width).toBeLessThanOrEqual(390)

    await row.getByRole('button', { name: /Aksi lainnya/ }).click()
    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    const menuBox = await requireBoundingBox(menu)
    expect(menuBox.x).toBeGreaterThanOrEqual(0)
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(390)
  })

  test('search filter popover stays inside the viewport', async ({ page }) => {
    await loginAs(page, 'student')
    await settle(page, '/search')
    await page.getByRole('button', { name: /^Filter/ }).click()

    const panel = page.locator('.kobo-popover').first()
    await expect(panel).toBeVisible()
    const panelBox = await requireBoundingBox(panel)
    expect(panelBox.x).toBeGreaterThanOrEqual(0)
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(390)
  })

  test('owner room list becomes label/value cards on a phone', async ({ page }) => {
    await loginAs(page, 'owner')
    await settle(page, '/owner/kos')

    const row = page.getByRole('row').filter({ hasText: 'Lt. 1' }).first()
    await expect(row).toBeVisible()
    const rowBox = await requireBoundingBox(row)
    expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(390)
    expect(await getHorizontalOverflow(page)).toBeLessThanOrEqual(0)

    const action = row.getByRole('button', { name: /Aksi Kamar/ })
    const actionBox = await requireBoundingBox(action)
    expect(actionBox.width).toBeGreaterThanOrEqual(40)
    expect(actionBox.height).toBeGreaterThanOrEqual(40)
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

    const probe = await requireBoundingBox(page.locator('#probe'))
    const dock = await requireBoundingBox(page.locator('.mobile-only-dock'))
    expect(probe.y + probe.height).toBeLessThanOrEqual(dock.y)
    expect(probe.width).toBeGreaterThanOrEqual(390 - 40)
  })
})

test.describe('200% text', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('public and owner pages do not scroll sideways at 200% root font', async ({ page }) => {
    await loginAs(page, 'owner')

    for (const url of ['/', '/search', '/kos/kos-1', '/owner/dashboard']) {
      await settle(page, url)
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%'
      })
      expect(await getHorizontalOverflow(page), `${url} at 200% text`).toBeLessThanOrEqual(0)
    }
  })

  test('kos detail related cards reflow at 200% text on a 1280 laptop', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 650 })
    await settle(page, '/kos/kos-1')
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await page.locator('.detail-related').scrollIntoViewIfNeeded()
    expect(await getHorizontalOverflow(page), '/kos/kos-1 at 200% text, 1280').toBeLessThanOrEqual(
      0,
    )
  })

  test('the controls collapsed by the narrow header keep an accessible name', async ({ page }) => {
    await settle(page, '/')
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await expect(page.getByRole('button', { name: 'Masuk', exact: true })).toBeVisible()
    await expect(page.locator('.kobo-nav-mykos')).toBeVisible()
  })
})

test.describe('tap target floor', () => {
  const getElementHeights = (page: Page, selector: string) =>
    page
      .locator(selector)
      .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height))

  test('sign-in links, owner tenant link and the checkout back link are 24px', async ({ page }) => {
    await settle(page, '/masuk')
    for (const name of ['Lupa kata sandi?', 'Daftar baru']) {
      const box = await requireBoundingBox(page.getByRole('button', { name, exact: true }))
      expect(box.height, name).toBeGreaterThanOrEqual(24)
    }

    await loginAs(page, 'student')
    await settle(page, '/kos/kos-1')
    await page.getByRole('button', { name: 'Ajukan Sewa' }).click()
    await expect(page).toHaveURL(/[/]checkout[/]/)
    const back = await requireBoundingBox(page.locator('.kobo-back'))
    expect(back.height, 'Kembali').toBeGreaterThanOrEqual(24)

    await page.route('**/api/trpc/booking.mine*', (route) =>
      route.fulfill(
        buildTrpcResponse([
          buildTenancy('t-1', 'ACTIVE', 'paid', [
            buildInvoice('i-1', { status: 'PAID', receiptNo: 'KB-0001', receiptNumber: 1 }),
          ]),
        ]),
      ),
    )
    await settle(page, '/my-kos')
    await page.unroute('**/api/trpc/booking.mine*')
    const links = await getElementHeights(page, '.mk-link')
    expect(links.length, 'my-kos invoice links').toBeGreaterThan(0)
    for (const height of links) {
      expect(height, 'my-kos invoice link').toBeGreaterThanOrEqual(24)
    }

    await loginAs(page, 'owner')
    await settle(page, '/owner/dashboard?tab=tindakan')
    const subLinks = await getElementHeights(page, '.od-person--sub')
    expect(subLinks.length).toBeGreaterThan(0)
    for (const height of subLinks) {
      expect(height, 'Lihat profil penyewa').toBeGreaterThanOrEqual(24)
    }
  })
})
