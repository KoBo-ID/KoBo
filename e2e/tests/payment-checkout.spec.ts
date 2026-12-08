import type { Page, Route } from '@playwright/test'

import { expect, loginAs, test } from './fixtures'

const MS_PER_MINUTE = 60_000
const MS_PER_HOUR = 3_600_000

const buildTrpcResponse = (data: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ result: { data } }),
})

const offsetIsoTimestamp = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString()

const buildPayment = (overrides: Record<string, unknown> = {}) => ({
  id: 'pay-1',
  provider: 'XENDIT',
  status: 'PENDING',
  checkoutUrl: null,
  expiresAt: offsetIsoTimestamp(20 * MS_PER_MINUTE),
  paidAt: null,
  receiptNumber: null,
  receiptNo: null,
  ...overrides,
})

const buildTenancies = (invoiceOverrides: Record<string, unknown>) => [
  {
    id: 't-1',
    status: 'PENDING',
    derivedStatus: 'booking',
    startDate: '2026-11-01',
    durationMonths: 3,
    expiresAt: offsetIsoTimestamp(6 * MS_PER_HOUR),
    endCause: null,
    kos: {
      id: 'kos-1',
      name: 'Kos Uji Bayar',
      address: 'Jl. Uji',
      image: null,
      ownerName: 'Pemilik',
      ownerPhone: null,
    },
    room: {
      id: 'room-1',
      roomNumber: 'A1',
      floor: 1,
      type: 'Standar',
      priceMonthly: 1_000_000,
    },
    invoices: [
      {
        id: 'inv-1',
        status: 'UNPAID',
        dueDate: '2026-11-01',
        amount: 1_000_000,
        receiptNo: null,
        receiptNumber: null,
        activePayment: null,
        latestPayment: null,
        canPay: true,
        ...invoiceOverrides,
      },
    ],
    canReview: false,
    review: null,
  },
]

async function stubTrpcRoutes(
  page: Page,
  handlers: Record<string, (route: Route) => Promise<void> | void>,
) {
  for (const [procedure, handler] of Object.entries(handlers)) {
    await page.route(`**/api/trpc/${procedure}*`, handler)
  }
}

test('Bayar Sekarang redirects to a known https checkout host', async ({ page }) => {
  await loginAs(page, 'student')
  await page.route('https://checkout-staging.xendit.co/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<h1>Xendit checkout</h1>',
    }),
  )
  await stubTrpcRoutes(page, {
    'booking.mine': (route) => route.fulfill(buildTrpcResponse(buildTenancies({}))),
    'payment.start': (route) =>
      route.fulfill(
        buildTrpcResponse({
          kind: 'REDIRECT',
          paymentId: 'pay-1',
          checkoutUrl: 'https://checkout-staging.xendit.co/web/abc',
          expiresAt: offsetIsoTimestamp(MS_PER_MINUTE),
        }),
      ),
  })

  await page.goto('/my-kos')
  await page.getByRole('button', { name: 'Bayar Sekarang' }).click()

  await page.waitForURL(/checkout-staging\.xendit\.co/)
})

test('an untrusted checkout URL is refused and the tenant stays on KoBo', async ({ page }) => {
  await loginAs(page, 'student')
  await stubTrpcRoutes(page, {
    'booking.mine': (route) => route.fulfill(buildTrpcResponse(buildTenancies({}))),
    'payment.start': (route) =>
      route.fulfill(
        buildTrpcResponse({
          kind: 'REDIRECT',
          paymentId: 'pay-1',
          checkoutUrl: 'https://evil.example/pay',
          expiresAt: offsetIsoTimestamp(MS_PER_MINUTE),
        }),
      ),
  })

  await page.goto('/my-kos')
  await page.getByRole('button', { name: 'Bayar Sekarang' }).click()

  await expect(page.getByRole('alert')).toContainText('Tautan pembayaran tidak valid')
  await expect(page).toHaveURL(/\/my-kos/)
})

test(
  'returning with result=success only waits, then offers Periksa Status; it never marks the invoice paid',
  async ({ page }) => {
    await loginAs(page, 'student')
    await page.clock.install()
    await stubTrpcRoutes(page, {
      'booking.mine': (route) =>
        route.fulfill(
          buildTrpcResponse(
            buildTenancies({
              canPay: false,
              activePayment: buildPayment(),
              latestPayment: buildPayment(),
            }),
          ),
        ),
      'payment.status': (route) =>
        route.fulfill(
          buildTrpcResponse({
            ...buildPayment(),
            invoiceId: 'inv-1',
            amount: 1_000_000,
            tenancyStatus: 'PENDING',
            refund: null,
          }),
        ),
    })

    await page.goto('/my-kos?payment=pay-1&result=success')
    await expect(page.getByText('Memeriksa status secara otomatis…')).toBeVisible()
    await expect(page.getByText('Menunggu konfirmasi', { exact: true })).toBeVisible()
    await expect(page.getByText('Belum dibayar')).toHaveCount(0)

    await page.clock.fastForward(65_000)

    await expect(page.getByRole('button', { name: /Periksa Status/ })).toBeVisible()
    await expect(page.getByText('Lunas')).toHaveCount(0)
  },
)

test('an expired attempt explains itself and offers a fresh Bayar Sekarang', async ({ page }) => {
  await loginAs(page, 'student')
  await stubTrpcRoutes(page, {
    'booking.mine': (route) =>
      route.fulfill(
        buildTrpcResponse(
          buildTenancies({
            canPay: true,
            activePayment: null,
            latestPayment: buildPayment({ status: 'EXPIRED' }),
          }),
        ),
      ),
  })

  await page.goto('/my-kos')

  await expect(page.getByText('Sesi pembayaran sebelumnya berakhir')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Bayar Sekarang' })).toBeVisible()
})

const TEST_VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1280, height: 650 },
]

for (const viewport of TEST_VIEWPORTS) {
  test(`payment actions do not overflow the page at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await loginAs(page, 'student')
    await stubTrpcRoutes(page, {
      'booking.mine': (route) =>
        route.fulfill(
          buildTrpcResponse(
            buildTenancies({
              canPay: true,
              latestPayment: buildPayment({ status: 'EXPIRED' }),
            }),
          ),
        ),
    })

    await page.goto('/my-kos')
    await expect(page.getByRole('button', { name: 'Bayar Sekarang' })).toBeVisible()

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)

    const box = await page.getByRole('button', { name: 'Bayar Sekarang' }).boundingBox()
    if (!box) {
      throw new Error('Expected Bayar Sekarang button to have a bounding box')
    }

    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
  })
}
