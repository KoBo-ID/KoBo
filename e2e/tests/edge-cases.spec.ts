import type { Page } from '@playwright/test'

import { outboxCode, uniqueIp } from './accounts'
import { test, expect } from './fixtures'
import {
  expireSession,
  hold,
  newContext,
  newOwnerWorld,
  newStudent,
  sql,
  trpcPost,
  trpcRaw,
  watch,
  expectHttpErrors,
  wibDate,
} from './seams'

test.skip(
  !!process.env.BASE_URL,
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const digits = (text: string | null) => Number((text ?? '').replace(/\D/g, ''))
const origin = () => ({ origin: new URL(test.info().project.use.baseURL as string).origin })
const sidebarTotal = (page: Page) => page.getByTestId('sidebar-lease-total')
const checkoutTotal = (page: Page) =>
  page.getByText('Total perkiraan', { exact: true }).locator('xpath=../..')
const APPLICATION_COUNT_SQL = 'SELECT id FROM "RentalApplication" WHERE '
const INVOICE_AMOUNT_SQL = 'SELECT amount FROM "Invoice" WHERE id = $1'
const SIGN_IN_REQUIRED_MESSAGE = 'Silakan masuk terlebih dahulu.'
const STRONG_PASSWORD = 'Sandi-rahasia-123'

const applicationInput = (roomId: string) => ({
  roomId,
  startDate: wibDate(3),
  durationMonths: 3,
  program: 'Mahasiswa',
})

test(
  'the three-month price box fits the sticky window and phone width',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, {
    label: 'price-layout',
    rooms: 1,
    price: 1_650_000,
    discount: 150_000,
  })
  const plain = await newStudent(browser, { label: 'layout-plain' })
  const campus = await newStudent(browser, { label: 'layout-campus', campus: true })
  try {
    for (const student of [plain, campus]) {
      watch(student.page, problems)
      await student.page.setViewportSize({ width: 1280, height: 650 })
      await student.page.goto(`/kos/${owner.kosId}`)
      const expectedTotal = student === campus ? /Rp\s1\.525\.000/ : /Rp\s1\.675\.000/
      await expect(sidebarTotal(student.page)).toHaveText(expectedTotal)
      await student.page.getByRole('button', { name: '3 Bulan' }).click()
      const sidebar = student.page.locator('.booking-sidebar')
      const size = await sidebar.evaluate((element) => ({
        height: element.getBoundingClientRect().height,
        scroll: element.scrollHeight,
        client: element.clientHeight,
      }))
      expect(size.scroll).toBeLessThanOrEqual(size.client + 1)
      await student.page.setViewportSize({ width: 390, height: 844 })
      const readScrollWidth = () =>
        student.page.evaluate(() => document.documentElement.scrollWidth)
      await expect.poll(readScrollWidth).toBeLessThanOrEqual(390)
    }
  } finally {
    await Promise.all([owner.ctx.close(), plain.ctx.close(), campus.ctx.close()])
  }
})

test(
  'signed-out visitors are asked to sign in on /my-kos, /checkout and /kuitansi',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, { label: 'out', rooms: 1 })
  const visitor = await newContext(browser)
  const { page } = visitor
  watch(page, problems)
  try {
    await test.step('/my-kos', async () => {
      await page.goto('/my-kos')
      await expect(
        page.getByRole('heading', { name: 'Masuk untuk melihat jadwal survey Anda' }),
      ).toBeVisible()
      await page.getByRole('tab', { name: /Kamar yang Disewa/ }).click()
      await expect(
        page.getByRole('heading', { name: 'Masuk untuk Melihat Kos Anda' }),
      ).toBeVisible()
      await page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
      await expect(
        page.getByRole('heading', { name: 'Masuk untuk melihat pengajuan Anda' }),
      ).toBeVisible()
      await page.getByRole('button', { name: 'Masuk', exact: true }).last().click()
      await expect(page).toHaveURL(/[/]masuk[?]next=/)
    })

    await test.step('/checkout shows the form but asks to sign in to send it', async () => {
      await page.goto(`/checkout/${owner.kosId}?room=${owner.rooms[0].id}`)
      await expect(page.getByRole('button', { name: 'Masuk untuk Mengajukan' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Kirim Pengajuan' })).toHaveCount(0)
    })

    await test.step('/kuitansi', async () => {
      await page.goto('/kuitansi/1')
      await expect(
        page.getByRole('heading', { name: 'Masuk untuk Melihat Kuitansi' }),
      ).toBeVisible()
    })

    await test.step('the API says the same', async () => {
      const refused = await trpcRaw(
        visitor.ctx,
        'application.create',
        applicationInput(owner.rooms[0].id),
      )
      expect([refused.status, refused.message]).toEqual([401, SIGN_IN_REQUIRED_MESSAGE])
      const applications = await sql(`${APPLICATION_COUNT_SQL}"roomId" = $1`, [owner.rooms[0].id])
      expect(applications).toHaveLength(0)
    })
    expectHttpErrors(problems, 401)
  } finally {
    await Promise.all([owner.ctx.close(), visitor.ctx.close()])
  }
})

test(
  'a session that ends while the form is open is refused politely and nothing is sent',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, { label: 'expire', rooms: 1 })
  const student = await newStudent(browser, { label: 'expire-stu' })
  const { page } = student
  watch(page, problems)
  const room = owner.rooms[0]
  try {
    await page.goto(`/checkout/${owner.kosId}?room=${room.id}`)
    await page.getByLabel('Jurusan').fill('Mahasiswa')
    await expect(page.getByRole('button', { name: 'Kirim Pengajuan' })).toBeVisible()

    await expireSession(student.userId)
    await page.getByRole('button', { name: 'Kirim Pengajuan' }).click()
    await expect(page.getByRole('alert')).toContainText(SIGN_IN_REQUIRED_MESSAGE)
    const applications = await sql(`${APPLICATION_COUNT_SQL}"userId" = $1`, [student.userId])
    expect(applications).toHaveLength(0)
    expectHttpErrors(problems, 401)

    await test.step('a reload shows the visitor state', async () => {
      await page.reload()
      await expect(page.getByRole('button', { name: 'Masuk untuk Mengajukan' })).toBeVisible()
    })
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})

test(
  'a demo account cannot change its password or campus e-mail, and says so in Indonesian',
  async ({ browser, problems }) => {
  const demo = await newStudent(browser, { label: 'demo-ro', demo: true })
  const real = await newStudent(browser, { label: 'real-pw' })
  try {
    const headers = { ...origin(), 'cf-connecting-ip': uniqueIp() }
    const change = { currentPassword: STRONG_PASSWORD, newPassword: 'Sandi-baru-45678' }

    await test.step('demo: change-password and campus-email are forbidden', async () => {
      const passwordChange = await demo.ctx.request.post('/api/auth/change-password', {
        data: change,
        headers,
      })
      expect(passwordChange.status()).toBe(403)
      expect(await passwordChange.json()).toMatchObject({
        code: 'DEMO_ACCOUNT_READONLY',
        message: 'Akun ini bersifat hanya-baca: kata sandi, email, dan penghapusan akun tidak dapat diubah.',
      })
      const campusRequest = await demo.ctx.request.post('/api/auth/campus-email/request', {
        data: { email: 'demo@binus.ac.id' },
        headers,
      })
      expect(campusRequest.status()).toBe(403)
      expect(await campusRequest.json()).toMatchObject({ code: 'DEMO_ACCOUNT_READONLY' })
    })

    await test.step(
      'control: a real account gets an ordinary password error, not the demo block',
      async () => {
        const wrong = await real.ctx.request.post('/api/auth/change-password', {
          data: { ...change, currentPassword: 'bukan-sandi-saya-1' },
          headers,
        })
        expect(wrong.status()).toBe(400)
        expect((await wrong.json()).code).toBe('INVALID_PASSWORD')
      },
    )

    await test.step('the demo account keeps its password', async () => {
      const again = await demo.ctx.request.post('/api/auth/sign-in/email', {
        data: { email: demo.email, password: change.currentPassword },
        headers: { ...headers, 'cf-connecting-ip': uniqueIp() },
      })
      expect(again.ok()).toBe(true)
    })
    void problems
  } finally {
    await Promise.all([demo.ctx.close(), real.ctx.close()])
  }
})

test(
  'an unverified e-mail cannot sign in, can ask for a new link, and can apply once verified',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, { label: 'unver', rooms: 1 })
  const visitor = await newContext(browser)
  const { page } = visitor
  watch(page, problems)
  const email = `unverified-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`
  const password = STRONG_PASSWORD
  try {
    const signUp = await visitor.ctx.request.post('/api/auth/sign-up/email', {
      data: { name: 'Belum Verifikasi', email, password },
      headers: { ...origin(), 'cf-connecting-ip': uniqueIp() },
    })
    expect(signUp.ok(), 'sign-up').toBe(true)

    await test.step('sign-in is stopped with a clear explanation', async () => {
      await page.goto(`/checkout/${owner.kosId}?room=${owner.rooms[0].id}`)
      await page.getByLabel('Jurusan').fill('Mahasiswa')
      await page.getByRole('button', { name: 'Masuk untuk Mengajukan' }).click()
      const dialog = page.locator('main')
      await dialog.getByLabel('Email').fill(email)
      await dialog.getByLabel('Kata Sandi', { exact: true }).fill(password)
      await dialog.getByRole('button', { name: 'Masuk ke Akun' }).click()
      await expect(dialog).toContainText(
        `Masukkan kode 6 digit yang kami kirim ke ${email}. Berlaku 10 menit.`,
      )
      await expect(dialog.getByRole('button', { name: /Kirim ulang kode/ })).toBeVisible()
      expectHttpErrors(problems, 403)
    })

    await test.step('there is no session, so the API refuses an application', async () => {
      const refused = await trpcRaw(
        visitor.ctx,
        'application.create',
        applicationInput(owner.rooms[0].id),
      )
      expect(refused.status).toBe(401)
      expectHttpErrors(problems, 401)
    })

    await test.step('a wrong code is refused and says so', async () => {
      const dialog = page.locator('main')
      await dialog.getByLabel('Kode verifikasi').fill('000000')
      await dialog.getByRole('button', { name: 'Verifikasi', exact: true }).click()
      await expect(dialog.getByRole('alert')).toContainText('Kode salah atau sudah kedaluwarsa.')
      expectHttpErrors(problems, 400)
    })

    await test.step('with the emailed code the account can apply', async () => {
      const otp = await outboxCode(email, 'verify-email')
      const verified = await visitor.ctx.request.post('/api/auth/email-otp/verify-email', {
        data: { email, otp },
        headers: { ...origin(), 'cf-connecting-ip': uniqueIp() },
      })
      expect(verified.ok()).toBe(true)
      const [user] = await sql<{ id: string; emailVerified: boolean }>(
        'SELECT id, "emailVerified" FROM "User" WHERE email = $1',
        [email],
      )
      expect(user.emailVerified).toBe(true)
      const application = await trpcPost<{ id: string; status: string }>(
        visitor.ctx,
        'application.create',
        applicationInput(owner.rooms[0].id),
      )
      expect(application.status).toBe('PENDING')
    })
  } finally {
    await Promise.all([owner.ctx.close(), visitor.ctx.close()])
  }
})

test(
  'the detail sidebar, checkout total and first invoice agree',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, {
    label: 'prices',
    rooms: 3,
    price: 1_500_000,
    discount: 100_000,
  })
  const plain = await newStudent(browser, { label: 'prices-plain' })
  const campus = await newStudent(browser, { label: 'prices-campus', campus: true })
  watch(plain.page, problems)
  watch(campus.page, problems)
  try {
    await test.step('one month, no verified campus e-mail', async () => {
      await plain.page.goto(`/kos/${owner.kosId}`)
      expect(digits(await sidebarTotal(plain.page).textContent())).toBe(1_525_000)
      await expect(plain.page.locator('.booking-sidebar')).not.toContainText('Diskon Kampus Mitra')
      await plain.page.goto(`/checkout/${owner.kosId}?room=${owner.rooms[0].id}`)
      await expect(checkoutTotal(plain.page)).toBeVisible()
      expect(digits(await checkoutTotal(plain.page).textContent())).toBe(1_525_000)
      const held = await hold(owner, plain, owner.rooms[0].id, { months: 1 })
      const [invoice] = await sql<{ amount: number }>(INVOICE_AMOUNT_SQL, [held.invoiceId])
      expect(invoice.amount).toBe(1_525_000)
    })

    await test.step(
      'one month, verified campus e-mail: sidebar, checkout and invoice agree',
      async () => {
        await campus.page.goto(`/kos/${owner.kosId}`)
        expect(digits(await sidebarTotal(campus.page).textContent())).toBe(1_425_000)
        await campus.page.getByRole('button', { name: 'Ajukan Sewa' }).click()
        await expect(checkoutTotal(campus.page)).toBeVisible()
        expect(digits(await checkoutTotal(campus.page).textContent())).toBe(1_425_000)
        const held = await hold(owner, campus, owner.rooms[1].id, { months: 1 })
        const [invoice] = await sql<{ amount: number }>(INVOICE_AMOUNT_SQL, [held.invoiceId])
        expect(invoice.amount).toBe(1_425_000)
      },
    )

    await test.step('three months: the sidebar total agrees with the invoices', async () => {
      await campus.page.goto(`/kos/${owner.kosId}`)
      await campus.page.getByRole('button', { name: '3 Bulan' }).click()
      expect(digits(await sidebarTotal(campus.page).textContent())).toBe(4_425_000)

      const third = await newStudent(browser, { label: 'prices-three', campus: true })
      try {
        const held = await hold(owner, third, owner.rooms[2].id, { months: 3 })
        const paid = await trpcRaw(owner.ctx, 'payment.recordManual', {
          kosId: owner.kosId,
          invoiceId: held.invoiceId,
          method: 'CASH',
          confirmedAmount: 1_425_000,
        })
        expect(paid.status).toBe(200)
        const invoiceRows = await sql<{ amount: number }>(
          'SELECT amount FROM "Invoice" WHERE "tenancyId" = $1 ORDER BY "dueDate"',
          [held.tenancyId],
        )
        const amounts = invoiceRows.map((invoiceRow) => invoiceRow.amount)
        const totalAmount = amounts.reduce((sum, amount) => sum + amount, 0)
        expect(totalAmount).toBe(4_425_000)
        expect(amounts).toEqual([1_425_000, 1_500_000, 1_500_000])
      } finally {
        await third.ctx.close()
      }
    })
    expectHttpErrors(problems)
  } finally {
    await Promise.all([owner.ctx.close(), plain.ctx.close(), campus.ctx.close()])
  }
})
