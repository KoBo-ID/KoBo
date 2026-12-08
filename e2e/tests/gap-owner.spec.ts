import { test, expect } from '../gap/fixtures'
import {
  apply,
  approve,
  expectHttpErrors,
  newOwnerWorld,
  newStudent,
  sql,
  trpcPost,
  trpcRaw,
  watch,
} from '../gap/helpers'
import { wibDate } from './seams'

test.skip(
  !!process.env.BASE_URL,
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const VIEWPORTS = [
  { width: 1280, height: 650 },
  { width: 390, height: 844 },
]

test(
  '"Perlu tindakan" counts exactly the pending applications and scheduled surveys, and approving one lowers it',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, {
    label: 'inbox',
    rooms: 2,
    price: 1_500_000,
    discount: 200_000,
  })
  const first = await newStudent(browser, { label: 'inbox-a', campus: true })
  const second = await newStudent(browser, { label: 'inbox-b' })
  watch(owner.page, problems)
  watch(first.page, problems)
  try {
    const firstApplicationId = await apply(first, owner.rooms[0].id)
    await apply(second, owner.rooms[1].id)
    await trpcPost(first.page, 'visit.create', {
      kosId: owner.kosId,
      date: wibDate(3),
      timeSlot: 'PAGI',
    })

    await first.page.goto('/my-kos')
    await first.page.getByRole('tab', { name: /Pengajuan Sewa/ }).click()
    await expect(first.page.getByText('Menunggu Pemilik').first()).toBeVisible()

    const actionTab = owner.page.getByRole('tab', { name: /Perlu tindakan/ })
    for (const viewport of VIEWPORTS) {
      await owner.page.setViewportSize(viewport)
      await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
      await expect(actionTab).toContainText('3')
    }

    await approve(owner, owner.kosId, firstApplicationId)
    await owner.page.reload()
    await expect(actionTab).toContainText('2')

    for (const viewport of VIEWPORTS) {
      await first.page.setViewportSize(viewport)
      await first.page.goto('/my-kos')
      await expect(first.page.getByText(/1\.325\.000/).first()).toBeVisible()
    }
    const [{ amount }] = await sql<{ amount: number }>(
      'SELECT i.amount FROM "Invoice" i JOIN "RentalApplication" a ON a."tenancyId" = i."tenancyId" WHERE a.id = $1',
      [firstApplicationId],
    )
    expect(amount).toBe(1_325_000)
    expectHttpErrors(problems)
  } finally {
    await Promise.all([owner.ctx.close(), first.ctx.close(), second.ctx.close()])
  }
})

test(
  'owner B never sees owner A\'s kos in the browser, cannot read it through the API, and B\'s own edit persists after reload',
  async ({ browser, problems }) => {
  const ownerA = await newOwnerWorld(browser, { label: 'wall-a', rooms: 1, price: 1_500_000 })
  const ownerB = await newOwnerWorld(browser, { label: 'wall-b', rooms: 1, price: 1_600_000 })
  watch(ownerB.page, problems)
  try {
    const urls = [
      `/owner/dashboard?kos=${ownerA.kosId}`,
      `/owner/dashboard?kos=${ownerA.kosId}&tab=tindakan`,
      '/owner/kos',
    ]
    for (const viewport of VIEWPORTS) {
      await ownerB.page.setViewportSize(viewport)
      for (const url of urls) {
        await ownerB.page.goto(url)
        await expect.poll(() => ownerB.page.getByText(ownerB.kosName).count()).toBeGreaterThan(0)
        await expect(ownerB.page.getByText(ownerA.kosName)).toHaveCount(0)
      }
    }

    const boardInput = encodeURIComponent(JSON.stringify({ kosId: ownerA.kosId }))
    const board = await ownerB.page.request.get(`/api/trpc/owner.board?input=${boardInput}`)
    expect(board.status()).toBe(403)
    expect((await board.json()).error.message).toBe('Anda tidak memiliki akses ke kos ini.')
    const roomA = ownerA.rooms[0]
    const write = await trpcRaw(ownerB.page, 'owner.room.update', {
      kosId: ownerA.kosId,
      roomId: roomA.id,
      roomNumber: '999',
      floor: 1,
      type: 'Standar',
      size: '3 x 3 m',
      bedType: 'Single',
      priceMonthly: 1,
    })
    expect(write.status).toBe(403)
    const [stored] = await sql<{ roomNumber: string; priceMonthly: number }>(
      'SELECT "roomNumber", "priceMonthly" FROM "Room" WHERE id = $1',
      [roomA.id],
    )
    expect(stored).toEqual({ roomNumber: roomA.roomNumber, priceMonthly: 1_500_000 })

    const roomB = ownerB.rooms[0]
    await trpcPost(ownerB.page, 'owner.room.update', {
      kosId: ownerB.kosId,
      roomId: roomB.id,
      roomNumber: roomB.roomNumber,
      floor: 1,
      type: 'Standar',
      size: '3 x 3 m',
      bedType: 'Single',
      priceMonthly: 1_800_000,
    })
    await ownerB.page.goto(`/kos/${ownerB.kosId}`)
    await expect(ownerB.page.getByText(/1\.800\.000/).first()).toBeVisible()
    await ownerB.page.reload()
    await expect(ownerB.page.getByText(/1\.800\.000/).first()).toBeVisible()
    expectHttpErrors(problems, 403)
  } finally {
    await Promise.all([ownerA.ctx.close(), ownerB.ctx.close()])
  }
})
