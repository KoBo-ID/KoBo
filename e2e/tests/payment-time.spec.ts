import type { BrowserContext, Page } from '@playwright/test'

import { expect, test } from './fixtures'
import {
  expectHttpErrors,
  expireHold,
  heldRoom,
  latestPayment,
  newStudent,
  refundEvent,
  refundOf,
  sessionCompleted,
  shiftDueDates,
  sql,
  stubXenditCheckout,
  tick,
  trpcPost,
  trpcRaw,
  watch,
  webhook,
  xendit,
  type HeldRoom,
} from './seams'

test.skip(
  !!process.env.BASE_URL,
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const getMonthRow = (page: Page, monthNumber: number) =>
  page.getByRole('row').filter({ hasText: `Bulan ${monthNumber} ·` })

const getBoardRow = (page: Page, roomNumber: string) =>
  page.getByRole('row').filter({ hasText: `Kamar ${roomNumber}` })

const openOwnerBoard = (page: Page, kosId: string) => page.goto(`/owner/dashboard?kos=${kosId}`)

const closeContexts = (...contexts: BrowserContext[]) =>
  Promise.all(contexts.map((context) => context.close()))

async function countOutboxEmails(to: string, template: string) {
  const rows = await sql('SELECT id FROM "EmailOutbox" WHERE "to" = $1 AND template = $2', [
    to,
    template,
  ])
  return rows.length
}

async function fetchTenancyStatus(tenancyId: string) {
  const [row] = await sql<{ status: string }>('SELECT status FROM "Tenancy" WHERE id = $1', [
    tenancyId,
  ])
  return row.status
}

async function payFirstInvoice(held: HeldRoom) {
  const start = await trpcPost<{ paymentId: string }>(held.student.ctx, 'payment.start', {
    invoiceId: held.invoiceId,
  })
  await trpcPost(held.student.ctx, 'payment.simulate', { paymentId: start.paymentId })
}

test(
  'an unpaid hold lapses, the room is free on the board and a queued student is offered it',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'time-hold' })
    const { owner, student } = held
    const room = owner.rooms[0]
    const waiter = await newStudent(browser, { label: 'time-wait' })
    watch(student.page, problems)
    watch(waiter.page, problems)
    watch(owner.page, problems)

    try {
      const entry = await trpcPost<{ id: string; position: number }>(waiter.ctx, 'waitlist.join', {
        kosId: owner.kosId,
        roomType: null,
      })
      expect(entry.position).toBe(1)

      await test.step(
        'while the hold is live the room is Dipesan and the waiter keeps waiting',
        async () => {
          await openOwnerBoard(owner.page, owner.kosId)
          await expect(
            getBoardRow(owner.page, room.roomNumber).getByText('Dipesan', { exact: true }),
          ).toBeVisible()
          await tick(owner.page, 'waitlist')

          const [{ status }] = await sql<{ status: string }>(
            'SELECT status FROM "WaitlistEntry" WHERE id = $1',
            [entry.id],
          )
          expect(status).toBe('WAITING')
        },
      )

      await test.step(
        '24 hours pass without payment: the owner board shows the room as Kosong',
        async () => {
          await expireHold(held.tenancyId)
          await owner.page.reload()
          await expect(
            getBoardRow(owner.page, room.roomNumber).getByText('Kosong', { exact: true }),
          ).toBeVisible()
        },
      )

      await test.step(
        'the waitlist pass offers the room to the waiter and queues the offer email',
        async () => {
          await expect
            .poll(async () => {
              await tick(owner.page, 'waitlist')
              const [entryRow] = await sql<{ status: string; offeredRoomId: string | null }>(
                'SELECT status, "offeredRoomId" FROM "WaitlistEntry" WHERE id = $1',
                [entry.id],
              )
              return entryRow
            })
            .toEqual({ status: 'OFFERED', offeredRoomId: room.id })

          await expect.poll(() => countOutboxEmails(waiter.email, 'waitlist-offer')).toBe(1)
          await waiter.page.goto('/my-kos')
          await expect(waiter.page.getByTestId('waitlist-offer')).toContainText(
            `Kamar ${room.roomNumber} ditawarkan untuk Anda`,
          )
          await expect(waiter.page.getByRole('button', { name: 'Ajukan Sewa' })).toBeVisible()
        },
      )

      await test.step(
        'the student whose hold lapsed has no rental card; the application says the room was released',
        async () => {
          await student.page.goto('/my-kos')
          await expect(student.page.getByTestId('tenancy-card')).toHaveCount(0)

          const card = student.page.getByTestId('application-card')
          await expect(card).toContainText(
            'Pengajuan diterima, tetapi tagihan pertama tidak dibayar dalam 24 jam, jadi kamar dilepas. Ajukan lagi bila kamar masih tersedia.',
          )
        },
      )

      await test.step('paying a lapsed invoice is refused in words', async () => {
        const startResponse = await trpcRaw(student.ctx, 'payment.start', {
          invoiceId: held.invoiceId,
        })
        expect([startResponse.status, startResponse.message]).toEqual([
          409,
          'Masa tahan kamar sudah berakhir. Ajukan sewa kembali.',
        ])
        expect(
          await sql('SELECT id FROM "Payment" WHERE "invoiceId" = $1', [held.invoiceId]),
        ).toHaveLength(0)
      })

      expectHttpErrors(problems, 409)
    } finally {
      await closeContexts(owner.ctx, student.ctx, waiter.ctx)
    }
  },
)

async function triggerLateCompletedPayment(held: HeldRoom) {
  const { page, ctx } = held.student
  await stubXenditCheckout(ctx)
  await page.goto('/my-kos')
  await page
    .getByRole('row')
    .filter({ hasText: 'Bulan 1' })
    .getByRole('button', { name: 'Bayar Sekarang' })
    .click()
  await page.waitForURL(/^https:\/\/checkout-staging\.xendit\.co\//)

  const attempt = await latestPayment(held.invoiceId)
  await xendit.refundMode(page, attempt.id, 'PENDING')
  await expireHold(held.tenancyId)
  const response = await webhook(page.request, sessionCompleted(attempt.id, attempt.amount))

  return { attempt, response }
}

test(
  'money that arrives after the hold lapsed is refunded, never turned into a rental',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'time-late' })
    const { owner, student } = held
    const room = owner.rooms[0]
    watch(student.page, problems)
    watch(owner.page, problems)

    try {
      const { attempt, response } = await triggerLateCompletedPayment(held)

      await test.step('the late completed event queues a refund and settles nothing', async () => {
        expect(response.status).toBe(200)
        await expect.poll(async () => (await refundOf(attempt.id))?.status).toBe('PENDING')
        expect((await latestPayment(held.invoiceId)).status).toBe('REFUND_PENDING')

        const [invoice] = await sql<{ status: string }>(
          'SELECT status FROM "Invoice" WHERE id = $1',
          [held.invoiceId],
        )
        expect(invoice.status).toBe('UNPAID')
        expect(await fetchTenancyStatus(held.tenancyId)).not.toBe('ACTIVE')
        expect(
          await sql('SELECT id FROM "Payment" WHERE "invoiceId" = $1 AND status = $2', [
            held.invoiceId,
            'PAID',
          ]),
        ).toHaveLength(0)
        expect(await countOutboxEmails(student.email, 'payment-received')).toBe(0)
        expect(await countOutboxEmails(owner.email, 'payment-received-owner')).toBe(0)
      })

      await test.step('the student is told the money is on its way back', async () => {
        await student.page.goto('/my-kos')
        const card = student.page.getByTestId('tenancy-card')
        await expect(
          card.getByText(
            'Pembayaran diterima setelah masa tahan berakhir. Dana sedang dikembalikan.',
          ),
        ).toBeVisible()
        await expect(
          card.getByRole('button', { name: /Bayar Sekarang|Lanjutkan Pembayaran/ }),
        ).toHaveCount(0)
        await expect(card.getByText('Sewa Aktif')).toHaveCount(0)
        await expect(card.getByText('Masa Tahan Berakhir', { exact: true })).toBeVisible()
        await expect(card.getByText('Selesai', { exact: true })).toHaveCount(0)
        await expect(card.getByText('Tidak ditagih, masa tahan berakhir')).toBeVisible()
      })

      await test.step(
        'the owner board shows an empty room with the pending refund and no failure banner',
        async () => {
          await openOwnerBoard(owner.page, owner.kosId)
          const row = getBoardRow(owner.page, room.roomNumber)
          await expect(row.getByText('Kosong', { exact: true })).toBeVisible()
          await expect(row.getByTestId('payment-label')).toHaveCount(1)
          await expect(owner.page.getByText('Pengembalian dana gagal, perlu ditinjau')).toHaveCount(
            0,
          )
        },
      )

      await test.step('the refund worker submits it (provider still pending)', async () => {
        await expect
          .poll(async () => {
            await tick(student.page, 'refunds')
            return (await refundOf(attempt.id))?.status
          })
          .toBe('SUBMITTED')
        await student.page.reload()
        await expect(
          student.page.getByText(
            'Pembayaran diterima setelah masa tahan berakhir. Dana sedang dikembalikan.',
          ),
        ).toBeVisible()
      })

      await test.step(
        'refund.succeeded: the money is back and the card stays, saying so',
        async () => {
          const refund = await refundOf(attempt.id)
          if (!refund) {
            throw new Error(`Expected refund record for payment ${attempt.id}`)
          }

          const doneResponse = await webhook(student.page.request, refundEvent('succeeded', refund))
          expect(doneResponse.status).toBe(200)
          await expect.poll(async () => (await refundOf(attempt.id))?.status).toBe('SUCCEEDED')
          expect((await latestPayment(held.invoiceId)).status).toBe('REFUNDED')

          await student.page.reload()
          await expect(student.page.getByTestId('tenancy-card')).toHaveCount(1)
          await expect(
            student.page.getByText(
              'Pembayaran diterima setelah masa tahan berakhir. Dana telah dikembalikan.',
            ),
          ).toBeVisible()
          await student.page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
          await expect(student.page.getByTestId('application-card')).toContainText('kamar dilepas')
          expect(await fetchTenancyStatus(held.tenancyId)).not.toBe('ACTIVE')
        },
      )

      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test(
  'a refund the provider rejects leaves "Pengembalian dana gagal diproses. Hubungi KoBo."',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'time-refundfail' })
    const { owner, student } = held
    watch(student.page, problems)
    watch(owner.page, problems)

    try {
      const { attempt } = await triggerLateCompletedPayment(held)
      await expect
        .poll(async () => {
          await tick(student.page, 'refunds')
          return (await refundOf(attempt.id))?.status
        })
        .toBe('SUBMITTED')

      const refund = await refundOf(attempt.id)
      if (!refund) {
        throw new Error(`Expected refund record for payment ${attempt.id}`)
      }

      const failedWebhookResponse = await webhook(
        student.page.request,
        refundEvent('failed', refund),
      )
      expect(failedWebhookResponse.status).toBe(200)
      await expect.poll(async () => (await refundOf(attempt.id))?.status).toBe('FAILED')
      expect((await latestPayment(held.invoiceId)).status).toBe('REFUND_FAILED')

      await student.page.goto('/my-kos')
      const refundRow = student.page
        .getByTestId('tenancy-card')
        .getByText('Pengembalian dana gagal diproses.')
      await expect(refundRow).toBeVisible()
      await expect(
        student.page.getByTestId('tenancy-card').getByRole('link', { name: 'Hubungi KoBo' }),
      ).toHaveAttribute('href', /^mailto:support@kobo\.rent\?subject=Pengembalian%20dana/)
      expect(await fetchTenancyStatus(held.tenancyId)).not.toBe('ACTIVE')

      const roomNumber = owner.rooms[0].roomNumber
      await openOwnerBoard(owner.page, owner.kosId)
      const row = getBoardRow(owner.page, roomNumber)
      await expect(row.getByText('Kosong', { exact: true })).toBeVisible()
      await expect(row.getByTestId('payment-label')).toHaveText(
        'Pengembalian dana gagal, perlu ditinjau',
      )
      await owner.page.getByRole('tab', { name: /Perlu tindakan/ }).click()
      await expect(
        owner.page.getByText(`Pengembalian dana gagal untuk Kamar ${roomNumber}`),
      ).toBeVisible()
      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test(
  'after month 1 the months are in order, fall due, turn overdue, and month 2 can be paid',
  async ({ browser, problems }) => {
    test.setTimeout(60_000)
    const held = await heldRoom(browser, { label: 'time-months', demo: true })
    const { owner, student } = held
    const room = owner.rooms[0]
    watch(student.page, problems)
    watch(owner.page, problems)

    try {
      await payFirstInvoice(held)
      await student.page.goto('/my-kos')
      const card = student.page.getByTestId('tenancy-card')

      await test.step(
        'three invoices in order: month 1 Lunas, months 2 and 3 not yet paid',
        async () => {
          const rows = card.getByRole('row')
          await expect(rows).toHaveCount(3)
          await expect(rows.nth(0)).toContainText('Bulan 1 ·')
          await expect(rows.nth(0)).toContainText('Lunas')
          await expect(rows.nth(1)).toContainText('Bulan 2 ·')
          await expect(rows.nth(1)).toContainText('Rp 1.500.000')
          await expect(rows.nth(1)).toContainText('Belum dibayar')
          await expect(rows.nth(2)).toContainText('Bulan 3 ·')
          await expect(card.getByText('Sewa Aktif', { exact: true })).toBeVisible()
        },
      )

      await test.step(
        'three days before month 2 is due: Segera Jatuh Tempo / Jatuh tempo',
        async () => {
          await sql(
            'UPDATE "Invoice" SET "dueDate" = "dueDate" - 60, "periodStart" = "periodStart" - 60 WHERE "tenancyId" = $1 AND status = $2',
            [held.tenancyId, 'PAID'],
          )
          const [{ days }] = await sql<{ days: number }>(
            `SELECT ("dueDate"::date - (now() AT TIME ZONE 'Asia/Jakarta')::date) AS days FROM "Invoice" WHERE "tenancyId" = $1 AND status = 'UNPAID' ORDER BY "dueDate" LIMIT 1`,
            [held.tenancyId],
          )
          await shiftDueDates(held.tenancyId, days - 2)
          await student.page.reload()
          await expect(card.getByText('Sewa Aktif · Segera Jatuh Tempo')).toBeVisible()
          await openOwnerBoard(owner.page, owner.kosId)
          await expect(
            getBoardRow(owner.page, room.roomNumber).getByText('Jatuh tempo', { exact: true }),
          ).toBeVisible()
        },
      )

      await test.step('five days later: Menunggak and Terlambat 3 hari', async () => {
        await shiftDueDates(held.tenancyId, 5)
        await student.page.reload()
        await expect(card.getByText('Menunggak', { exact: true })).toBeVisible()
        await owner.page.reload()

        const row = getBoardRow(owner.page, room.roomNumber)
        await expect(row.getByText('Menunggak', { exact: true })).toBeVisible()
        await expect(row.getByText('Terlambat 3 hari')).toBeVisible()
      })

      await test.step(
        'the student pays month 2 with the simulator; month 3 stays open',
        async () => {
          const secondMonthRow = getMonthRow(student.page, 2)
          await secondMonthRow.getByRole('button', { name: 'Bayar Sekarang' }).click()
          await secondMonthRow.getByRole('button', { name: 'Selesaikan Pembayaran' }).click()
          await expect(secondMonthRow).toContainText('Lunas')
          await expect(
            secondMonthRow.getByRole('link', { name: /^KB\/\d{4}\/\d{2}\/\d{4}$/ }),
          ).toBeVisible()
          await expect(getMonthRow(student.page, 3)).toContainText('Belum dibayar')
          await expect(card.getByText('Menunggak', { exact: true })).toHaveCount(0)

          const invoices = await sql<{ status: string }>(
            'SELECT status FROM "Invoice" WHERE "tenancyId" = $1 ORDER BY "periodStart"',
            [held.tenancyId],
          )
          expect(invoices.map((invoice) => invoice.status)).toEqual(['PAID', 'PAID', 'UNPAID'])
        },
      )

      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx)
    }
  },
)

test(
  'the owner ends an active lease: ENDED, unpaid months are not billed, the room frees and the waitlist advances',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'time-end', demo: true })
    const { owner, student } = held
    const room = owner.rooms[0]
    const waiter = await newStudent(browser, { label: 'time-endwait' })
    watch(student.page, problems)
    watch(owner.page, problems)

    try {
      await payFirstInvoice(held)
      const entry = await trpcPost<{ id: string }>(waiter.ctx, 'waitlist.join', {
        kosId: owner.kosId,
        roomType: null,
      })

      await test.step('the owner asks to end the lease and has to confirm', async () => {
        await openOwnerBoard(owner.page, owner.kosId)
        const row = getBoardRow(owner.page, room.roomNumber)
        await expect(row.getByText('Lunas', { exact: true })).toBeVisible()
        await row.getByRole('button', { name: `Aksi lainnya Kamar ${room.roomNumber}` }).click()
        await owner.page.getByRole('menuitem', { name: 'Akhiri Sewa' }).click()

        const confirmDialog = owner.page.getByRole('alertdialog', {
          name: `Akhiri sewa Kamar ${room.roomNumber}`,
        })
        await expect(confirmDialog).toContainText(`Akhiri sewa Kamar ${room.roomNumber}`)
        expect(await fetchTenancyStatus(held.tenancyId)).toBe('ACTIVE')

        await confirmDialog.getByRole('button', { name: 'Batal' }).click()
        await expect(confirmDialog).toHaveCount(0)
        expect(await fetchTenancyStatus(held.tenancyId)).toBe('ACTIVE')

        await row.getByRole('button', { name: `Aksi lainnya Kamar ${room.roomNumber}` }).click()
        await owner.page.getByRole('menuitem', { name: 'Akhiri Sewa' }).click()
        await owner.page
          .getByRole('alertdialog')
          .getByRole('button', { name: 'Akhiri sewa' })
          .click()
        await expect(
          getBoardRow(owner.page, room.roomNumber).getByText('Kosong', { exact: true }),
        ).toBeVisible()
      })

      await test.step('the tenancy is ENDED and the room VACANT', async () => {
        expect(await fetchTenancyStatus(held.tenancyId)).toBe('ENDED')
        const [roomRow] = await sql<{ occupancy: string }>(
          'SELECT occupancy FROM "Room" WHERE id = $1',
          [room.id],
        )
        expect(roomRow.occupancy).toBe('VACANT')
      })

      await test.step(
        'the student sees an ended rental: unpaid months are not billed, and a review can be written',
        async () => {
          await student.page.goto('/my-kos')
          const card = student.page.getByTestId('tenancy-card')
          await expect(card).toHaveAttribute('data-status', 'ENDED')
          await expect(card.getByText(/^Sewa berakhir pada /)).toBeVisible()
          await expect(getMonthRow(student.page, 1)).toContainText('Lunas')
          await expect(getMonthRow(student.page, 2)).toContainText('Tidak ditagih, sewa berakhir')
          await expect(getMonthRow(student.page, 3)).toContainText('Tidak ditagih, sewa berakhir')
          await expect(card.getByRole('button', { name: 'Bayar Sekarang' })).toHaveCount(0)
          await expect(card.getByRole('link', { name: 'Lihat Kuitansi Resmi' })).toBeVisible()

          await card.getByRole('button', { name: 'Tulis Ulasan' }).click()
          await student.page.getByRole('button', { name: 'Rating keseluruhan: 4 bintang' }).click()
          await student.page
            .getByLabel('Ceritakan pengalaman tinggal Anda')
            .fill(`Sewa selesai dengan baik ${Date.now()}`)
          await student.page.getByRole('button', { name: 'Kirim Ulasan' }).click()
          await expect(card.getByRole('button', { name: 'Ubah Ulasan' })).toBeVisible()
        },
      )

      await test.step(
        'the waiter was offered the freed room right away (the end itself advances the queue)',
        async () => {
          await expect
            .poll(async () => {
              await tick(owner.page, 'waitlist')
              const [entryRow] = await sql<{ status: string; offeredRoomId: string | null }>(
                'SELECT status, "offeredRoomId" FROM "WaitlistEntry" WHERE id = $1',
                [entry.id],
              )
              return entryRow
            })
            .toEqual({ status: 'OFFERED', offeredRoomId: room.id })
          await expect.poll(() => countOutboxEmails(waiter.email, 'waitlist-offer')).toBe(1)
        },
      )

      expectHttpErrors(problems)
    } finally {
      await closeContexts(owner.ctx, student.ctx, waiter.ctx)
    }
  },
)
