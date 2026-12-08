import type { BrowserContext, Page } from '@playwright/test'

import { expect, test } from './fixtures'
import {
  apply,
  approve,
  expectHttpErrors,
  hold,
  newContext,
  newOwnerWorld,
  newStudent,
  sql,
  trpcPost,
  trpcRaw,
  watch,
  wibDate,
  type OwnerWorld,
} from './seams'

test.skip(
  Boolean(process.env.BASE_URL),
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const PASSWORD = 'Sandi-rahasia-123'
const parseDigits = (text: string | null) => Number((text ?? '').replace(/\D/g, ''))

async function closeAll(...contexts: (BrowserContext | undefined)[]) {
  await Promise.all(contexts.map((context) => context?.close()))
}

const openOwnerBoard = (owner: OwnerWorld) =>
  owner.page.goto(`/owner/dashboard?kos=${owner.kosId}`)

const openOwnerInbox = (owner: OwnerWorld) =>
  owner.page.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)

const getOwnerApplicationRow = (page: Page, text: string) =>
  page.getByTestId('owner-application').filter({ hasText: text })

const getBoardRoomRow = (page: Page, roomNumber: string) =>
  page.getByRole('row').filter({ hasText: `Kamar ${roomNumber}` })

const getCheckoutTotal = (page: Page) =>
  page.getByText('Total perkiraan', { exact: true }).locator('xpath=../..')

async function fillApplication(page: Page, program: string, note?: string) {
  await page.getByLabel('Jurusan').fill(program)
  if (note) {
    await page.getByLabel(/Catatan untuk pemilik/).fill(note)
  }
}

test(
  'the room picker shows vacant, held, full, reserved-for-queue and offered-to-me rooms',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'avail', rooms: 2 })
    const viewer = await newStudent(browser, { label: 'avail-view', campus: true })
    const holderA = await newStudent(browser, { label: 'avail-a' })
    const holderB = await newStudent(browser, { label: 'avail-b' })
    const waiter = await newStudent(browser, { label: 'avail-wait' })
    watch(viewer.page, problems)
    watch(waiter.page, problems)
    const [firstRoom, secondRoom] = owner.rooms
    const tile = viewer.page.locator('.room-picker__option')

    try {
      await test.step(
        'both rooms vacant: the tile counts them and Ajukan Sewa is open',
        async () => {
          await viewer.page.goto(`/kos/${owner.kosId}`)
          await expect(tile).toHaveCount(1)
          await expect(tile).toContainText('2 dari 2 kamar tersedia')
          await expect(viewer.page.getByRole('button', { name: 'Ajukan Sewa' })).toBeEnabled()
        },
      )

      await test.step(
        'one room approved: the owner board says Dipesan and the tile counts one vacant',
        async () => {
          const held = await hold(owner, holderA, firstRoom.id)
          await viewer.page.reload()
          await expect(tile).toContainText('1 dari 2 kamar tersedia')
          await openOwnerBoard(owner)
          await expect(
            getBoardRoomRow(owner.page, firstRoom.roomNumber).getByText('Dipesan', { exact: true }),
          ).toBeVisible()
          await expect(
            getBoardRoomRow(owner.page, secondRoom.roomNumber).getByText('Kosong', { exact: true }),
          ).toBeVisible()
          expect(held.tenancyId).toBeTruthy()
        },
      )

      let firstTenancyId = ''
      await test.step(
        'both rooms held: tile is full and the sidebar offers the waiting list',
        async () => {
          await hold(owner, holderB, secondRoom.id)
          const [tenancyRow] = await sql<{ id: string }>(
            'SELECT id FROM "Tenancy" WHERE "roomId" = $1',
            [firstRoom.id],
          )
          firstTenancyId = tenancyRow.id
          await viewer.page.reload()
          await expect(tile).toContainText('0 dari 2 kamar tersedia')
          await expect(tile).toContainText('Ikut daftar tunggu')
          await expect(viewer.page.getByTestId('waitlist-join')).toContainText('Kamar Penuh')
        },
      )

      await test.step(
        'a freed room goes to the queue: the waiting student sees the offer, everyone else sees it reserved',
        async () => {
          await trpcPost(waiter.ctx, 'waitlist.join', { kosId: owner.kosId, roomType: null })
          await trpcPost(owner.ctx, 'owner.tenancy.end', {
            kosId: owner.kosId,
            tenancyId: firstTenancyId,
          })

          await waiter.page.goto(`/kos/${owner.kosId}`)
          await expect(waiter.page.getByTestId('waitlist-offer')).toContainText(
            `Kamar ${firstRoom.roomNumber} ditawarkan untuk Anda`,
          )
          await expect(
            waiter.page.getByTestId('waitlist-offer').getByRole('button', { name: 'Ajukan Sewa' }),
          ).toBeVisible()

          await viewer.page.reload()
          await expect(tile).toContainText('Dipesan antrean')
          await expect(tile).toContainText('0 dari 2 kamar tersedia')
          await expect(viewer.page.getByTestId('waitlist-offer')).toHaveCount(0)
        },
      )

      expectHttpErrors(problems)
    } finally {
      await closeAll(owner.ctx, viewer.ctx, holderA.ctx, holderB.ctx, waiter.ctx)
    }
  },
)

test(
  'checkout total equals the first invoice, with and without a verified campus email',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, {
      label: 'price',
      rooms: 2,
      price: 1_500_000,
      discount: 100_000,
    })
    const plain = await newStudent(browser, { label: 'price-plain' })
    const campus = await newStudent(browser, { label: 'price-campus', campus: true })
    watch(plain.page, problems)
    watch(campus.page, problems)

    try {
      const cases = [
        { student: plain, room: owner.rooms[0], total: 1_525_000, hasDiscount: false },
        { student: campus, room: owner.rooms[1], total: 1_425_000, hasDiscount: true },
      ]

      for (const testCase of cases) {
        const stepLabel = testCase.hasDiscount ? 'verified campus email' : 'no campus email'
        await test.step(`${stepLabel}: total ${testCase.total}`, async () => {
          await testCase.student.page.goto(`/checkout/${owner.kosId}?room=${testCase.room.id}`)
          const total = getCheckoutTotal(testCase.student.page)
          await expect(total).toBeVisible()
          await expect.poll(async () => parseDigits(await total.textContent())).toBe(testCase.total)
          const discountLabel = testCase.student.page
            .locator('aside')
            .getByText('Diskon Kampus Mitra', { exact: true })
          if (testCase.hasDiscount) {
            await expect(discountLabel).toBeVisible()
          } else {
            await expect(discountLabel).toHaveCount(0)
          }

          const applicationId = await apply(testCase.student, testCase.room.id)
          await approve(owner, owner.kosId, applicationId)
          const invoice = await sql<{ amount: number }>(
            'SELECT i.amount FROM "Invoice" i JOIN "RentalApplication" a ON a."tenancyId" = i."tenancyId" WHERE a.id = $1',
            [applicationId],
          )
          expect(invoice).toHaveLength(1)
          expect(invoice[0].amount).toBe(testCase.total)
        })
      }

      expectHttpErrors(problems)
    } finally {
      await closeAll(owner.ctx, plain.ctx, campus.ctx)
    }
  },
)

test(
  'a signed-out visitor signs in from the checkout and can apply for the same room',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'login', rooms: 2 })
    const account = await newStudent(browser, { label: 'login-user' })
    const visitor = await newContext(browser)
    watch(visitor.page, problems)
    const { page } = visitor
    const room = owner.rooms[1]

    try {
      await page.goto(`/checkout/${owner.kosId}?room=${room.id}`)
      await expect(page.getByText(`Kamar ${room.roomNumber}`).first()).toBeVisible()
      await fillApplication(page, 'Mahasiswa BINUS')
      await page.getByRole('button', { name: 'Masuk untuk Mengajukan' }).click()
      await expect(page).toHaveURL(/[/]masuk[?]next=/)

      const form = page.locator('main')
      await form.getByLabel('Email').fill(account.email)
      await form.getByLabel('Kata Sandi', { exact: true }).fill(PASSWORD)
      await form.getByRole('button', { name: 'Masuk ke Akun' }).click()

      await test.step('password sign-in does not land on the verification page', async () => {
        await expect(page.getByRole('heading', { name: 'Masuk ke Akun KoBo' })).toHaveCount(0)
        await expect(page).not.toHaveURL(/verifikasi-email/)
      })

      await test.step(
        'opening the same checkout address again keeps the room and lets the signed-in student submit',
        async () => {
          await page.goto(`/checkout/${owner.kosId}?room=${room.id}`)
          await expect(page.getByText(`Kamar ${room.roomNumber}`).first()).toBeVisible()
          await expect(page.getByText(account.email)).toBeVisible()
          await fillApplication(page, 'Mahasiswa BINUS')
          await page.getByRole('button', { name: 'Kirim Pengajuan' }).click()
          await expect(page.getByRole('heading', { name: 'Pengajuan Terkirim' })).toBeVisible()
        },
      )

      const rows = await sql<{ roomId: string; status: string; userId: string }>(
        'SELECT "roomId", status, "userId" FROM "RentalApplication" WHERE "userId" = $1',
        [account.userId],
      )
      expect(rows).toEqual([{ roomId: room.id, status: 'PENDING', userId: account.userId }])
      expectHttpErrors(problems)
    } finally {
      await closeAll(owner.ctx, account.ctx, visitor.ctx)
    }
  },
)

test(
  'form limits stop bad input in the browser and the server refuses what slips through',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'valid', rooms: 1 })
    const student = await newStudent(browser, { label: 'valid-stu' })
    const { page } = student
    watch(page, problems)
    const room = owner.rooms[0]
    const createdUrls: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('application.create')) {
        createdUrls.push(request.url())
      }
    })

    try {
      await page.goto(`/checkout/${owner.kosId}?room=${room.id}`)
      const submit = page.getByRole('button', { name: 'Kirim Pengajuan' })
      const dateInput = page.getByLabel('Tanggal Mulai Sewa')

      await test.step(
        'semester outside 1 to 14 is blocked by the number field: no request is sent',
        async () => {
          await page.getByLabel('Semester').fill('15')
          await submit.click()
          const isOverflow = await page
            .getByLabel('Semester')
            .evaluate((element) => (element as HTMLInputElement).validity.rangeOverflow)
          expect(isOverflow).toBe(true)
          expect(createdUrls).toHaveLength(0)
          await page.getByLabel('Semester').fill('')
        },
      )

      await test.step('a past start date is blocked by the date field', async () => {
        await fillApplication(page, 'Mahasiswa')
        await dateInput.fill(wibDate(-2))
        await submit.click()
        const isUnderflow = await dateInput.evaluate(
          (element) => (element as HTMLInputElement).validity.rangeUnderflow,
        )
        expect(isUnderflow).toBe(true)
        expect(createdUrls).toHaveLength(0)
      })

      await test.step('a start date beyond 120 days is blocked by the date field', async () => {
        await dateInput.fill(wibDate(130))
        await submit.click()
        const isOverflow = await dateInput.evaluate(
          (element) => (element as HTMLInputElement).validity.rangeOverflow,
        )
        expect(isOverflow).toBe(true)
        expect(createdUrls).toHaveLength(0)
        await dateInput.fill(wibDate(3))
      })

      await test.step(
        'duration offers 1 to 12 months and the note stops at 500 characters',
        async () => {
          await expect(page.getByLabel('Durasi Sewa').locator('option')).toHaveCount(12)
          await page.getByLabel(/Catatan untuk pemilik/).fill('x'.repeat(600))
          expect((await page.getByLabel(/Catatan untuk pemilik/).inputValue()).length).toBe(500)
          await page.getByLabel(/Catatan untuk pemilik/).fill('')
        },
      )

      await test.step(
        'the server itself refuses past, far, long and out-of-range input',
        async () => {
          const base = {
            roomId: room.id,
            startDate: wibDate(3),
            durationMonths: 3,
            program: 'Mahasiswa',
          }
          const past = await trpcRaw(student.ctx, 'application.create', {
            ...base,
            startDate: wibDate(-2),
          })
          expect([past.status, past.message]).toEqual([
            400,
            'Tanggal mulai tidak boleh di masa lalu.',
          ])
          const far = await trpcRaw(student.ctx, 'application.create', {
            ...base,
            startDate: wibDate(400),
          })
          expect([far.status, far.message]).toEqual([
            400,
            'Tanggal mulai terlalu jauh dari hari ini.',
          ])
          const tooLongDuration = await trpcRaw(student.ctx, 'application.create', {
            ...base,
            durationMonths: 13,
          })
          expect(tooLongDuration.status).toBe(400)
          const zeroDuration = await trpcRaw(student.ctx, 'application.create', {
            ...base,
            durationMonths: 0,
          })
          expect(zeroDuration.status).toBe(400)
          const tooLongNote = await trpcRaw(student.ctx, 'application.create', {
            ...base,
            note: 'x'.repeat(501),
          })
          expect(tooLongNote.status).toBe(400)
          const invalidSemester = await trpcRaw(student.ctx, 'application.create', {
            ...base,
            semester: 15,
          })
          expect(invalidSemester.status).toBe(400)
          const missingRoom = await trpcRaw(student.ctx, 'application.create', {
            ...base,
            roomId: 'tidak-ada',
          })
          expect(missingRoom.message).toBe('Kamar tidak ditemukan.')
          const existing = await sql(
            'SELECT id FROM "RentalApplication" WHERE "userId" = $1',
            [student.userId],
          )
          expect(existing).toHaveLength(0)
        },
      )

      expectHttpErrors(problems)
    } finally {
      await closeAll(owner.ctx, student.ctx)
    }
  },
)

test(
  'a room approved for someone else meanwhile is refused with a clear message',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'race', rooms: 1 })
    const first = await newStudent(browser, { label: 'race-first' })
    const late = await newStudent(browser, { label: 'race-late' })
    watch(late.page, problems)
    const room = owner.rooms[0]

    try {
      await late.page.goto(`/checkout/${owner.kosId}?room=${room.id}`)
      await fillApplication(late.page, 'Mahasiswa')
      await expect(late.page.getByRole('button', { name: 'Kirim Pengajuan' })).toBeVisible()

      await hold(owner, first, room.id)
      await late.page.getByRole('button', { name: 'Kirim Pengajuan' }).click()
      await expect(late.page.getByRole('alert')).toContainText(
        'Kamar ini sudah tidak tersedia untuk pengajuan.',
      )
      expectHttpErrors(problems, 409)

      await test.step('opening the form for the held room shows the unavailable state', async () => {
        await late.page.reload()
        await expect(
          late.page.getByRole('heading', { name: 'Kamar ini sudah tidak tersedia' }),
        ).toBeVisible()
        await expect(late.page.getByRole('link', { name: 'Pilih Kamar Lain' })).toBeVisible()
      })

      const rows = await sql(
        'SELECT id FROM "RentalApplication" WHERE "userId" = $1',
        [late.userId],
      )
      expect(rows).toHaveLength(0)
    } finally {
      await closeAll(owner.ctx, first.ctx, late.ctx)
    }
  },
)

test(
  'a second application for the same room by the same student is refused',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'dup', rooms: 1 })
    const student = await newStudent(browser, { label: 'dup-stu' })
    watch(student.page, problems)
    const room = owner.rooms[0]

    try {
      await apply(student, room.id)
      await student.page.goto(`/checkout/${owner.kosId}?room=${room.id}`)
      await fillApplication(student.page, 'Mahasiswa')
      await student.page.getByRole('button', { name: 'Kirim Pengajuan' }).click()
      await expect(student.page.getByRole('alert')).toContainText(
        'Anda sudah memiliki pengajuan aktif untuk kamar ini.',
      )
      expectHttpErrors(problems, 409)
      const rows = await sql(
        'SELECT id FROM "RentalApplication" WHERE "userId" = $1',
        [student.userId],
      )
      expect(rows).toHaveLength(1)
    } finally {
      await closeAll(owner.ctx, student.ctx)
    }
  },
)

test(
  'a submitted application reads "Menunggu Pemilik" for the student and is listed for the owner',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'peng', rooms: 1 })
    const student = await newStudent(browser, { label: 'peng-stu', campus: true })
    watch(student.page, problems)
    const room = owner.rooms[0]
    const note = `Saya mahasiswa semester 3 (${Date.now()})`

    try {
      await test.step('the student submits through the form', async () => {
        await student.page.goto(`/kos/${owner.kosId}`)
        await student.page.getByRole('button', { name: 'Ajukan Sewa' }).click()
        await expect(student.page).toHaveURL(
          new RegExp(`/checkout/${owner.kosId}\\?room=${room.id}`),
        )
        await fillApplication(student.page, 'Mahasiswa BINUS', note)
        await student.page.getByRole('button', { name: 'Kirim Pengajuan' }).click()
        await expect(
          student.page.getByRole('heading', { name: 'Pengajuan Terkirim' }),
        ).toBeVisible()
        await expect(
          student.page.getByText(
            'Kamar belum ditahan dan Anda belum perlu membayar sebelum pengajuan diterima.',
          ),
        ).toBeVisible()
      })

      await test.step(
        'the student sees it as waiting, with no room held and nothing to pay',
        async () => {
          await student.page.getByRole('link', { name: 'Pantau Pengajuan' }).click()
          await expect(student.page.getByRole('tab', { name: 'Pengajuan Sewa (1)' })).toBeVisible()
          await student.page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
          const card = student.page
            .getByTestId('application-card')
            .filter({ hasText: owner.kosName })
          await expect(card).toContainText('Menunggu Pemilik')
          await expect(card).toContainText(`Kamar ${room.roomNumber}`)
          await expect(card).toContainText(
            'Kamar belum ditahan. Pemilik sedang meninjau pengajuan.',
          )
          await student.page.getByRole('tab', { name: /Kamar yang Disewa/ }).click()
          await expect(student.page.getByTestId('tenancy-card')).toHaveCount(0)
          await expect(student.page.getByRole('button', { name: 'Bayar Sekarang' })).toHaveCount(0)
        },
      )

      await test.step('the owner sees who applied, for which room, and can decide', async () => {
        await openOwnerInbox(owner)
        const row = getOwnerApplicationRow(owner.page, 'Mahasiswa BINUS')
        await expect(row).toContainText('Penguji E2E')
        await expect(row).toContainText(`Kamar ${room.roomNumber} · Standar`)
        await expect(row).toContainText('1 bulan')
        await expect(row).toContainText('Mahasiswa terverifikasi')
        await expect(row).toContainText(note)
        await expect(row.getByRole('button', { name: 'Terima' })).toBeEnabled()
        await expect(row.getByRole('button', { name: 'Tolak' })).toBeEnabled()
      })

      await test.step('nothing was held or billed', async () => {
        const tenancies = await sql('SELECT id FROM "Tenancy" WHERE "roomId" = $1', [room.id])
        expect(tenancies).toHaveLength(0)
        const invoices = await sql(
          'SELECT i.id FROM "Invoice" i JOIN "Tenancy" t ON t.id = i."tenancyId" WHERE t."roomId" = $1',
          [room.id],
        )
        expect(invoices).toHaveLength(0)
      })

      expectHttpErrors(problems)
    } finally {
      await closeAll(owner.ctx, student.ctx)
    }
  },
)

test(
  'approving holds the room for 24 hours with an unpaid first invoice and no payment',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'appr', rooms: 1 })
    const student = await newStudent(browser, { label: 'appr-stu' })
    watch(student.page, problems)
    const room = owner.rooms[0]

    try {
      const applicationId = await apply(student, room.id, { months: 3 })

      await test.step('the owner confirms the approval', async () => {
        await openOwnerInbox(owner)
        await getOwnerApplicationRow(owner.page, 'Mahasiswa')
          .getByRole('button', { name: 'Terima' })
          .click()
        const dialog = owner.page.getByRole('dialog')
        await expect(dialog).toContainText('Terima pengajuan?')
        await expect(dialog).toContainText(
          'Kamar akan ditahan 24 jam untuk pembayaran Penguji E2E.',
        )
        await dialog.getByRole('button', { name: 'Terima Pengajuan' }).click()
        await owner.page.getByRole('tab', { name: 'Ringkasan' }).click()
        await expect(getOwnerApplicationRow(owner.page, 'Mahasiswa')).toHaveCount(0)
        await expect(
          getBoardRoomRow(owner.page, room.roomNumber).getByText('Dipesan', { exact: true }),
        ).toBeVisible()
      })

      await test.step(
        'the database holds a PENDING tenancy for 24 hours, one UNPAID invoice and no payment',
        async () => {
          await expect
            .poll(async () => {
              const rows = await sql<{ status: string }>(
                'SELECT status FROM "RentalApplication" WHERE id = $1',
                [applicationId],
              )
              return rows[0].status
            })
            .toBe('APPROVED')
          const [tenancy] = await sql<{ id: string; status: string; hours: number }>(
            `SELECT t.id, t.status, extract(epoch FROM (t."expiresAt" - now())) / 3600 AS hours
               FROM "Tenancy" t JOIN "RentalApplication" a ON a."tenancyId" = t.id WHERE a.id = $1`,
            [applicationId],
          )
          expect(tenancy.status).toBe('PENDING')
          expect(Number(tenancy.hours)).toBeGreaterThan(23.5)
          expect(Number(tenancy.hours)).toBeLessThanOrEqual(24)
          const invoices = await sql<{ status: string; amount: number }>(
            'SELECT status, amount FROM "Invoice" WHERE "tenancyId" = $1',
            [tenancy.id],
          )
          expect(invoices).toEqual([{ status: 'UNPAID', amount: 1_525_000 }])
          const payments = await sql(
            'SELECT p.id FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId" WHERE i."tenancyId" = $1',
            [tenancy.id],
          )
          expect(payments).toHaveLength(0)
        },
      )

      await test.step('the student sees what to pay and until when', async () => {
        await student.page.goto('/my-kos')
        const card = student.page.getByTestId('tenancy-card').filter({ hasText: owner.kosName })
        await expect(card).toHaveAttribute('data-status', 'PENDING')
        await expect(card).toContainText('Menunggu Pembayaran')
        await expect(card).toContainText('Kamar ditahan sampai')
        const invoiceRow = card.getByRole('row').filter({ hasText: 'Bulan 1' })
        await expect(invoiceRow).toContainText('Belum dibayar')
        await expect(invoiceRow).toContainText('1.525.000')
        await expect(invoiceRow.getByRole('button', { name: 'Bayar Sekarang' })).toBeEnabled()

        await student.page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
        const application = student.page
          .getByTestId('application-card')
          .filter({ hasText: owner.kosName })
        await expect(application).toContainText('Diterima')
        await expect(application).toContainText(
          'Pengajuan diterima. Bayar tagihan pertama di tab Kamar yang Disewa sebelum batas waktunya.',
        )
      })

      expectHttpErrors(problems)
    } finally {
      await closeAll(owner.ctx, student.ctx)
    }
  },
)

test(
  'rejecting creates nothing, frees the room for others and tells the student "Tidak Diterima"',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'rej', rooms: 1 })
    const student = await newStudent(browser, { label: 'rej-stu' })
    const other = await newStudent(browser, { label: 'rej-other' })
    watch(student.page, problems)
    const room = owner.rooms[0]

    try {
      const applicationId = await apply(student, room.id)

      await test.step('the owner confirms the rejection', async () => {
        await openOwnerInbox(owner)
        await getOwnerApplicationRow(owner.page, 'Mahasiswa')
          .getByRole('button', { name: 'Tolak' })
          .click()
        const dialog = owner.page.getByRole('dialog')
        await expect(dialog).toContainText('Tolak pengajuan?')
        await expect(dialog).toContainText('Pengajuan ini akan ditolak dan tidak menahan kamar.')
        await dialog.getByRole('button', { name: 'Tolak Pengajuan' }).click()
        await expect(dialog.getByText('Pilih alasan penolakan.')).toBeVisible()
        await dialog.getByRole('radio', { name: 'Memilih pengaju lain' }).check()
        await dialog.getByRole('button', { name: 'Tolak Pengajuan' }).click()
        await expect(getOwnerApplicationRow(owner.page, 'Mahasiswa')).toHaveCount(0)
      })

      await test.step('no tenancy, invoice or payment exists; the room stays vacant', async () => {
        await expect
          .poll(async () => {
            const rows = await sql<{ status: string }>(
              'SELECT status FROM "RentalApplication" WHERE id = $1',
              [applicationId],
            )
            return rows[0].status
          })
          .toBe('REJECTED')
        const [application] = await sql<{ tenancyId: string | null }>(
          'SELECT "tenancyId" FROM "RentalApplication" WHERE id = $1',
          [applicationId],
        )
        expect(application.tenancyId).toBeNull()
        const tenancies = await sql('SELECT id FROM "Tenancy" WHERE "roomId" = $1', [room.id])
        expect(tenancies).toHaveLength(0)
        await openOwnerBoard(owner)
        await expect(
          getBoardRoomRow(owner.page, room.roomNumber).getByText('Kosong', { exact: true }),
        ).toBeVisible()
      })

      await test.step('the student sees the outcome without any rental or payment', async () => {
        await student.page.goto('/my-kos')
        await student.page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
        const card = student.page.getByTestId('application-card').filter({ hasText: owner.kosName })
        await expect(card).toContainText('Tidak Diterima')
        await expect(card).not.toContainText('Menunggu Pemilik')
        await student.page.getByRole('tab', { name: /Kamar yang Disewa/ }).click()
        await expect(student.page.getByTestId('tenancy-card')).toHaveCount(0)
      })

      await test.step('the room can still be applied for', async () => {
        await expect(apply(other, room.id)).resolves.toBeTruthy()
      })

      expectHttpErrors(problems)
    } finally {
      await closeAll(owner.ctx, student.ctx, other.ctx)
    }
  },
)

test(
  'approving one of two applicants rejects the other, and a stale second approval is refused',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'two', rooms: 1 })
    const firstApplicant = await newStudent(browser, { label: 'two-a' })
    const secondApplicant = await newStudent(browser, { label: 'two-b' })
    watch(secondApplicant.page, problems)
    const stalePage = await owner.ctx.newPage()
    watch(stalePage, problems)
    const room = owner.rooms[0]

    try {
      const firstApplicationId = await apply(firstApplicant, room.id, {
        program: 'Pelamar Pertama',
      })
      const secondApplicationId = await apply(secondApplicant, room.id, {
        program: 'Pelamar Kedua',
      })

      await test.step(
        'the owner sees both and keeps a second window open on the same list',
        async () => {
          await openOwnerInbox(owner)
          await expect(owner.page.getByTestId('owner-application')).toHaveCount(2)
          await stalePage.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
          await expect(stalePage.getByTestId('owner-application')).toHaveCount(2)
        },
      )

      await test.step('approving the first removes both from the list', async () => {
        await getOwnerApplicationRow(owner.page, 'Pelamar Pertama')
          .getByRole('button', { name: 'Terima' })
          .click()
        await owner.page.getByRole('dialog').getByRole('button', { name: 'Terima Pengajuan' }).click()
        await expect(owner.page.getByTestId('owner-application')).toHaveCount(0)
        await expect
          .poll(async () => {
            const rows = await sql<{ id: string; status: string }>(
              'SELECT id, status FROM "RentalApplication" WHERE id = ANY($1)',
              [[firstApplicationId, secondApplicationId]],
            )
            const tagged = rows.map(
              (row) => `${row.id === firstApplicationId ? 'A' : 'B'}:${row.status}`,
            )
            return tagged.sort()
          })
          .toEqual(['A:APPROVED', 'B:REJECTED'])
        const liveTenancies = await sql(
          `SELECT id FROM "Tenancy" WHERE "roomId" = $1 AND status IN ('PENDING','ACTIVE')`,
          [room.id],
        )
        expect(liveTenancies).toHaveLength(1)
      })

      await test.step(
        'the second applicant is told "Tidak Diterima" and cannot take the room',
        async () => {
          await secondApplicant.page.goto('/my-kos')
          await expect(
            secondApplicant.page.getByTestId('application-card').filter({ hasText: owner.kosName }),
          ).toContainText('Tidak Diterima')
          await secondApplicant.page.goto(`/checkout/${owner.kosId}?room=${room.id}`)
          await expect(
            secondApplicant.page.getByRole('heading', { name: 'Kamar ini sudah tidak tersedia' }),
          ).toBeVisible()
        },
      )

      await test.step(
        'the stale window cannot approve the applicant who is already rejected',
        async () => {
          await getOwnerApplicationRow(stalePage, 'Pelamar Kedua')
            .getByRole('button', { name: 'Terima' })
            .click()
          await stalePage
            .getByRole('dialog')
            .getByRole('button', { name: 'Terima Pengajuan' })
            .click()
          await expect(stalePage.getByRole('alert')).toContainText(
            'Pengajuan ini sudah diputuskan.',
          )
          expectHttpErrors(problems, 409)
          const liveTenancies = await sql(
            `SELECT id FROM "Tenancy" WHERE "roomId" = $1 AND status IN ('PENDING','ACTIVE')`,
            [room.id],
          )
          expect(liveTenancies).toHaveLength(1)
        },
      )
    } finally {
      await closeAll(owner.ctx, firstApplicant.ctx, secondApplicant.ctx)
    }
  },
)

test('two approvals fired at once leave exactly one live tenancy', async ({ browser }) => {
  const owner = await newOwnerWorld(browser, { label: 'race2', rooms: 1 })
  const firstApplicant = await newStudent(browser, { label: 'race2-a' })
  const secondApplicant = await newStudent(browser, { label: 'race2-b' })
  const room = owner.rooms[0]

  try {
    const firstApplicationId = await apply(firstApplicant, room.id)
    const secondApplicationId = await apply(secondApplicant, room.id)
    const results = await Promise.all(
      [firstApplicationId, secondApplicationId].map((applicationId) =>
        trpcRaw(owner.ctx, 'application.decide', {
          kosId: owner.kosId,
          applicationId,
          decision: 'APPROVE',
        }),
      ),
    )
    const statusCodes = results.map((result) => result.status)
    const messages = results.map((result) => result.message)
    expect(statusCodes.sort(), JSON.stringify(messages)).toEqual([200, 409])
    const liveTenancies = await sql(
      `SELECT id FROM "Tenancy" WHERE "roomId" = $1 AND status IN ('PENDING','ACTIVE')`,
      [room.id],
    )
    expect(liveTenancies).toHaveLength(1)
    const rows = await sql<{ status: string }>(
      'SELECT status FROM "RentalApplication" WHERE id = ANY($1)',
      [[firstApplicationId, secondApplicationId]],
    )
    const statuses = rows.map((row) => row.status)
    expect(statuses.sort()).toEqual(['APPROVED', 'REJECTED'])
  } finally {
    await closeAll(owner.ctx, firstApplicant.ctx, secondApplicant.ctx)
  }
})

test(
  'approving an application for a room already offered to a queued student is refused',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'offer', rooms: 1 })
    const applicant = await newStudent(browser, { label: 'offer-app' })
    const queued = await newStudent(browser, { label: 'offer-queue' })
    const stalePage = owner.page
    watch(stalePage, problems)
    const room = owner.rooms[0]

    try {
      const applicationId = await apply(applicant, room.id, { program: 'Pelamar Awal' })
      await sql(
        `INSERT INTO "WaitlistEntry" (id, "kosId", "userId", "roomType", status, "offeredRoomId", "offerExpiresAt")
         VALUES (gen_random_uuid()::text, $1, $2, NULL, 'OFFERED', $3, now() + interval '1 day')`,
        [owner.kosId, queued.userId, room.id],
      )
      await openOwnerInbox(owner)
      await getOwnerApplicationRow(stalePage, 'Pelamar Awal')
        .getByRole('button', { name: 'Terima' })
        .click()
      await stalePage.getByRole('dialog').getByRole('button', { name: 'Terima Pengajuan' }).click()
      await expect(stalePage.getByRole('alert')).toContainText(
        'Kamar ini sedang ditawarkan ke pengantre lain.',
      )
      expectHttpErrors(problems, 409)

      const [application] = await sql<{ status: string; tenancyId: string | null }>(
        'SELECT status, "tenancyId" FROM "RentalApplication" WHERE id = $1',
        [applicationId],
      )
      expect(application).toEqual({ status: 'PENDING', tenancyId: null })
      const tenancies = await sql('SELECT id FROM "Tenancy" WHERE "roomId" = $1', [room.id])
      expect(tenancies).toHaveLength(0)
      await expect(getOwnerApplicationRow(stalePage, 'Pelamar Awal')).toHaveCount(1)
    } finally {
      await closeAll(owner.ctx, applicant.ctx, queued.ctx)
    }
  },
)
