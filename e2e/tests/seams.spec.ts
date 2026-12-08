import { expect, test } from './fixtures'
import {
  heldRoom,
  latestPayment,
  sessionCompleted,
  sessionExpired,
  sql,
  stubXenditCheckout,
  tick,
  watch,
  webhook,
  type TickWorker,
} from './seams'

test.skip(
  Boolean(process.env.BASE_URL),
  'needs the e2e hooks, which only the local e2e server mounts',
)

test('every worker tick answers ok', async ({ request }) => {
  const workers = ['sweep', 'refunds', 'waitlist', 'outbox'] satisfies TickWorker[]

  for (const worker of workers) {
    await expect(tick(request, worker), worker).resolves.not.toBeUndefined()
  }

  const invalidResponse = await request.post('/api/__e2e/tick', { data: { worker: 'nope' } })
  expect(invalidResponse.status()).toBe(400)
})

test(
  'a real student pays through the stubbed hosted checkout and is only Lunas once the webhook arrives',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'seam-pay' })
    const { page, ctx } = held.student
    watch(page, problems)
    await stubXenditCheckout(ctx)

    try {
      await page.goto('/my-kos')
      const row = page.getByRole('row').filter({ hasText: 'Bulan 1' })
      await expect(row).toContainText('Belum dibayar')
      await row.getByRole('button', { name: 'Bayar Sekarang' }).click()

      await page.waitForURL(/^https:\/\/checkout-staging\.xendit\.co\//)
      const attempt = await latestPayment(held.invoiceId)
      expect(attempt).toMatchObject({ provider: 'XENDIT', status: 'PENDING' })

      await page.getByRole('link', { name: 'Bayar (simulasi)' }).click()
      await page.waitForURL(/\/my-kos\?payment=/)
      const returnedRow = page.getByRole('row').filter({ hasText: 'Bulan 1' })
      await expect(returnedRow.getByRole('status')).toContainText(
        /Memeriksa status secara otomatis|Menunggu konfirmasi pembayaran|Pembayaran belum terkonfirmasi/,
      )
      await expect(returnedRow).not.toContainText('Lunas')
      expect((await latestPayment(held.invoiceId)).status).toBe('PENDING')

      const result = await webhook(page.request, sessionCompleted(attempt.id, attempt.amount))
      expect(result).toEqual({ status: 200, json: { ok: true, result: 'SETTLED' } })
      expect(await latestPayment(held.invoiceId)).toMatchObject({ status: 'PAID' })
      const [invoice] = await sql<{ status: string }>('SELECT status FROM "Invoice" WHERE id = $1', [
        held.invoiceId,
      ])
      expect(invoice.status).toBe('PAID')
      const [tenancy] = await sql<{ status: string }>('SELECT status FROM "Tenancy" WHERE id = $1', [
        held.tenancyId,
      ])
      expect(tenancy.status).toBe('ACTIVE')

      await page.goto('/my-kos')
      const settledRow = page.getByRole('row').filter({ hasText: 'Bulan 1' })
      await expect(settledRow).toContainText('Lunas')
      await expect(settledRow.getByRole('button', { name: 'Bayar Sekarang' })).toHaveCount(0)

      const duplicate = await webhook(page.request, sessionCompleted(attempt.id, attempt.amount))
      expect(duplicate.json.result).toBe('DUPLICATE')
    } finally {
      await held.owner.ctx.close()
      await ctx.close()
    }
  },
)

test(
  'webhooks: a wrong token is refused unrecorded; an unknown reference is audited and ignored',
  async ({ request }) => {
    const reference = `seam-unknown-${Date.now()}-${Math.floor(Math.random() * 1e6)}`

    const wrongTokenResponse = await webhook(request, sessionExpired(reference), 'wrong-token')
    expect(wrongTokenResponse).toEqual({
      status: 401,
      json: { ok: false, error: 'Token tidak valid.' },
    })
    const missingTokenResponse = await webhook(request, sessionExpired(reference), null)
    expect(missingTokenResponse.status).toBe(401)
    const unrecordedRows = await sql(
      `SELECT id FROM "PaymentWebhookEvent" WHERE "externalResourceId" LIKE $1`,
      [`%${reference}%`],
    )
    expect(unrecordedRows).toHaveLength(0)

    const unknownReferenceResponse = await webhook(request, sessionExpired(reference))
    expect(unknownReferenceResponse.status).toBe(200)
    expect(unknownReferenceResponse.json.result).toBe('UNMATCHED')
    const rows = await sql<{ result: string; paymentId: string | null }>(
      `SELECT result, "paymentId" FROM "PaymentWebhookEvent" WHERE "externalResourceId" LIKE $1`,
      [`%${reference}%`],
    )
    expect(rows).toHaveLength(1)
    expect(['UNMATCHED', 'IGNORED']).toContain(rows[0].result)
    expect(rows[0].paymentId).toBeNull()
  },
)
