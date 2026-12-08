import { hold, newOwnerWorld, newStudent, sql, trpcRaw } from '../tests/seams'
import { expect, test } from './safe-fixtures'

const MAX_ROOMS_PER_KOS = 40
const ADDITIONAL_KOS_COUNT = 4
const ROOM_PRICE_MONTHLY = 1_500_000

test('room edit survives reload', async ({ browser }) => {
  const owner = await newOwnerWorld(browser, { label: 'audit-edit-room', rooms: 1 })

  try {
    const ownerPage = owner.page
    await ownerPage.goto(`/owner/kos?kos=${owner.kosId}`)
    await ownerPage.getByRole('button', { name: /Aksi Kamar/ }).first().click()
    await ownerPage.getByRole('menuitem', { name: 'Edit kamar' }).click()
    await ownerPage.getByLabel('Tipe Kamar').fill('Audit Persisten')
    await ownerPage.getByRole('button', { name: 'Simpan Perubahan' }).click()
    await expect(ownerPage.getByRole('row').filter({ hasText: 'Audit Persisten' })).toBeVisible()

    await ownerPage.reload()
    await expect(ownerPage.getByRole('row').filter({ hasText: 'Audit Persisten' })).toBeVisible()
  } finally {
    await owner.ctx.close()
  }
})

test('active tenancy blocks deletion; unused property can be deleted', async ({ browser }) => {
  const owner = await newOwnerWorld(browser, { label: 'audit-delete-busy', rooms: 1 })
  const student = await newStudent(browser, { label: 'audit-delete-student' })
  const unused = await newOwnerWorld(browser, { label: 'audit-delete-unused', rooms: 1 })

  try {
    await hold(owner, student, owner.rooms[0].id)
    const blockedDelete = await trpcRaw(owner.ctx, 'owner.kos.delete', { kosId: owner.kosId })
    expect(blockedDelete.code).toBe('CONFLICT')
    expect(await sql('SELECT id FROM "Kos" WHERE id=$1', [owner.kosId])).toHaveLength(1)

    const unusedPage = unused.page
    await unusedPage.goto(`/owner/kos?kos=${unused.kosId}`)
    await unusedPage.getByRole('button', { name: 'Aksi lainnya' }).first().click()
    await unusedPage.getByRole('menuitem', { name: 'Hapus kos' }).click()
    await unusedPage.getByRole('alert').getByRole('button', { name: 'Hapus', exact: true }).click()
    await expect(unusedPage.getByText('Properti kos telah dihapus.')).toBeVisible()
    expect(await sql('SELECT id FROM "Kos" WHERE id=$1', [unused.kosId])).toHaveLength(0)
  } finally {
    await owner.ctx.close()
    await student.ctx.close()
    await unused.ctx.close()
  }
})

test('owner and room limits enforced against isolated fixtures', async ({ browser }) => {
  const owner = await newOwnerWorld(browser, {
    label: 'audit-limits',
    rooms: MAX_ROOMS_PER_KOS,
  })

  try {
    const roomResult = await trpcRaw(owner.ctx, 'owner.room.create', {
      kosId: owner.kosId,
      roomNumber: 'AUDIT-X',
      floor: 1,
      type: 'Audit',
      size: '3x4',
      bedType: 'Single',
      priceMonthly: ROOM_PRICE_MONTHLY,
    })
    expect(roomResult.code).toBe('CONFLICT')
    expect(roomResult.message).toContain('40')

    const baseKosInput = {
      gender: 'CAMPUR',
      address: 'Jl. Audit No. 1',
      district: 'Kebayoran Baru',
      city: 'Jakarta Selatan',
      lat: -6.2,
      lng: 106.8,
      electricityType: 'INCLUDED',
      privateAmenities: [],
      sharedAmenities: [],
      studentDiscountAmount: 0,
      initialRooms: { count: 1, priceMonthly: ROOM_PRICE_MONTHLY },
    }
    const [{ ownerId }] = await sql<{ ownerId: string }>(
      `SELECT "ownerId" FROM "Kos" WHERE id=$1`,
      [owner.kosId],
    )

    for (let i = 0; i < ADDITIONAL_KOS_COUNT; i++) {
      const other = await newOwnerWorld(browser, {
        label: `audit-limit-extra-${i}`,
        rooms: 1,
      })
      await sql(`UPDATE "Kos" SET "ownerId"=$1 WHERE id=$2`, [ownerId, other.kosId])
      await other.ctx.close()
    }

    const tooMany = await trpcRaw(owner.ctx, 'owner.kos.create', {
      ...baseKosInput,
      name: 'Audit Limit Extra',
    })
    expect(tooMany.code).toBe('CONFLICT')
    expect(tooMany.message).toContain('5')
  } finally {
    await owner.ctx.close()
  }
})
