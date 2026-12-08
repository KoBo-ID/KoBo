import type { Page } from '@playwright/test'

import { outboxCode, ownIp } from './accounts'
import { test, expect } from './fixtures'
import {
  heldRoom,
  newOwnerWorld,
  newStudent,
  apply,
  shiftDueDates,
  sql,
  trpcPost,
  watch,
  expectHttpErrors,
  type HeldRoom,
} from './seams'

test.skip(
  !!process.env.BASE_URL,
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const ARREARS_AGE_DAYS = 120
const ARREARS_SHIFT_DAYS = 45
const TENANCY_STATUS_SQL = 'SELECT status FROM "Tenancy" WHERE id = $1'
const PROFILE_VIEW_SQL =
  'SELECT id FROM "TenantProfileView" WHERE "kosId" = $1 AND "tenantUserId" = $2'
const SERVER_DEMO_ROUTE = '**/api/trpc/kos.detail*'

const boardRow = (page: Page, roomNumber: string) =>
  page.getByRole('row').filter({ hasText: `Kamar ${roomNumber}` })

async function markKosDetailAsDemo(page: Page) {
  await page.route(SERVER_DEMO_ROUTE, async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    body.result.data.demoBlocked = true
    body.result.data.isDemoListing = true
    await route.fulfill({ response, json: body })
  })
}

async function payFirstInvoice(held: HeldRoom) {
  const start = await trpcPost<{ paymentId: string }>(held.student.ctx, 'payment.start', {
    invoiceId: held.invoiceId,
  })
  await trpcPost(held.student.ctx, 'payment.simulate', { paymentId: start.paymentId })
}

async function leaseWithArrears(browser: Parameters<typeof heldRoom>[0], label: string) {
  const held = await heldRoom(browser, { label, demo: true })
  await payFirstInvoice(held)
  await sql(
    `UPDATE "Invoice" SET "dueDate" = "dueDate" - ${ARREARS_AGE_DAYS}, "periodStart" = "periodStart" - ${ARREARS_AGE_DAYS} WHERE "tenancyId" = $1 AND status = 'PAID'`,
    [held.tenancyId],
  )
  await shiftDueDates(held.tenancyId, ARREARS_SHIFT_DAYS)
  return held
}

async function openEndDialog(page: Page, kosId: string, roomNumber: string) {
  await page.goto(`/owner/dashboard?kos=${kosId}`)
  const row = boardRow(page, roomNumber)
  await row.getByRole('button', { name: `Aksi lainnya Kamar ${roomNumber}` }).click()
  await page.getByRole('menuitem', { name: 'Akhiri Sewa' }).click()
  const dialog = page.getByRole('alertdialog', { name: /Akhiri sewa Kamar/ })
  await expect(dialog).toBeVisible()
  return dialog
}

test(
  'end lease, KEEP: the debt stays on the board as "Tunggakan penyewa lama" and on the student card (real state)',
  async ({ browser, problems }) => {
  const held = await leaseWithArrears(browser, 'af-keep')
  const { owner, student } = held
  const room = owner.rooms[0]
  watch(owner.page, problems)
  watch(student.page, problems)
  try {
    const dialog = await openEndDialog(owner.page, owner.kosId, room.roomNumber)
    await expect(dialog).toContainText(/Rp\s?[\d.]+/)
    await expect(dialog.getByRole('radio', { name: /Tetap ditagih/ })).toBeChecked()
    await dialog.getByRole('button', { name: 'Akhiri sewa', exact: true }).click()
    await expect(
      owner.page.getByText(
        /Sewa diakhiri\. Tunggakan Rp\s?[\d.]+ tetap tercatat sebagai tunggakan penyewa lama\./,
      ),
    ).toBeVisible()

    await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
    const former = owner.page.getByTestId('former-arrears-section')
    await expect(former).toContainText('Tunggakan penyewa lama')
    await expect(former).toContainText(`Kamar ${room.roomNumber}`)
    const boardLink = owner.page
      .getByRole('navigation')
      .getByRole('link', { name: /Papan okupansi/ })
    await expect(boardLink.first()).toContainText('1')

    await student.page.goto('/my-kos')
    const card = student.page.getByTestId('tenancy-card')
    await expect(card).toHaveAttribute('data-status', 'ENDED')
    await expect(card.getByText('Selesai · Ada tunggakan')).toBeVisible()
    await expect(card.getByRole('row').filter({ hasText: 'Terlambat' })).toHaveCount(1)
    expectHttpErrors(problems)
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})

test(
  'end lease, WAIVE: a reason is required, then the student row reads "Dihapus pemilik" (real state)',
  async ({ browser, problems }) => {
  const held = await leaseWithArrears(browser, 'af-waive')
  const { owner, student } = held
  const room = owner.rooms[0]
  watch(owner.page, problems)
  watch(student.page, problems)
  try {
    const dialog = await openEndDialog(owner.page, owner.kosId, room.roomNumber)
    await dialog.getByRole('radio', { name: /Hapus tunggakan/ }).check()
    const submit = dialog.getByRole('button', { name: 'Hapus tunggakan dan akhiri sewa' })
    await submit.click()
    await expect(dialog.getByText('Tulis alasan minimal 5 karakter.')).toBeVisible()
    const [{ status }] = await sql<{ status: string }>(TENANCY_STATUS_SQL, [held.tenancyId])
    expect(status).toBe('ACTIVE')

    await dialog.getByLabel('Alasan penghapusan').fill('Penyewa pindah kota, disepakati bersama')
    await submit.click()
    await expect(owner.page.getByRole('alertdialog')).toHaveCount(0)
    const readStatus = async () => {
      const rows = await sql<{ status: string }>(TENANCY_STATUS_SQL, [held.tenancyId])
      return rows[0].status
    }
    await expect.poll(readStatus).toBe('ENDED')

    await student.page.goto('/my-kos')
    const card = student.page.getByTestId('tenancy-card')
    await expect(card.getByRole('row').filter({ hasText: 'Dihapus pemilik' })).toHaveCount(1)
    await expect(card.getByText('Selesai · Ada tunggakan')).toHaveCount(0)
    expectHttpErrors(problems)
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})

test(
  'reject with a reason: the student reads the reason, the owner note and a next step (real state)',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, { label: 'af-rej-own', rooms: 1 })
  const student = await newStudent(browser, { label: 'af-rej-stu' })
  watch(owner.page, problems)
  watch(student.page, problems)
  try {
    await apply(student, owner.rooms[0].id)
    await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
    await owner.page.getByRole('button', { name: 'Tolak', exact: true }).click()
    const dialog = owner.page.getByRole('dialog', { name: 'Tolak pengajuan?' })
    await dialog.getByRole('button', { name: 'Tolak Pengajuan' }).click()
    await expect(dialog.getByText('Pilih alasan penolakan.')).toBeVisible()
    await dialog.getByRole('radio', { name: 'Kamar tidak tersedia' }).check()
    await dialog.getByLabel('Catatan untuk pengaju (opsional)').fill('Kamar sedang direnovasi')
    await dialog.getByRole('button', { name: 'Tolak Pengajuan' }).click()
    await expect(dialog).toHaveCount(0)

    await student.page.goto('/my-kos')
    await student.page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
    const card = student.page.getByTestId('application-card')
    await expect(card).toContainText(
      'Alasan: Kamar ini tidak tersedia untuk tanggal yang Anda ajukan.',
    )
    await expect(card).toContainText('Catatan pemilik: “Kamar sedang direnovasi”')
    const next = card.getByRole('link', { name: /^Cari kos lain/ })
    await expect(next).toBeVisible()
    await expect(next).toHaveAttribute('href', /^\/search/)
    expectHttpErrors(problems)
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})

test(
  'a demo listing opened by direct link: banner, a way to real kos, no booking button (stub of kos.detail)',
  async ({ page }) => {
  await markKosDetailAsDemo(page)
  await page.goto('/kos/kos-1')
  const banner = page.getByTestId('demo-listing-banner')
  await expect(banner).toContainText('Kos contoh (demo)')
  await expect(banner.getByRole('link', { name: /^Cari kos sungguhan/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Ajukan Sewa' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Kamar Saat Ini Terisi' })).toHaveCount(0)
})

test(
  'search never claims "no results" or "0 shown" while the request is still pending (delayed kos.search)',
  async ({ page }) => {
  await page.route('**/api/trpc/kos.search*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  await page.goto('/search')
  const empty = page.getByText('Tidak ada kos yang cocok')
  const zero = page.getByText(/Menampilkan\s+0\b/)
  await expect(page.getByText('Memuat daftar kos…')).toBeVisible()
  for (let i = 0; i < 8; i++) {
    expect(await empty.count(), 'empty state while pending').toBe(0)
    expect(await zero.count(), '"Menampilkan 0" while pending').toBe(0)
    await page.waitForTimeout(100)
  }
  await expect(page.getByText(/Menampilkan\s+[1-9]\d*\s+pilihan/)).toBeVisible({
    timeout: 10_000,
  })
  await expect(empty).toHaveCount(0)
})

test(
  'sign-up: the email code field has focus on arrival, so typing the code at once keeps its first digit (real state)',
  async ({ page }) => {
  await ownIp(page)
  const email = `af-otp-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`
  await page.goto('/masuk')
  const form = page.locator('main')
  await form.getByRole('button', { name: 'Daftar baru' }).click()
  await form.getByLabel('Nama Lengkap').fill('Calon Mahasiswa')
  await form.getByLabel('Email').fill(email)
  await form.getByLabel('Kata Sandi', { exact: true }).fill('Sandi-rahasia-123')
  await form.getByLabel(/Saya menyetujui/).check()
  await form.getByRole('button', { name: 'Daftar Sekarang' }).click()
  await expect(page).toHaveURL(/langkah=2/)
  await expect(form.getByText(`Masukkan kode 6 digit yang kami kirim ke ${email}`)).toBeVisible()
  const code = await outboxCode(email, 'verify-email')
  await expect(form.getByLabel('Kode verifikasi')).toBeFocused()
  await page.keyboard.type(code)
  await expect(form.getByLabel('Kode verifikasi')).toHaveValue(code)
})

test(
  'profile: the bill-reminder checkbox confirms each change with a toast (real state)',
  async ({ browser, problems }) => {
  const student = await newStudent(browser, { label: 'af-remind' })
  watch(student.page, problems)
  try {
    await student.page.goto('/profile/notifikasi')
    const box = student.page.getByRole('checkbox', { name: /Kirim pengingat/ })
    await expect(box).toBeChecked()
    await box.click()
    await expect(student.page.getByText('Pengingat dimatikan.')).toBeVisible()
    await expect(box).not.toBeChecked()
    await box.click()
    await expect(student.page.getByText('Pengingat dinyalakan.')).toBeVisible()
    await expect(box).toBeChecked()
    expectHttpErrors(problems)
  } finally {
    await student.ctx.close()
  }
})

test(
  'the tenant name on the owner board opens the tenant profile and the opening is logged (real state)',
  async ({ browser, problems }) => {
  const held = await heldRoom(browser, { label: 'af-prof' })
  const { owner, student } = held
  const room = owner.rooms[0]
  watch(owner.page, problems)
  try {
    const before = await sql(PROFILE_VIEW_SQL, [owner.kosId, student.userId])
    expect(before).toHaveLength(0)
    await sql('UPDATE "User" SET phone = NULL WHERE id = $1', [student.userId])
    await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}`)
    await boardRow(owner.page, room.roomNumber)
      .getByRole('button', { name: `Lihat profil penyewa Kamar ${room.roomNumber}` })
      .click()
    const dialog = owner.page.getByRole('dialog', { name: 'Profil penyewa' })
    await expect(dialog.getByTestId('tenant-profile')).toBeVisible()
    await expect(dialog).toContainText('Penguji E2E')
    await expect(dialog).toContainText('Belum diisi')
    await expect(dialog).not.toContainText('Terbuka setelah disetujui')
    const countViews = async () => {
      const rows = await sql(`${PROFILE_VIEW_SQL} AND "ownerUserId" = $3`, [
        owner.kosId,
        student.userId,
        owner.userId,
      ])
      return rows.length
    }
    await expect.poll(countViews).toBe(1)
    expectHttpErrors(problems)
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})

test(
  'direct demo checkout gate, month-1 discount wording, ?tab=applications, and return-wait button hierarchy',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, {
    label: 'af-r1-own',
    rooms: 2,
    price: 1_500_000,
    discount: 100_000,
  })
  const student = await newStudent(browser, { label: 'af-r1-stu', campus: true })
  watch(student.page, problems)
  try {
    await student.page.goto(`/kos/${owner.kosId}`)
    const eligible = student.page.getByTestId('sidebar-price-eligible')
    await expect(eligible).toContainText('Bulan pertama Anda:')
    await expect(eligible).not.toContainText('/ bulan')

    await apply(student, owner.rooms[0].id)
    await student.page.goto(`/kos/${owner.kosId}`)
    const viewApp = student.page.getByRole('link', { name: 'Lihat pengajuan' })
    await expect(viewApp).toHaveAttribute('href', '/my-kos?tab=applications')
    await viewApp.click()
    await expect(student.page.getByRole('tab', { name: /Pengajuan Sewa/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )

    await markKosDetailAsDemo(student.page)
    await student.page.goto(`/checkout/${owner.kosId}?room=${owner.rooms[1].id}`)
    await expect(student.page.getByTestId('demo-listing-banner')).toBeVisible()
    await expect(student.page.getByRole('button', { name: 'Kirim Pengajuan' })).toHaveCount(0)
    await student.page.unroute(SERVER_DEMO_ROUTE)

    await student.ctx.clock.install()
    const payment = {
      id: 'pay-r1',
      provider: 'XENDIT',
      status: 'PENDING',
      checkoutUrl: 'https://checkout-staging.xendit.co/web/r1',
      expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
      paidAt: null,
      receiptNumber: null,
      receiptNo: null,
      refundReason: null,
    }
    await student.page.route('**/api/trpc/booking.mine*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          result: {
            data: [
              {
                id: 't-r1',
                status: 'PENDING',
                derivedStatus: 'booking',
                startDate: '2026-11-26',
                durationMonths: 1,
                leaseEndDate: '2026-12-26',
                expiresAt: new Date(Date.now() + 6 * 3600_000).toISOString(),
                endedAt: null,
                endCause: null,
                kos: {
                  id: owner.kosId,
                  name: owner.kosName,
                  address: 'Jl. Uji',
                  image: null,
                  ownerName: 'Pemilik',
                  ownerPhone: null,
                },
                room: {
                  id: owner.rooms[0].id,
                  roomNumber: owner.rooms[0].roomNumber,
                  floor: 1,
                  type: 'Standar',
                  priceMonthly: 1_500_000,
                },
                invoices: [
                  {
                    id: 'inv-r1',
                    status: 'UNPAID',
                    billingState: 'OWED',
                    dueDate: '2026-11-26',
                    amount: 1_500_000,
                    waivedAt: null,
                    waiverReason: null,
                    receiptNo: null,
                    receiptNumber: null,
                    activePayment: payment,
                    latestPayment: payment,
                    canPay: false,
                  },
                ],
                canReview: false,
                review: null,
              },
            ],
          },
        }),
      }),
    )
    const paymentStatus = {
      ...payment,
      invoiceId: 'inv-r1',
      amount: 1_500_000,
      tenancyStatus: 'PENDING',
      refund: null,
    }
    await student.page.route('**/api/trpc/payment.status*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ result: { data: paymentStatus } }),
      }),
    )
    await student.page.goto('/my-kos?payment=pay-r1&result=success')
    const row = student.page.getByRole('row').filter({ hasText: 'Bulan 1' })
    await expect(row.getByText('Menunggu konfirmasi', { exact: true })).toBeVisible()
    await expect(row.getByRole('status')).toHaveText('Memeriksa status secara otomatis…')
    await student.page.clock.runFor(61_000)
    const checkButton = row.getByRole('button', { name: 'Periksa Status' })
    const resumeButton = row.getByRole('button', { name: 'Lanjutkan Pembayaran' })
    await expect(checkButton).toBeVisible()
    await expect(resumeButton).toBeVisible()
    await expect(checkButton).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(resumeButton).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    expect(await row.getByRole('button').allTextContents()).toEqual([
      'Periksa Status',
      'Lanjutkan Pembayaran',
    ])
    expectHttpErrors(problems)
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})

test(
  '/kos/:id?room=<id> preselects that room: "Ajukan Sewa" goes to checkout with it (real state)',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, { label: 'af-room-own', rooms: 2 })
  const student = await newStudent(browser, { label: 'af-room-stu', campus: true })
  watch(student.page, problems)
  const page = student.page
  const checkoutRoom = async (path: string) => {
    await page.goto(path)
    await page.getByRole('button', { name: 'Ajukan Sewa' }).click()
    await page.waitForURL(/\/checkout\//)
    return new URL(page.url()).searchParams.get('room')
  }
  try {
    const byDefault = await checkoutRoom(`/kos/${owner.kosId}`)
    expect(owner.rooms.map((room) => room.id)).toContain(byDefault)
    const other = owner.rooms.find((room) => room.id !== byDefault)
    if (!other) {
      throw new Error('expected a second room different from the default one')
    }
    const otherRoomPath = `/kos/${owner.kosId}?room=${encodeURIComponent(other.id)}`
    expect(await checkoutRoom(otherRoomPath)).toBe(other.id)
    await page.goto(otherRoomPath)
    await expect(page.locator('.room-picker__option[aria-pressed="true"]')).toHaveCount(1)
    expectHttpErrors(problems)
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})
