import { expect, loginAs, test } from './fixtures'

const MS_PER_DAY = 86_400_000

const buildTrpcResponse = (data: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ result: { data } }),
})

const getWibToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' })

const shiftWibDate = (days: number) =>
  new Date(Date.now() + days * MS_PER_DAY).toLocaleDateString('en-CA', {
    timeZone: 'Asia/Jakarta',
  })

const buildTenancy = (leaseEndDate: string) => ({
  id: 't-lease',
  status: 'ACTIVE',
  derivedStatus: 'paid',
  startDate: '2026-01-01',
  durationMonths: 3,
  leaseEndDate,
  expiresAt: null,
  endedAt: null,
  endCause: null,
  kos: {
    id: 'kos-1',
    name: 'Kos Uji Sewa',
    address: 'Jl. Uji',
    image: null,
    ownerName: 'Pemilik',
    ownerPhone: null,
  },
  room: {
    id: 'room-lease',
    roomNumber: '101',
    floor: 1,
    type: 'Deluxe AC',
    priceMonthly: 1_650_000,
  },
  invoices: [
    {
      id: 'i-1',
      status: 'PAID',
      dueDate: '2026-01-01',
      amount: 1_650_000,
      receiptNo: 'KB-0001',
      receiptNumber: 1,
      activePayment: null,
      latestPayment: null,
      canPay: false,
    },
  ],
  canReview: false,
  review: null,
})

test.describe('lease end: student card', () => {
  test('an active tenancy shows its lease end day', async ({ page }) => {
    await loginAs(page, 'student')
    await page.route('**/api/trpc/booking.mine*', (route) =>
      route.fulfill(buildTrpcResponse([buildTenancy(shiftWibDate(30))])),
    )

    await page.goto('/my-kos')

    const note = page.getByTestId('lease-end')
    await expect(note).toContainText('Sewa berakhir')
    await expect(note).not.toContainText('sudah berakhir')
  })

  test(
    'after the lease end the card tells the student to contact the owner',
    async ({ page }) => {
      await loginAs(page, 'student')
      await page.route('**/api/trpc/booking.mine*', (route) =>
        route.fulfill(buildTrpcResponse([buildTenancy(getWibToday())])),
      )

      await page.goto('/my-kos')

      await expect(page.getByTestId('lease-end')).toContainText(
        'Masa sewa sudah berakhir. Hubungi pemilik untuk memperpanjang atau mengakhiri sewa.',
      )
    },
  )
})

test(
  'lease end: the owner gets an action item with the existing end-tenancy action',
  async ({ page }) => {
    await loginAs(page, 'owner')
    await page.route('**/api/trpc/owner.board*', async (route) => {
      const response = await route.fetch()
      const body = await response.json()
      const data = body.result.data

      for (const roomItem of data.rooms) {
        roomItem.leaseEnded = false
        roomItem.leaseEndDate = null
      }

      const occupiedRoom = data.rooms.find(
        (roomItem: { tenancyId: string | null }) => roomItem.tenancyId,
      )
      occupiedRoom.leaseEnded = true
      occupiedRoom.leaseEndDate = shiftWibDate(-2)
      data.summary.leaseEndedCount = 1

      await route.fulfill({ response, json: body })
    })

    await page.goto('/owner/dashboard?tab=tindakan')

    const section = page.getByTestId('lease-ended-section')
    await expect(section).toContainText('Masa sewa berakhir')
    await expect(page.getByRole('tab', { name: /Perlu tindakan/ })).toContainText(/\d/)
    await section.getByRole('button', { name: /Akhiri sewa Kamar/ }).click()
    await expect(page.getByRole('alertdialog')).toContainText('Akhiri sewa Kamar')
  },
)

test(
  'the visit dialog shows the server\'s own BAD_REQUEST message',
  async ({ page, problems }) => {
    await loginAs(page, 'student')
    const message = 'Tanggal survey harus setelah hari ini.'
    await page.route('**/api/trpc/visit.create*', (route) =>
      route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            message,
            code: -32600,
            data: { code: 'BAD_REQUEST', httpStatus: 400, path: 'visit.create' },
          },
        }),
      }),
    )

    await page.goto('/kos/kos-1')
    await page.getByRole('button', { name: /Jadwalkan Survey Gratis/ }).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.getByPlaceholder(/0812/).fill('0812 3456 7890')
    await dialog.getByRole('button', { name: /Konfirmasi Jadwal Survey/ }).click()

    await expect(dialog).toContainText(message)
    expect(problems.filter((problem) => !/status of 400/.test(problem))).toEqual([])
    problems.length = 0
  },
)
