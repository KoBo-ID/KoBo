import type { BrowserContext, Page } from '@playwright/test'

import { expect, test } from './fixtures'
import {
  expectHttpErrors,
  heldRoom,
  latestPayment,
  sessionCompleted,
  sessionExpired,
  sql,
  stubXenditCheckout,
  watch,
  webhook,
  xendit,
  type HeldRoom,
} from './seams'

test.skip(
  !!process.env.BASE_URL,
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const CHECKOUT_URL_PATTERN = /^https:\/\/checkout-staging\.xendit\.co\//
const RETURN_URL_PATTERN = /\/my-kos\?payment=/

const getFirstMonthRow = (page: Page) => page.getByRole('row').filter({ hasText: 'Bulan 1' })
const getStatusHint = (page: Page) => getFirstMonthRow(page).getByRole('status')

const closeContexts = (...contexts: BrowserContext[]) =>
  Promise.all(contexts.map((context) => context.close()))

async function fetchPaymentStatuses(invoiceId: string) {
  const rows = await sql<{ status: string }>(
    'SELECT status FROM "Payment" WHERE "invoiceId" = $1 ORDER BY "createdAt"',
    [invoiceId],
  )
  return rows.map((row) => row.status)
}

async function setupXenditHold(
  browser: Parameters<typeof heldRoom>[0],
  label: string,
  problems: string[],
): Promise<HeldRoom> {
  const held = await heldRoom(browser, { label })
  await stubXenditCheckout(held.student.ctx)
  watch(held.student.page, problems)
  watch(held.owner.page, problems)

  return held
}

async function startPayment(page: Page, invoiceId: string) {
  await page.goto('/my-kos')
  await getFirstMonthRow(page).getByRole('button', { name: 'Bayar Sekarang' }).click()
  await page.waitForURL(CHECKOUT_URL_PATTERN)

  const attempt = await latestPayment(invoiceId)
  expect(attempt).toMatchObject({ provider: 'XENDIT', status: 'PENDING' })

  return attempt
}

test(
  'the wait ends after a minute, Periksa Status has a cooldown, and a completed session settles',
  async ({ browser, problems }) => {
    const held = await setupXenditHold(browser, 'xnd-clock', problems)
    const { owner, student } = held
    const { page } = student
    await student.ctx.clock.install()

    try {
      const attempt = await startPayment(page, held.invoiceId)
      await page.getByRole('link', { name: 'Bayar (simulasi)' }).click()
      await page.waitForURL(RETURN_URL_PATTERN)

      await test.step(
        'right after the return: waiting message, no Periksa Status, nothing claimed',
        async () => {
          await expect(getStatusHint(page)).toHaveText('Memeriksa status secara otomatis…')
          await expect(
            getFirstMonthRow(page).getByRole('button', { name: 'Periksa Status' }),
          ).toHaveCount(0)
          await expect(getFirstMonthRow(page)).not.toContainText('Lunas')
        },
      )

      await test.step('after 60 seconds the wait stops and offers a manual check', async () => {
        await page.clock.runFor(61_000)
        await expect(getStatusHint(page)).toHaveText(
          'Pembayaran belum terkonfirmasi. Periksa status untuk memastikan.',
        )
        await expect(
          getFirstMonthRow(page).getByRole('button', { name: 'Periksa Status' }),
        ).toBeVisible()
        await expect(
          getFirstMonthRow(page).getByRole('button', { name: 'Bayar Sekarang' }),
        ).toHaveCount(0)
      })

      await test.step(
        'checking while the provider still says ACTIVE starts a 30 second cooldown and changes nothing',
        async () => {
          await xendit.session(page, attempt.id, 'ACTIVE')
          await getFirstMonthRow(page).getByRole('button', { name: 'Periksa Status' }).click()

          const coolingButton = getFirstMonthRow(page).getByRole('button', {
            name: /^Periksa Status \(\d+ dtk\)$/,
          })
          await expect(coolingButton).toBeVisible()
          await expect(coolingButton).toBeDisabled()
          expect((await latestPayment(held.invoiceId)).status).toBe('PENDING')

          await expect
            .poll(
              async () => {
                await page.clock.runFor(1_000)
                return getFirstMonthRow(page)
                  .getByRole('button', { name: 'Periksa Status', exact: true })
                  .count()
              },
              { timeout: 20_000 },
            )
            .toBe(1)
          await expect(
            getFirstMonthRow(page).getByRole('button', { name: 'Periksa Status', exact: true }),
          ).toBeEnabled()
        },
      )

      await test.step(
        'once the provider reports COMPLETED, Periksa Status settles the invoice',
        async () => {
          await sql('UPDATE "Payment" SET "lastReconciledAt" = NULL WHERE id = $1', [attempt.id])
          await xendit.session(page, attempt.id, 'COMPLETED')
          await getFirstMonthRow(page)
            .getByRole('button', { name: 'Periksa Status', exact: true })
            .click()

          await expect(getFirstMonthRow(page)).toContainText('Lunas')
          await expect(
            getFirstMonthRow(page).getByRole('button', { name: /Periksa Status/ }),
          ).toHaveCount(0)
          expect((await latestPayment(held.invoiceId)).status).toBe('PAID')
          await expect(student.page.getByTestId('tenancy-card')).toHaveAttribute(
            'data-status',
            'ACTIVE',
          )
        },
      )

      await test.step('the owner board now says the money is verified', async () => {
        await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}`)
        const row = owner.page
          .getByRole('row')
          .filter({ hasText: `Kamar ${owner.rooms[0].roomNumber}` })
        await expect(row.getByText('Lunas', { exact: true })).toBeVisible()
        await expect(row.getByTestId('payment-label')).toHaveText('Pembayaran terverifikasi')
      })

      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test('a cancelled or unknown return never claims payment', async ({ browser, problems }) => {
  const held = await setupXenditHold(browser, 'xnd-return', problems)
  const { owner, student } = held
  const { page } = student

  try {
    const attempt = await startPayment(page, held.invoiceId)

    await test.step(
      'Batalkan returns with result=cancel: still waiting for the provider, not paid, attempt untouched',
      async () => {
        await page.getByRole('link', { name: 'Batalkan' }).click()
        await page.waitForURL(/result=cancel/)
        await expect(getFirstMonthRow(page)).toContainText('Belum dibayar')
        await expect(getFirstMonthRow(page)).not.toContainText('Lunas')
        expect((await latestPayment(held.invoiceId)).status).toBe('PENDING')
      },
    )

    await test.step(
      'a return link for a payment that is not the account\'s says so and cleans the URL',
      async () => {
        await page.goto('/my-kos?payment=bukan-milik-saya&result=success')
        await expect(page.getByText('Pembayaran tidak ditemukan di akun Anda.')).toBeVisible()
        await expect(page).toHaveURL(/\/my-kos$/)
        await expect(getFirstMonthRow(page)).toContainText('Belum dibayar')
      },
    )

    await test.step('another user\'s attempt id is not readable either', async () => {
      const encodedInput = encodeURIComponent(JSON.stringify({ paymentId: attempt.id }))
      const response = await owner.page.request.get(
        `/api/trpc/payment.status?input=${encodedInput}`,
      )
      expect(response.status()).toBe(404)
    })

    expectHttpErrors(problems, 404)
  } finally {
    await closeContexts(owner.ctx, student.ctx)
  }
})

test(
  'Lanjutkan Pembayaran resumes the same hosted session instead of opening a new one',
  async ({ browser, problems }) => {
    const held = await setupXenditHold(browser, 'xnd-resume', problems)
    const { owner, student } = held
    const { page } = student

    try {
      const attempt = await startPayment(page, held.invoiceId)
      const sessionUrl = page.url()
      const [{ checkoutUrl }] = await sql<{ checkoutUrl: string }>(
        'SELECT "checkoutUrl" FROM "Payment" WHERE id = $1',
        [attempt.id],
      )
      expect(sessionUrl).toBe(checkoutUrl)

      await page.goto('/my-kos')
      await expect(
        getFirstMonthRow(page).getByRole('button', { name: 'Periksa Status', exact: true }),
      ).toBeVisible()
      await expect(
        getFirstMonthRow(page).getByRole('button', { name: 'Bayar Sekarang' }),
      ).toHaveCount(0)

      await getFirstMonthRow(page).getByRole('button', { name: 'Lanjutkan Pembayaran' }).click()
      await page.waitForURL(CHECKOUT_URL_PATTERN)
      expect(page.url()).toBe(sessionUrl)
      expect(await fetchPaymentStatuses(held.invoiceId)).toEqual(['PENDING'])

      await page.goto('/my-kos')
      await xendit.session(page, attempt.id, 'ACTIVE')
      await getFirstMonthRow(page)
        .getByRole('button', { name: 'Periksa Status', exact: true })
        .click()
      await expect(getStatusHint(page)).toHaveText(
        'Pembayaran belum terkonfirmasi. Lanjutkan pembayaran atau coba periksa lagi sebentar lagi.',
      )

      await sql('UPDATE "Payment" SET "lastReconciledAt" = NULL WHERE id = $1', [attempt.id])
      await xendit.session(page, attempt.id, 'COMPLETED')
      await page.reload()
      await getFirstMonthRow(page)
        .getByRole('button', { name: 'Periksa Status', exact: true })
        .click()
      await expect(getFirstMonthRow(page)).toContainText('Lunas')
      await expect(student.page.getByTestId('tenancy-card')).toHaveAttribute(
        'data-status',
        'ACTIVE',
      )

      await getFirstMonthRow(page)
        .getByRole('link', { name: /^KB\/\d{4}\/\d{2}\/\d{4}$/ })
        .click()
      await expect(page.getByText(`py_e2e_${attempt.id}`)).toBeVisible()
      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test(
  'an expired webhook closes the attempt and the student can start a fresh one',
  async ({ browser, problems }) => {
    const held = await setupXenditHold(browser, 'xnd-expired', problems)
    const { owner, student } = held
    const { page } = student

    try {
      const firstAttempt = await startPayment(page, held.invoiceId)
      const response = await webhook(page.request, sessionExpired(firstAttempt.id))
      expect(response).toMatchObject({ status: 200, json: { ok: true } })
      expect(await fetchPaymentStatuses(held.invoiceId)).toEqual(['EXPIRED'])

      await page.goto('/my-kos')
      await expect(getStatusHint(page)).toHaveText(
        'Sesi pembayaran sebelumnya berakhir. Silakan mulai pembayaran baru.',
      )
      await expect(
        getFirstMonthRow(page).getByRole('button', { name: 'Lanjutkan Pembayaran' }),
      ).toHaveCount(0)

      await getFirstMonthRow(page).getByRole('button', { name: 'Bayar Sekarang' }).click()
      await page.waitForURL(CHECKOUT_URL_PATTERN)
      expect(await fetchPaymentStatuses(held.invoiceId)).toEqual(['EXPIRED', 'PENDING'])

      const [{ checkoutUrl: firstCheckoutUrl }] = await sql<{ checkoutUrl: string }>(
        'SELECT "checkoutUrl" FROM "Payment" WHERE id = $1',
        [firstAttempt.id],
      )
      expect(page.url()).not.toBe(firstCheckoutUrl)
      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test('the webhook can arrive before the student returns', async ({ browser, problems }) => {
  const held = await setupXenditHold(browser, 'xnd-early', problems)
  const { owner, student } = held
  const { page } = student

  try {
    const attempt = await startPayment(page, held.invoiceId)
    const webhookResponse = await webhook(
      page.request,
      sessionCompleted(attempt.id, attempt.amount),
    )
    expect(webhookResponse.json.result).toBe('SETTLED')

    await page.getByRole('link', { name: 'Bayar (simulasi)' }).click()
    await page.waitForURL(RETURN_URL_PATTERN)

    await expect(
      page.getByText('Pembayaran sudah tercatat. Kuitansi tersedia di kartu kamar.'),
    ).toBeVisible()
    await expect(page).toHaveURL(/\/my-kos$/)
    await expect(getFirstMonthRow(page)).toContainText('Lunas')
    await expect(
      getFirstMonthRow(page).getByRole('button', {
        name: /Bayar Sekarang|Lanjutkan Pembayaran|Periksa Status/,
      }),
    ).toHaveCount(0)
    expectHttpErrors(problems)
  } finally {
    await closeContexts(owner.ctx, student.ctx)
  }
})

test('duplicate and out-of-order callbacks never undo a payment', async ({ browser, problems }) => {
  const held = await setupXenditHold(browser, 'xnd-order', problems)
  const { owner, student } = held
  const { page } = student

  try {
    const attempt = await startPayment(page, held.invoiceId)

    await test.step('completed settles, a redelivery is recognised', async () => {
      const firstDelivery = await webhook(
        page.request,
        sessionCompleted(attempt.id, attempt.amount),
      )
      expect(firstDelivery.json.result).toBe('SETTLED')

      const duplicateDelivery = await webhook(
        page.request,
        sessionCompleted(attempt.id, attempt.amount),
      )
      expect(duplicateDelivery.json.result).toBe('DUPLICATE')
    })

    await test.step(
      'an expired event arriving after completed leaves the payment PAID',
      async () => {
        const lateExpired = await webhook(page.request, sessionExpired(attempt.id))
        expect(lateExpired.status).toBe(200)
        expect(lateExpired.json.result).not.toBe('SETTLED')
        expect(await fetchPaymentStatuses(held.invoiceId)).toEqual(['PAID'])

        const [invoice] = await sql<{ status: string }>(
          'SELECT status FROM "Invoice" WHERE id = $1',
          [held.invoiceId],
        )
        expect(invoice.status).toBe('PAID')

        const receipts = await sql(
          'SELECT id FROM "Payment" WHERE "invoiceId" = $1 AND "receiptNo" IS NOT NULL',
          [held.invoiceId],
        )
        expect(receipts).toHaveLength(1)
      },
    )

    await test.step('the student sees one Lunas row and no refund notice', async () => {
      await page.goto('/my-kos')
      await expect(getFirstMonthRow(page)).toContainText('Lunas')
      await expect(getFirstMonthRow(page)).not.toContainText('dikembalikan')
    })

    expectHttpErrors(problems)
  } finally {
    await closeContexts(owner.ctx, student.ctx)
  }
})

test(
  'when the provider is down the student sees an error and no attempt is left half-open',
  async ({ browser, problems }) => {
    const held = await setupXenditHold(browser, 'xnd-outage', problems)
    const { owner, student } = held
    const { page } = student

    try {
      await page.goto('/my-kos')
      await xendit.outage(page, held.invoiceId)
      await getFirstMonthRow(page).getByRole('button', { name: 'Bayar Sekarang' }).click()

      await test.step(
        'the browser shows the generic error text (BAD_GATEWAY has no own message), and stays on /my-kos',
        async () => {
          const alert = getFirstMonthRow(page).getByRole('alert')
          await expect(alert).toBeVisible()
          await expect(alert).toHaveText('Gagal membuat sesi pembayaran. Coba lagi.')
          await expect(page).toHaveURL(/\/my-kos$/)
        },
      )

      await test.step(
        'no PENDING or CREATING row remains, and the pay button is still there',
        async () => {
          const remainingStatuses = await fetchPaymentStatuses(held.invoiceId)
          const openStatuses = remainingStatuses.filter(
            (status) => status === 'PENDING' || status === 'CREATING',
          )
          expect(openStatuses).toEqual([])
          await expect(
            getFirstMonthRow(page).getByRole('button', { name: 'Bayar Sekarang' }),
          ).toBeEnabled()
          await expect(getFirstMonthRow(page)).toContainText('Belum dibayar')
        },
      )

      await test.step('trying again works: the outage was one-shot', async () => {
        await getFirstMonthRow(page).getByRole('button', { name: 'Bayar Sekarang' }).click()
        await page.waitForURL(CHECKOUT_URL_PATTERN)
        expect((await latestPayment(held.invoiceId)).status).toBe('PENDING')
      })

      const unexpectedProblems = problems.filter((problem) => !/status of 5\d\d/.test(problem))
      problems.splice(0, problems.length, ...unexpectedProblems)
      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)
