import type { BrowserContext, Page } from '@playwright/test'

import { expect, test } from './fixtures'
import {
  expectHttpErrors,
  expireAttempt,
  heldRoom,
  latestPayment,
  sql,
  staleCreating,
  watch,
} from './seams'

test.skip(
  !!process.env.BASE_URL,
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const RECEIPT_PATTERN = /^KB\/\d{4}\/\d{2}\/\d{4}$/
const MOBILE_VIEWPORT = { width: 390, height: 844 }

const getFirstMonthRow = (page: Page) => page.getByRole('row').filter({ hasText: 'Bulan 1' })
const getStatusHint = (page: Page) => getFirstMonthRow(page).getByRole('status')

const fetchPaymentAttempts = (invoiceId: string) =>
  sql<{ id: string; status: string; provider: string }>(
    'SELECT id, status, provider FROM "Payment" WHERE "invoiceId" = $1 ORDER BY "createdAt"',
    [invoiceId],
  )

const closeContexts = (...contexts: BrowserContext[]) =>
  Promise.all(contexts.map((context) => context.close()))

async function expectNoHorizontalOverflow(page: Page) {
  const fitsViewport = await page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
  )
  expect(fitsViewport, 'page scrolls sideways').toBe(true)
}

test(
  'a demo student simulates payment and the rental turns active with a receipt, on both sides',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'mock-pay', demo: true })
    const { owner, student } = held
    const room = owner.rooms[0]
    watch(owner.page, problems)

    try {
      await student.page.goto('/my-kos')
      const row = getFirstMonthRow(student.page)

      await test.step(
        'before paying: Belum dibayar, a deadline and a pay button, no simulator yet',
        async () => {
          await expect(student.page.getByTestId('tenancy-card')).toHaveAttribute(
            'data-status',
            'PENDING',
          )
          await expect(row).toContainText('Belum dibayar')
          await expect(student.page.getByText(/Kamar ditahan sampai/)).toBeVisible()
          await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toHaveCount(0)
        },
      )

      await test.step(
        'Bayar Sekarang opens a labelled simulator instead of a redirect',
        async () => {
          await row.getByRole('button', { name: 'Bayar Sekarang' }).click()
          await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toBeVisible()
          await expect(student.page).toHaveURL(/\/my-kos$/)
          expect(await latestPayment(held.invoiceId)).toMatchObject({
            provider: 'MOCK',
            status: 'PENDING',
          })
          await expect(row).not.toContainText('Lunas')
        },
      )

      await test.step(
        'simulating settles: Lunas, active rental, receipt link, no pay button',
        async () => {
          await row.getByRole('button', { name: 'Selesaikan Pembayaran' }).click()
          await expect(row).toContainText('Lunas')
          await expect(row.getByRole('button', { name: 'Bayar Sekarang' })).toHaveCount(0)
          await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toHaveCount(0)
          await expect(row.getByRole('link', { name: RECEIPT_PATTERN })).toBeVisible()

          const card = student.page.getByTestId('tenancy-card')
          await expect(card).toHaveAttribute('data-status', 'ACTIVE')
          await expect(card.getByText('Sewa Aktif')).toBeVisible()
          await expect(card.getByText('Pembayaran tercatat di KoBo')).toBeVisible()
          await expect(card.getByRole('link', { name: 'Lihat Kuitansi Resmi' })).toBeVisible()

          const [invoice] = await sql<{ status: string }>(
            'SELECT status FROM "Invoice" WHERE id = $1',
            [held.invoiceId],
          )
          expect(invoice.status).toBe('PAID')
        },
      )

      await test.step(
        'the owner board shows Lunas; a MOCK payment carries no verification label',
        async () => {
          await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}`)
          const boardRow = owner.page
            .getByRole('row')
            .filter({ hasText: `Kamar ${room.roomNumber}` })
          await expect(boardRow.getByText('Lunas', { exact: true })).toBeVisible()
          await expect(boardRow.getByTestId('payment-label')).toHaveCount(0)
          await expect(
            boardRow.getByRole('link', { name: `Lihat kuitansi Kamar ${room.roomNumber}` }),
          ).toBeVisible()
        },
      )

      await test.step('the receipt mails for student and owner are queued', async () => {
        await expect
          .poll(async () => {
            const rows = await sql(
              'SELECT id FROM "EmailOutbox" WHERE "to" = $1 AND template = $2',
              [student.email, 'payment-received'],
            )
            return rows.length
          })
          .toBe(1)

        await expect
          .poll(async () => {
            const rows = await sql(
              'SELECT id FROM "EmailOutbox" WHERE "to" = $1 AND template = $2',
              [owner.email, 'payment-received-owner'],
            )
            return rows.length
          })
          .toBe(1)
      })

      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test(
  'an expired attempt explains itself and Bayar Sekarang opens a fresh one',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'mock-exp', demo: true })
    const { owner, student } = held
    watch(student.page, problems)

    try {
      await student.page.goto('/my-kos')
      const row = getFirstMonthRow(student.page)
      await row.getByRole('button', { name: 'Bayar Sekarang' }).click()
      await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toBeVisible()
      const firstAttempt = await latestPayment(held.invoiceId)

      await test.step('the session lapses: hint, pay button, no simulator', async () => {
        await expireAttempt(firstAttempt.id)
        await student.page.reload()
        await expect(getStatusHint(student.page)).toHaveText(
          'Sesi pembayaran sebelumnya berakhir. Silakan mulai pembayaran baru.',
        )
        await expect(row.getByRole('button', { name: 'Bayar Sekarang' })).toBeVisible()
        await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toHaveCount(0)
        await expect(row).toContainText('Belum dibayar')
      })

      await test.step(
        'paying again makes a new attempt, and the old one stays EXPIRED',
        async () => {
          await row.getByRole('button', { name: 'Bayar Sekarang' }).click()
          await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toBeVisible()
          await expect(row).not.toContainText('Sesi pembayaran sebelumnya berakhir')

          const rows = await fetchPaymentAttempts(held.invoiceId)
          expect(rows.map((attempt) => attempt.status)).toEqual(['EXPIRED', 'PENDING'])
          expect(rows[1].id).not.toBe(firstAttempt.id)
        },
      )

      await test.step('the fresh attempt settles the invoice', async () => {
        await row.getByRole('button', { name: 'Selesaikan Pembayaran' }).click()
        await expect(row).toContainText('Lunas')
      })

      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test(
  'a CREATING attempt whose session lapsed is failed and replaced when the student pays again',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'mock-stale', demo: true })
    const { owner, student } = held
    watch(student.page, problems)

    try {
      await student.page.goto('/my-kos')
      const row = getFirstMonthRow(student.page)
      await row.getByRole('button', { name: 'Bayar Sekarang' }).click()
      await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toBeVisible()

      const stuckAttempt = await latestPayment(held.invoiceId)
      await staleCreating(stuckAttempt.id)
      await sql(`UPDATE "Payment" SET "expiresAt" = now() - interval '1 minute' WHERE id = $1`, [
        stuckAttempt.id,
      ])

      await test.step('with no live session the student is offered a fresh payment', async () => {
        await student.page.reload()
        await expect(row).toContainText('Belum dibayar')
        await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toHaveCount(0)
        await expect(row.getByRole('button', { name: 'Bayar Sekarang' })).toBeVisible()
      })

      await test.step('paying again fails the stale row and opens a new PENDING one', async () => {
        await row.getByRole('button', { name: 'Bayar Sekarang' }).click()
        await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toBeVisible()

        const rows = await fetchPaymentAttempts(held.invoiceId)
        expect(rows.map((attempt) => attempt.status)).toEqual(['FAILED', 'PENDING'])

        const [{ failureCode }] = await sql<{ failureCode: string }>(
          'SELECT "failureCode" FROM "Payment" WHERE id = $1',
          [stuckAttempt.id],
        )
        expect(failureCode).toBe('STALE_CREATING')
      })

      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test(
  'a stale CREATING row that still has session time frees the student and owner board immediately',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'mock-stuck', demo: true })
    const { owner, student } = held
    const room = owner.rooms[0]
    watch(student.page, problems)
    watch(owner.page, problems)

    try {
      await student.page.goto('/my-kos')
      const row = getFirstMonthRow(student.page)
      await row.getByRole('button', { name: 'Bayar Sekarang' }).click()
      await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toBeVisible()

      const stuckAttempt = await latestPayment(held.invoiceId)
      await staleCreating(stuckAttempt.id)

      await test.step(
        'student sees Bayar Sekarang (not a dead-end Periksa Status) and owner board does not block manual payment',
        async () => {
          await student.page.reload()
          await expect(getStatusHint(student.page)).toHaveText(
            'Sesi pembayaran sebelumnya berakhir. Silakan mulai pembayaran baru.',
          )
          await expect(row.getByRole('button', { name: 'Bayar Sekarang' })).toBeVisible()
          await expect(row.getByRole('button', { name: 'Periksa Status' })).toHaveCount(0)
          await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toHaveCount(0)

          await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}`)
          const boardRow = owner.page
            .getByRole('row')
            .filter({ hasText: `Kamar ${room.roomNumber}` })
          await expect(boardRow.getByText('Dipesan', { exact: true })).toBeVisible()
          await expect(boardRow.getByTestId('payment-label')).toHaveCount(0)
          await expect(
            owner.page.getByRole('button', { name: `Tandai Lunas Kamar ${room.roomNumber}` }),
          ).toBeEnabled()
        },
      )

      await test.step(
        'clicking Bayar Sekarang reaps the stale CREATING row and opens a fresh PENDING attempt',
        async () => {
          await row.getByRole('button', { name: 'Bayar Sekarang' }).click()
          await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toBeVisible()

          const rows = await fetchPaymentAttempts(held.invoiceId)
          expect(rows.map((attempt) => attempt.status)).toEqual(['FAILED', 'PENDING'])

          const [{ failureCode }] = await sql<{ failureCode: string }>(
            'SELECT "failureCode" FROM "Payment" WHERE id = $1',
            [stuckAttempt.id],
          )
          expect(failureCode).toBe('STALE_CREATING')
        },
      )

      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test(
  'two tabs — paying in one leaves the other stale, and its simulate fails with a clear message',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'mock-tabs', demo: true })
    const { owner, student } = held
    const firstTab = student.page
    const secondTab = await student.ctx.newPage()
    watch(firstTab, problems)
    watch(secondTab, problems)

    try {
      await firstTab.goto('/my-kos')
      await getFirstMonthRow(firstTab).getByRole('button', { name: 'Bayar Sekarang' }).click()
      await expect(
        getFirstMonthRow(firstTab).getByRole('button', { name: 'Selesaikan Pembayaran' }),
      ).toBeVisible()

      await secondTab.goto('/my-kos')
      await expect(
        getFirstMonthRow(secondTab).getByRole('button', { name: 'Selesaikan Pembayaran' }),
      ).toBeVisible()

      await test.step('tab A pays', async () => {
        await getFirstMonthRow(firstTab)
          .getByRole('button', { name: 'Selesaikan Pembayaran' })
          .click()
        await expect(getFirstMonthRow(firstTab)).toContainText('Lunas')
      })

      await test.step(
        'tab B still shows the simulator; using it is refused in words, not silence',
        async () => {
          await expect(getFirstMonthRow(secondTab)).toContainText('Belum dibayar')
          await getFirstMonthRow(secondTab)
            .getByRole('button', { name: 'Selesaikan Pembayaran' })
            .click()
          await expect(getFirstMonthRow(secondTab).getByRole('alert')).toHaveText(
            'Pembayaran tidak ditemukan atau sudah diproses.',
          )

          const rows = await fetchPaymentAttempts(held.invoiceId)
          expect(rows.filter((payment) => payment.status === 'PAID')).toHaveLength(1)
          expectHttpErrors(problems, 404)
        },
      )

      await test.step('a reload of the stale tab shows the server state', async () => {
        await secondTab.reload()
        await expect(getFirstMonthRow(secondTab)).toContainText('Lunas')
        await expect(
          getFirstMonthRow(secondTab).getByRole('button', { name: 'Selesaikan Pembayaran' }),
        ).toHaveCount(0)
      })

      await test.step('back and forward keep the server state', async () => {
        await firstTab.goto('/')
        await firstTab.goBack()
        await expect(getFirstMonthRow(firstTab)).toContainText('Lunas')
        await firstTab.goForward()
        await firstTab.goBack()
        await expect(getFirstMonthRow(firstTab)).toContainText('Lunas')
        await expect(
          getFirstMonthRow(firstTab).getByRole('button', { name: 'Bayar Sekarang' }),
        ).toHaveCount(0)
      })

      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test(
  'reload mid-payment keeps the live attempt instead of opening a second one',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'mock-reload', demo: true })
    const { owner, student } = held
    watch(student.page, problems)

    try {
      await student.page.goto('/my-kos')
      const row = getFirstMonthRow(student.page)
      await row.getByRole('button', { name: 'Bayar Sekarang' }).click()
      await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toBeVisible()

      await student.page.reload()

      await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toBeVisible()
      expect(await fetchPaymentAttempts(held.invoiceId)).toHaveLength(1)
      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test('the pay flow does not scroll sideways at 390x844', async ({ browser, problems }) => {
  const held = await heldRoom(browser, { label: 'mock-phone', demo: true })
  const { owner, student } = held
  watch(student.page, problems)

  try {
    await student.page.setViewportSize(MOBILE_VIEWPORT)
    await student.page.goto('/my-kos')
    const row = getFirstMonthRow(student.page)
    await expect(row).toContainText('Belum dibayar')
    await expectNoHorizontalOverflow(student.page)

    await row.getByRole('button', { name: 'Bayar Sekarang' }).click()
    await expect(row.getByRole('button', { name: 'Selesaikan Pembayaran' })).toBeVisible()
    await expectNoHorizontalOverflow(student.page)

    await expireAttempt((await latestPayment(held.invoiceId)).id)
    await student.page.reload()
    await expect(getStatusHint(student.page)).toContainText('Sesi pembayaran sebelumnya berakhir')
    await expectNoHorizontalOverflow(student.page)

    await row.getByRole('button', { name: 'Bayar Sekarang' }).click()
    await row.getByRole('button', { name: 'Selesaikan Pembayaran' }).click()
    await expect(row).toContainText('Lunas')
    await expectNoHorizontalOverflow(student.page)

    await student.page.getByRole('link', { name: 'Lihat Kuitansi Resmi' }).click()
    await expect(student.page.getByTestId('kuitansi-no')).toBeVisible()
    await expectNoHorizontalOverflow(student.page)
    expectHttpErrors(problems)
  } finally {
    await closeContexts(owner.ctx, student.ctx)
  }
})
