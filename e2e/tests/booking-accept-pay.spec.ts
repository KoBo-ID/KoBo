import type { BrowserContext, Page } from '@playwright/test'

import { test, expect } from './fixtures'
import {
  ageAttempt,
  expectHttpErrors,
  latestPayment,
  newContext,
  newOwnerWorld,
  newStudent,
  sessionCompleted,
  sql,
  stubXenditCheckout,
  tick,
  trpcPost,
  watch,
  webhook,
  wibDate,
  xendit,
} from './seams'

test.skip(
  !!process.env.BASE_URL,
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const PASSWORD = 'Sandi-rahasia-123'
const CHECKOUT_HOST = /^https:\/\/checkout-staging\.xendit\.co\//
const RECEIPT_NO = /^KB\/\d{4}\/\d{2}\/\d{4}$/

const digits = (text: string | null) => Number((text ?? '').replace(/\D/g, ''))
const closeAll = (...contexts: BrowserContext[]) =>
  Promise.all(contexts.map((context) => context.close()))
const boardRow = (page: Page, roomNumber: string) =>
  page.getByRole('row').filter({ hasText: `Kamar ${roomNumber}` })
const invoiceRow = (page: Page, month: number) =>
  page.getByRole('row').filter({ hasText: `Bulan ${month} ·` })
const EMAIL_OUTBOX_SQL = 'SELECT id FROM "EmailOutbox" WHERE "to" = $1 AND template = $2'

test(
  'full workflow: kos detail -> ajukan sewa -> owner accepts -> Xendit checkout & live webhook polling -> active rental, locked rent, and kuitansi',
  async ({ browser, problems }) => {
  test.setTimeout(60_000)
  const RENT = 1_500_000
  const DISCOUNT = 100_000
  const APP_FEE = 25_000
  const FIRST_INVOICE = RENT + APP_FEE - DISCOUNT
  const LEASE_TOTAL = FIRST_INVOICE + 2 * RENT

  const owner = await newOwnerWorld(browser, {
    label: 'e2e-full-own',
    rooms: 2,
    price: RENT,
    discount: DISCOUNT,
  })
  const student = await newStudent(browser, { label: 'e2e-full-stu', campus: true })
  await stubXenditCheckout(student.ctx)
  watch(student.page, problems)
  watch(owner.page, problems)

  const room = owner.rooms[0]
  const note = `Rencana masuk semester 4 (${Date.now()})`
  let invoiceId = ''
  let tenancyId = ''
  let paymentId = ''

  try {
    await test.step(
      '1. Student opens kos detail, picks 3-month lease, checks discounted quote, and clicks Ajukan Sewa',
      async () => {
        await student.page.goto(`/kos/${owner.kosId}`)
        await expect(
          student.page.getByRole('heading', { level: 1, name: owner.kosName }),
        ).toBeVisible()
        await expect(student.page.locator('.room-picker__option')).toContainText(
          '2 dari 2 kamar tersedia',
        )

        const durationGroup = student.page.getByRole('group', { name: 'Durasi sewa' })
        await durationGroup.getByRole('button', { name: '3 Bulan' }).click()
        await expect(student.page.getByTestId('sidebar-price-eligible')).toContainText(
          'Diskon Kampus Mitra',
        )
        const leaseTotal = student.page.getByTestId('sidebar-lease-total')
        await expect.poll(async () => digits(await leaseTotal.textContent())).toBe(LEASE_TOTAL)

        await student.page.getByRole('button', { name: 'Ajukan Sewa' }).click()
        await expect(student.page).toHaveURL(
          new RegExp(`/checkout/${owner.kosId}\\?room=${room.id}&duration=3`),
        )
      },
    )

    await test.step(
      '2. Student checks first-month price parity and submits rental application on /checkout',
      async () => {
        const summary = student.page
          .locator('aside')
          .getByText('Diskon Kampus Mitra', { exact: true })
        await expect(summary).toBeVisible()
        const totalRow = student.page
          .getByText('Total perkiraan', { exact: true })
          .locator('xpath=../..')
        await expect.poll(async () => digits(await totalRow.textContent())).toBe(FIRST_INVOICE)
        await expect(student.page.getByLabel('Durasi Sewa')).toHaveValue('3')

        await student.page.getByLabel('Tanggal Mulai Sewa').fill(wibDate(3))
        await student.page.getByLabel('Jurusan').fill('Teknik Informatika')
        await student.page.getByLabel('Semester').fill('4')
        await student.page.getByLabel(/Catatan untuk pemilik/).fill(note)
        await student.page.getByRole('button', { name: 'Kirim Pengajuan' }).click()

        await expect(
          student.page.getByRole('heading', { name: 'Pengajuan Terkirim' }),
        ).toBeVisible()
        await expect(
          student.page.getByText(
            'Kamar belum ditahan dan Anda belum perlu membayar sebelum pengajuan diterima.',
          ),
        ).toBeVisible()

        await student.page.getByRole('link', { name: 'Pantau Pengajuan' }).click()
        await expect(student.page).toHaveURL(/\/my-kos/)
        await expect(student.page.getByRole('tab', { name: 'Pengajuan Sewa (1)' })).toHaveAttribute(
          'aria-selected',
          'true',
        )
        const applicationCard = student.page
          .getByTestId('application-card')
          .filter({ hasText: owner.kosName })
        await expect(applicationCard).toContainText('Menunggu Pemilik')
        await expect(applicationCard).toContainText(`Kamar ${room.roomNumber}`)

        const tenancies = await sql('SELECT id FROM "Tenancy" WHERE "roomId" = $1', [room.id])
        expect(tenancies).toHaveLength(0)
        const invoicesBeforeAccept = await sql(
          'SELECT i.id FROM "Invoice" i JOIN "Tenancy" t ON t.id = i."tenancyId" WHERE t."roomId" = $1',
          [room.id],
        )
        expect(invoicesBeforeAccept).toHaveLength(0)
      },
    )

    await test.step(
      '3. Owner reviews and accepts the application in /owner/dashboard -> 24h hold + Invoice #1 only',
      async () => {
        await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}`)
        const emptyRow = boardRow(owner.page, room.roomNumber)
        await expect(emptyRow.getByText('Kosong', { exact: true })).toBeVisible()

        await owner.page.getByRole('tab', { name: /Perlu tindakan/ }).click()
        const row = owner.page.getByTestId('owner-application').filter({ hasText: note })
        await expect(row).toContainText('Penguji E2E')
        await expect(row).toContainText(`Kamar ${room.roomNumber}`)
        await expect(row).toContainText('3 bulan')
        await expect(row).toContainText('Mahasiswa terverifikasi')
        await expect(row).toContainText('Teknik Informatika · Semester 4')

        await row.getByRole('button', { name: 'Terima' }).click()
        const dialog = owner.page.getByRole('dialog')
        await expect(dialog).toContainText('Terima pengajuan?')
        await expect(dialog).toContainText('Kamar akan ditahan 24 jam')
        await dialog.getByRole('button', { name: 'Terima Pengajuan' }).click()
        await expect(row).toHaveCount(0)

        await owner.page.getByRole('tab', { name: 'Ringkasan' }).click()
        const roomRow = boardRow(owner.page, room.roomNumber)
        await expect(roomRow.getByText('Dipesan', { exact: true })).toBeVisible()
        await expect(roomRow.getByTestId('payment-label')).toHaveCount(0)

        const [tenancy] = await sql<{
          id: string
          status: string
          agreedMonthlyRent: number
          hours: number
        }>(
          `SELECT id, status, "agreedMonthlyRent", extract(epoch FROM ("expiresAt" - now())) / 3600 AS hours
             FROM "Tenancy" WHERE "roomId" = $1`,
          [room.id],
        )
        expect(tenancy.status).toBe('PENDING')
        expect(tenancy.agreedMonthlyRent).toBe(RENT)
        expect(Number(tenancy.hours)).toBeGreaterThan(23.5)
        tenancyId = tenancy.id

        const invoices = await sql<{
          id: string
          status: string
          amount: number
          rentAmount: number
          discountAmount: number
          applicationFeeAmount: number
          ownerReceivableAmount: number
        }>(
          'SELECT id, status, amount, "rentAmount", "discountAmount", "applicationFeeAmount", "ownerReceivableAmount" FROM "Invoice" WHERE "tenancyId" = $1',
          [tenancyId],
        )
        expect(invoices).toHaveLength(1)
        expect(invoices[0]).toMatchObject({
          status: 'UNPAID',
          amount: FIRST_INVOICE,
          rentAmount: RENT,
          discountAmount: DISCOUNT,
          applicationFeeAmount: APP_FEE,
          ownerReceivableAmount: RENT - DISCOUNT,
        })
        invoiceId = invoices[0].id
        const paymentsBeforeCheckout = await sql(
          'SELECT id FROM "Payment" WHERE "invoiceId" = $1',
          [invoiceId],
        )
        expect(paymentsBeforeCheckout).toHaveLength(0)
      },
    )

    await test.step(
      '4. Owner hikes room rent mid-hold; student starts Xendit checkout -> owner sees AWAITING_ONLINE lockout',
      async () => {
        await trpcPost(owner.ctx, 'owner.room.update', {
          kosId: owner.kosId,
          roomId: room.id,
          roomNumber: room.roomNumber,
          floor: 1,
          type: 'Standar',
          size: '3 x 3 m',
          bedType: 'Single Bed',
          priceMonthly: 2_100_000,
        })

        await student.page.reload()
        await expect(
          student.page.getByRole('tab', { name: 'Kamar yang Disewa (1)' }),
        ).toHaveAttribute('aria-selected', 'true')
        const card = student.page.getByTestId('tenancy-card').filter({ hasText: owner.kosName })
        await expect(card).toHaveAttribute('data-status', 'PENDING')
        await expect(card).toContainText('Menunggu Pembayaran')
        await expect(card).toContainText('Kamar ditahan sampai')

        const firstMonthRow = invoiceRow(student.page, 1)
        await expect(firstMonthRow).toContainText('1.425.000')
        await expect(firstMonthRow).toContainText('Belum dibayar')
        await firstMonthRow.getByRole('button', { name: 'Bayar Sekarang' }).click()

        await student.page.waitForURL(CHECKOUT_HOST)
        const attempt = await latestPayment(invoiceId)
        expect(attempt).toMatchObject({
          provider: 'XENDIT',
          status: 'PENDING',
          amount: FIRST_INVOICE,
        })
        paymentId = attempt.id

        await owner.page.reload()
        const roomRow = boardRow(owner.page, room.roomNumber)
        await expect(roomRow.getByTestId('payment-label')).toHaveText(
          'Penyewa sedang membayar online',
        )
        await expect(
          owner.page.getByRole('button', { name: `Tandai Lunas Kamar ${room.roomNumber}` }),
        ).toBeDisabled()

        await student.page.getByRole('link', { name: 'Bayar (simulasi)' }).click()
        await student.page.waitForURL(/\/my-kos\?payment=.*&result=success/)
        const pendingRow = invoiceRow(student.page, 1)
        await expect(pendingRow.getByRole('status')).toHaveText('Memeriksa status secara otomatis…')
        await expect(pendingRow).toContainText('Menunggu konfirmasi')
        await expect(pendingRow).not.toContainText('Lunas')
      },
    )

    await test.step(
      '5. Signed Xendit webhook settles -> student page auto-updates via live 3s polling without reload',
      async () => {
        const payload = sessionCompleted(paymentId, FIRST_INVOICE)
        const firstDelivery = await webhook(student.page.request, payload)
        expect(firstDelivery).toEqual({ status: 200, json: { ok: true, result: 'SETTLED' } })

        const dupFingerprint = await webhook(student.page.request, payload)
        expect(dupFingerprint).toEqual({
          status: 200,
          json: { ok: true, result: 'DUPLICATE_DELIVERY' },
        })
        const newerPayload = {
          ...payload,
          data: { ...payload.data, updated: new Date(Date.now() + 60_000).toISOString() },
        }
        const dupSettle = await webhook(student.page.request, newerPayload)
        expect(dupSettle).toEqual({ status: 200, json: { ok: true, result: 'DUPLICATE' } })

        const card = student.page.getByTestId('tenancy-card').filter({ hasText: owner.kosName })
        await expect(card).toHaveAttribute('data-status', 'ACTIVE', { timeout: 15_000 })
        await expect(student.page).toHaveURL(/\/my-kos$/)
        await expect(card.getByText('Sewa Aktif', { exact: true })).toBeVisible()

        await expect(card.getByRole('row')).toHaveCount(3)
        await expect(invoiceRow(student.page, 1)).toContainText('Lunas')
        const payActions = invoiceRow(student.page, 1).getByRole('button', {
          name: /Bayar Sekarang|Lanjutkan Pembayaran|Periksa Status/,
        })
        await expect(payActions).toHaveCount(0)
        await expect(
          invoiceRow(student.page, 1).getByRole('link', { name: RECEIPT_NO }),
        ).toBeVisible()

        const secondMonthRow = invoiceRow(student.page, 2)
        await expect(secondMonthRow).toContainText('1.500.000')
        await expect(secondMonthRow).toContainText('Belum dibayar')
        const thirdMonthRow = invoiceRow(student.page, 3)
        await expect(thirdMonthRow).toContainText('1.500.000')
        await expect(thirdMonthRow).toContainText('Belum dibayar')
        await expect(card).not.toContainText('2.100.000')
      },
    )

    await test.step(
      '6. Owner board, dual-side Kuitansi, email outbox, and kos detail availability all match',
      async () => {
        await owner.page.reload()
        const roomRow = boardRow(owner.page, room.roomNumber)
        await expect(roomRow.getByText('Lunas', { exact: true })).toBeVisible()
        await expect(roomRow.getByTestId('payment-label')).toHaveText('Pembayaran terverifikasi')

        await student.page.getByRole('link', { name: 'Lihat Kuitansi Resmi' }).click()
        await expect(student.page.getByTestId('kuitansi-no')).toHaveText(RECEIPT_NO)
        const receiptNo = await student.page.getByTestId('kuitansi-no').textContent()
        if (!receiptNo) {
          throw new Error('expected the kuitansi number to have text')
        }
        await expect(student.page.getByText('LUNAS', { exact: true })).toBeVisible()
        await expect(
          student.page.getByText('Pembayaran online terverifikasi (Xendit)'),
        ).toBeVisible()
        const discountTerm = student.page
          .getByRole('term')
          .filter({ hasText: 'Diskon Kampus Mitra' })
        await expect(discountTerm).toBeVisible()
        await expect(
          student.page.getByRole('link', { name: 'Kembali ke Kos Saya' }),
        ).toHaveAttribute('href', '/my-kos')

        await roomRow.getByRole('link', { name: `Lihat kuitansi Kamar ${room.roomNumber}` }).click()
        await expect(owner.page.getByTestId('kuitansi-no')).toHaveText(receiptNo)
        await expect(owner.page.getByText('LUNAS', { exact: true })).toBeVisible()
        await expect(
          owner.page.getByText('Pembayaran online terverifikasi (Xendit)'),
        ).toBeVisible()
        await expect(
          owner.page.getByRole('link', { name: 'Kembali ke Papan Okupansi' }),
        ).toHaveAttribute('href', '/owner/dashboard')

        const countOutbox = async (recipient: string, template: string) => {
          const rows = await sql(EMAIL_OUTBOX_SQL, [recipient, template])
          return rows.length
        }
        await expect.poll(() => countOutbox(student.email, 'payment-received')).toBe(1)
        await expect.poll(() => countOutbox(owner.email, 'payment-received-owner')).toBe(1)

        await student.page.goto(`/kos/${owner.kosId}`)
        await expect(student.page.locator('.room-picker__option')).toContainText(
          '1 dari 2 kamar tersedia',
        )
      },
    )

    expectHttpErrors(problems)
  } finally {
    await closeAll(owner.ctx, student.ctx)
  }
})

test(
  'full workflow recovery: signed-out visitor -> sign-in redirect -> apply -> accept -> Xendit cancel -> instant same-page resume -> lost-webhook sweep auto-settle',
  async ({ browser, problems }) => {
  test.setTimeout(60_000)
  const owner = await newOwnerWorld(browser, { label: 'e2e-rec-own', rooms: 1, price: 1_200_000 })
  const account = await newStudent(browser, { label: 'e2e-rec-stu' })
  const visitor = await newContext(browser)
  await stubXenditCheckout(visitor.ctx)
  watch(visitor.page, problems)
  watch(owner.page, problems)

  const room = owner.rooms[0]
  const note = `Pemulihan pembayaran (${Date.now()})`
  let invoiceId = ''
  let paymentId = ''

  try {
    await test.step(
      '1. Signed-out visitor starts on kos detail, redirects through /masuk?next= back to checkout, and applies',
      async () => {
        await visitor.page.goto(`/kos/${owner.kosId}`)
        await expect(visitor.page.locator('.room-picker__option')).toContainText(
          '1 dari 1 kamar tersedia',
        )
        await visitor.page.getByRole('button', { name: 'Ajukan Sewa' }).click()
        await expect(visitor.page).toHaveURL(
          new RegExp(`/checkout/${owner.kosId}\\?room=${room.id}`),
        )

        await visitor.page.getByRole('button', { name: 'Masuk untuk Mengajukan' }).click()
        await expect(visitor.page).toHaveURL(/\/masuk\?next=/)

        const form = visitor.page.locator('main')
        await form.getByLabel('Email').fill(account.email)
        await form.getByLabel('Kata Sandi', { exact: true }).fill(PASSWORD)
        await form.getByRole('button', { name: 'Masuk ke Akun' }).click()

        await expect(visitor.page).toHaveURL(
          new RegExp(`/checkout/${owner.kosId}\\?room=${room.id}`),
        )
        await expect(visitor.page.getByText(account.email)).toBeVisible()

        await visitor.page.getByLabel('Jurusan').fill('Sistem Informasi')
        await visitor.page.getByLabel(/Catatan untuk pemilik/).fill(note)
        await visitor.page.getByRole('button', { name: 'Kirim Pengajuan' }).click()
        await expect(
          visitor.page.getByRole('heading', { name: 'Pengajuan Terkirim' }),
        ).toBeVisible()
      },
    )

    await test.step('2. Owner accepts via dashboard UI', async () => {
      await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
      const row = owner.page.getByTestId('owner-application').filter({ hasText: note })
      await row.getByRole('button', { name: 'Terima' }).click()
      await owner.page.getByRole('dialog').getByRole('button', { name: 'Terima Pengajuan' }).click()
      await expect(row).toHaveCount(0)

      const [{ id }] = await sql<{ id: string }>(
        'SELECT i.id FROM "Invoice" i JOIN "Tenancy" t ON t.id = i."tenancyId" WHERE t."roomId" = $1',
        [room.id],
      )
      invoiceId = id
    })

    await test.step(
      '3. Student cancels Xendit checkout -> instant same-page Lanjutkan Pembayaran reuses the exact same session',
      async () => {
        await visitor.page.goto('/my-kos')
        const payRow = invoiceRow(visitor.page, 1)
        await payRow.getByRole('button', { name: 'Bayar Sekarang' }).click()
        await visitor.page.waitForURL(CHECKOUT_HOST)
        const firstCheckoutUrl = visitor.page.url()
        const attempt = await latestPayment(invoiceId)
        paymentId = attempt.id

        await visitor.page.getByRole('link', { name: 'Batalkan' }).click()
        await expect(visitor.page).toHaveURL(/\/my-kos$/)
        await expect(visitor.page.getByText(/Pembayaran dibatalkan/)).toBeVisible()
        const resumeButton = payRow.getByRole('button', { name: 'Lanjutkan Pembayaran' })
        await expect(resumeButton).toBeVisible()
        await expect(payRow.getByText('Menunggu konfirmasi pembayaran…')).toHaveCount(0)

        await resumeButton.click()
        await visitor.page.waitForURL(CHECKOUT_HOST)
        expect(visitor.page.url()).toBe(firstCheckoutUrl)
        const payments = await sql('SELECT id FROM "Payment" WHERE "invoiceId" = $1', [invoiceId])
        expect(payments).toHaveLength(1)
      },
    )

    await test.step(
      '4. Webhook is lost -> background sweep recovers from provider and live polling settles the UI',
      async () => {
        await visitor.page.getByRole('link', { name: 'Bayar (simulasi)' }).click()
        await visitor.page.waitForURL(/\/my-kos\?payment=.*&result=success/)
        const waitingRow = invoiceRow(visitor.page, 1)
        await expect(waitingRow.getByRole('status')).toHaveText('Memeriksa status secara otomatis…')
        await expect(waitingRow).toContainText('Menunggu konfirmasi')
        await expect(waitingRow).not.toContainText('Belum dibayar')

        await xendit.session(visitor.page, paymentId, 'COMPLETED')
        await ageAttempt(paymentId, 11)
        await tick(visitor.page, 'sweep')

        const card = visitor.page.getByTestId('tenancy-card').filter({ hasText: owner.kosName })
        await expect(card).toHaveAttribute('data-status', 'ACTIVE', { timeout: 15_000 })
        await expect(invoiceRow(visitor.page, 1)).toContainText('Lunas')
        await expect(visitor.page).toHaveURL(/\/my-kos$/)

        await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}`)
        const roomRow = boardRow(owner.page, room.roomNumber)
        await expect(roomRow.getByText('Lunas', { exact: true })).toBeVisible()
        await expect(roomRow.getByTestId('payment-label')).toHaveText('Pembayaran terverifikasi')

        await visitor.page.goto(`/kos/${owner.kosId}`)
        await expect(visitor.page.locator('.room-picker__option')).toContainText(
          '0 dari 1 kamar tersedia',
        )
        await expect(visitor.page.getByTestId('waitlist-join')).toContainText(
          'Anda sudah menyewa kamar di kos ini',
        )
      },
    )

    expectHttpErrors(problems)
  } finally {
    await closeAll(owner.ctx, account.ctx, visitor.ctx)
  }
})
