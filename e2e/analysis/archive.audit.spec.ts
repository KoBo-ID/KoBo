import { hold, newOwnerWorld, newStudent, sql } from '../tests/seams'
import { expect, test } from './safe-fixtures'

test('add and remove unused room, archive historical room', async ({ browser }) => {
  const owner = await newOwnerWorld(browser, { label: 'audit-rooms', rooms: 1 })
  const student = await newStudent(browser, { label: 'audit-rooms-student' })

  try {
    const held = await hold(owner, student, owner.rooms[0].id)
    await sql(
      `UPDATE "Tenancy" SET status='ENDED',"endedAt"=now() WHERE id=$1`,
      [held.tenancyId],
    )

    const page = owner.page
    await page.goto(`/owner/kos?kos=${owner.kosId}`)
    await page.getByRole('button', { name: 'Tambah kamar' }).click()

    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Nomor / Nama Kamar').fill('AUDIT-999')
    await dialog.getByLabel('Lantai Gedung').fill('1')
    await dialog.getByLabel('Ukuran Kamar').fill('3 x 4 m')
    await dialog.getByLabel('Tipe Kamar').fill('Audit')
    await dialog.getByLabel('Tipe Kasur').fill('Single')
    await dialog.getByLabel('Harga Sewa Bulanan (Rp)').fill('1500000')
    await dialog.getByRole('button', { name: 'Simpan Kamar' }).click()

    const addedRow = page.getByRole('row').filter({ hasText: 'AUDIT-999' })
    await expect(addedRow).toBeVisible()

    const [addedRoom] = await sql<{ id: string }>(
      `SELECT id FROM "Room" WHERE "kosId"=$1 AND "roomNumber"=$2`,
      [owner.kosId, 'AUDIT-999'],
    )
    await addedRow.getByRole('button', { name: /Aksi Kamar/ }).click()
    await page.getByRole('menuitem', { name: 'Hapus kamar' }).click()
    await page.getByRole('alert').getByRole('button', { name: 'Hapus', exact: true }).click()

    await expect(addedRow).toHaveCount(0)
    expect(await sql('SELECT id FROM "Room" WHERE id=$1', [addedRoom.id])).toHaveLength(0)

    const historicRow = page
      .getByRole('row')
      .filter({ hasText: `${owner.rooms[0].roomNumber}` })
      .first()
    await historicRow.getByRole('button', { name: /Aksi Kamar/ }).click()
    await page.getByRole('menuitem', { name: 'Hapus kamar' }).click()
    await page.getByRole('alert').getByRole('button', { name: 'Hapus', exact: true }).click()

    await expect(
      page.getByText('Kamar diarsipkan. Riwayat sewa dan pembayarannya tetap tersimpan.'),
    ).toBeVisible()

    const [archivedRoom] = await sql<{ archived: boolean }>(
      `SELECT "archivedAt" IS NOT NULL AS archived FROM "Room" WHERE id=$1`,
      [owner.rooms[0].id],
    )
    expect(archivedRoom.archived).toBe(true)
    expect(await sql('SELECT id FROM "Tenancy" WHERE id=$1', [held.tenancyId])).toHaveLength(1)

    await page.reload()
    await expect(page.getByRole('row').filter({ hasText: 'AUDIT-999' })).toHaveCount(0)
  } finally {
    await owner.ctx.close()
    await student.ctx.close()
  }
})

test('archive property with rental history', async ({ browser }) => {
  const owner = await newOwnerWorld(browser, { label: 'audit-archive', rooms: 1 })
  const student = await newStudent(browser, { label: 'audit-archive-student' })

  try {
    const held = await hold(owner, student, owner.rooms[0].id)
    await sql(
      `UPDATE "Tenancy" SET status='ENDED',"endedAt"=now() WHERE id=$1`,
      [held.tenancyId],
    )

    const page = owner.page
    await page.goto(`/owner/kos?kos=${owner.kosId}`)
    await page.getByRole('button', { name: 'Aksi lainnya' }).first().click()
    await page.getByRole('menuitem', { name: 'Hapus kos' }).click()
    await page.getByRole('alert').getByRole('button', { name: 'Hapus', exact: true }).click()

    await expect(
      page.getByText('Properti kos diarsipkan. Riwayat sewa dan pembayarannya tetap tersimpan.'),
    ).toBeVisible()

    const [archivedKos] = await sql<{ archived: boolean }>(
      `SELECT "archivedAt" IS NOT NULL AS archived FROM "Kos" WHERE id=$1`,
      [owner.kosId],
    )
    expect(archivedKos.archived).toBe(true)
    expect(await sql('SELECT id FROM "Tenancy" WHERE id=$1', [held.tenancyId])).toHaveLength(1)
  } finally {
    await owner.ctx.close()
    await student.ctx.close()
  }
})
