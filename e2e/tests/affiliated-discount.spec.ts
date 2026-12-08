import { test, expect } from './fixtures'
import {
  apply,
  approve,
  heldRoom,
  newOwnerWorld,
  newStudent,
  sql,
  trpcPost,
  watch,
  expectHttpErrors,
} from './seams'

test.skip(
  !!process.env.BASE_URL,
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const OTHER_CAMPUS = 'ui-depok'
const DISCOUNT = 100_000
const FIRST_INVOICE = 1_525_000

test(
  'a verified BINUS student sees Diskon Kampus Mitra at checkout and the approved invoice carries it',
  async ({ browser, problems }) => {
  const held = await heldRoom(browser, {
    label: 'aff-binus',
    campus: true,
    price: 1_500_000,
    discount: DISCOUNT,
  })
  const owner = await newOwnerWorld(browser, {
    label: 'aff-binus-co',
    rooms: 1,
    price: 1_500_000,
    discount: DISCOUNT,
  })
  const student = await newStudent(browser, { label: 'aff-binus-co-stu', campus: true })
  watch(student.page, problems)
  try {
    await test.step('checkout shows the discount row and the active card', async () => {
      await student.page.goto(`/checkout/${owner.kosId}?room=${owner.rooms[0].id}`)
      const summary = student.page
        .locator('aside')
        .getByText('Diskon Kampus Mitra', { exact: true })
      await expect(student.page.getByRole('heading', { name: 'Diskon Kampus Mitra' })).toBeVisible()
      await expect(
        student.page.getByText(/Potongan Rp\s?100\.000 untuk pembayaran pertama/),
      ).toBeVisible()
      await expect(summary).toBeVisible()
      await expect(student.page.getByText(/tidak berlaku untuk/)).toHaveCount(0)
    })

    await test.step('after approval the invoice is the discounted amount', async () => {
      const [{ amount }] = await sql<{ amount: number }>(
        'SELECT amount FROM "Invoice" WHERE id = $1',
        [held.invoiceId],
      )
      expect(amount).toBe(FIRST_INVOICE - DISCOUNT)
    })

    await test.step('the kuitansi lists the discount line', async () => {
      const { receiptNumber } = await trpcPost<{ receiptNumber: number }>(
        held.owner.ctx,
        'payment.recordManual',
        {
          kosId: held.owner.kosId,
          invoiceId: held.invoiceId,
          method: 'CASH',
          confirmedAmount: FIRST_INVOICE - DISCOUNT,
        },
      )
      await held.student.page.goto(`/kuitansi/${receiptNumber}`)
      const terms = held.student.page.getByRole('term')
      const breakdown = terms.filter({ hasText: 'Diskon Kampus Mitra' })
      await expect(breakdown).toBeVisible()
    })
    expectHttpErrors(problems)
  } finally {
    await Promise.all([
      held.owner.ctx.close(),
      held.student.ctx.close(),
      owner.ctx.close(),
      student.ctx.close(),
    ])
  }
})

test(
  'a verified student at a non-partner campus is told the discount does not apply, with the partner list',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, {
    label: 'aff-other',
    rooms: 2,
    price: 1_500_000,
    discount: DISCOUNT,
  })
  const student = await newStudent(browser, { label: 'aff-other-stu', campus: OTHER_CAMPUS })
  watch(student.page, problems)
  try {
    await student.page.goto(`/checkout/${owner.kosId}?room=${owner.rooms[0].id}`)
    const notApplicable = student.page.getByText(
      /Diskon Kampus Mitra tidak berlaku untuk .*UI|Diskon Kampus Mitra tidak berlaku untuk/,
    )
    const summary = student.page.locator('aside').getByText('Diskon Kampus Mitra', { exact: true })
    await expect(notApplicable.first()).toBeVisible()
    await expect(summary).toHaveCount(0)

    await student.page.getByRole('button', { name: 'Lihat kampus mitra' }).first().click()
    const list = student.page.locator('.kobo-popover').filter({ hasText: 'Kampus mitra KoBo' })
    const binusItems = list.getByRole('listitem').filter({ hasText: /BINUS/i })
    await expect(list).toBeVisible()
    await expect(binusItems.first()).toBeVisible()

    await test.step('the invoice carries no discount', async () => {
      const applicationId = await apply(student, owner.rooms[0].id)
      await approve(owner, owner.kosId, applicationId)
      const [{ amount }] = await sql<{ amount: number }>(
        'SELECT i.amount FROM "Invoice" i JOIN "RentalApplication" a ON a."tenancyId" = i."tenancyId" WHERE a.id = $1',
        [applicationId],
      )
      expect(amount).toBe(FIRST_INVOICE)
    })
    expectHttpErrors(problems)
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})

test('the owner form help names the partner campuses', async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, { label: 'aff-form', rooms: 1 })
  watch(owner.page, problems)
  try {
    await owner.page.goto('/owner/kos')
    await owner.page.getByRole('button', { name: 'Tambah kos' }).first().click()
    const help = owner.page.getByText(
      /Berlaku untuk mahasiswa terverifikasi dari kampus mitra KoBo \(saat ini: .*BINUS.*\)\./i,
    )
    await expect(help).toBeVisible()
    expectHttpErrors(problems)
  } finally {
    await owner.ctx.close()
  }
})
