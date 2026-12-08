import type { BrowserContext } from '@playwright/test'

import { expect, test } from './fixtures'
import {
  apply,
  approve,
  hook,
  newOwnerWorld,
  newStudent,
  sql,
  tick,
  trpcGet,
  watch,
} from './seams'

async function closeAll(...contexts: (BrowserContext | undefined)[]) {
  await Promise.all(contexts.map((context) => context?.close().catch(() => undefined)))
}

const expectNoProblems = (problems: string[]) =>
  expect(problems.filter((problem) => !problem.includes('401'))).toEqual([])

test(
  'a student saves an emergency contact with consent, keeps it after a reload, and can withdraw it',
  async ({ browser, problems }) => {
    const student = await newStudent(browser, { label: 'ec-student' })
    watch(student.page, problems)

    try {
      const { page } = student
      await page.goto('/profile/kontak-darurat')
      const card = page.getByTestId('emergency-contact-card')
      await card.getByRole('button', { name: 'Isi kontak darurat' }).click()
      await card.getByLabel('Nama', { exact: true }).fill('Ibu Sari')
      await card.getByLabel('Hubungan').fill('Ibu')
      await card.getByLabel('Nomor WhatsApp').fill('0812 3456 7890')
      await card.getByRole('button', { name: 'Simpan' }).click()
      await expect(card.getByText('Centang persetujuan')).toBeVisible()
      await card.getByLabel(/Saya sudah memberi tahu orang ini/).check()
      await card.getByRole('button', { name: 'Simpan' }).click()
      await expect(card).toContainText('Ibu Sari')

      await page.reload()
      await expect(page.getByTestId('emergency-contact-card')).toContainText('0812 3456 7890')
      const [row] = await sql<{ consent: Date | null }>(
        'SELECT "emergencyContactConsentAt" AS consent FROM "User" WHERE id = $1',
        [student.userId],
      )
      expect(row.consent).not.toBeNull()

      await page
        .getByTestId('emergency-contact-card')
        .getByRole('button', { name: /Hapus dan cabut izin/ })
        .click()
      await expect(
        page.getByTestId('emergency-contact-card').getByRole('button', { name: 'Isi kontak darurat' }),
      ).toBeVisible()
      const [cleared] = await sql<{ name: string | null; consent: Date | null }>(
        'SELECT "emergencyContactName" AS name, "emergencyContactConsentAt" AS consent FROM "User" WHERE id = $1',
        [student.userId],
      )
      expect([cleared.name, cleared.consent]).toEqual([null, null])
      expectNoProblems(problems)
    } finally {
      await closeAll(student.ctx)
    }
  },
)

test(
  'the owner opens the tenant profile: phone and emergency contact appear only after approval',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'tp-owner', rooms: 1 })
    const student = await newStudent(browser, { label: 'tp-student', campus: true })
    watch(owner.page, problems)

    try {
      await sql(
        `UPDATE "User" SET phone = '081200000011', "emergencyContactName" = 'Pak Budi', "emergencyContactRelation" = 'Ayah', "emergencyContactPhone" = '081200000012', "emergencyContactConsentAt" = now() WHERE id = $1`,
        [student.userId],
      )
      const applicationId = await apply(student, owner.rooms[0].id)
      await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
      await owner.page.getByRole('button', { name: /^Lihat profil Penguji E2E/ }).click()
      const dialog = owner.page.getByTestId('tenant-profile')
      await expect(dialog).toContainText('Mahasiswa terverifikasi')
      await expect(dialog).toContainText('Terbuka setelah disetujui')
      await expect(dialog).not.toContainText('081200000011')
      await expect(dialog).not.toContainText('Pak Budi')
      await owner.page.keyboard.press('Escape')
      await expect(owner.page.getByTestId('tenant-profile')).toHaveCount(0)

      await approve(owner, owner.kosId, applicationId)
      const [view] = await sql<{ count: string }>(
        'SELECT count(*)::text AS count FROM "TenantProfileView" WHERE "tenantUserId" = $1',
        [student.userId],
      )
      expect(Number(view.count)).toBe(1)
      const profileInput = encodeURIComponent(
        JSON.stringify({ kosId: owner.kosId, applicationId }),
      )
      const approvedProfile = await trpcGet<{
        phone: string | null
        emergencyContact: { name: string } | null
        accepted: boolean
      }>(owner.ctx, `owner.tenant.tenantProfile?input=${profileInput}`)
      expect(approvedProfile).toMatchObject({
        accepted: true,
        phone: '081200000011',
        emergencyContact: { name: 'Pak Budi' },
      })
    } finally {
      await closeAll(owner.ctx, student.ctx)
    }
  },
)

test(
  'the reminder worker sends H-1 once, tells the owner, and never touches a student who opted out',
  async ({ browser, problems }) => {
    const owner = await newOwnerWorld(browser, { label: 'nt-owner', rooms: 2 })
    const student = await newStudent(browser, { label: 'nt-student' })
    const quietStudent = await newStudent(browser, { label: 'nt-quiet' })
    watch(owner.page, problems)

    try {
      const entries: { invoiceId: string; tenancyId: string }[] = []
      const pairs = [
        [student, owner.rooms[0]],
        [quietStudent, owner.rooms[1]],
      ] as const

      for (const [tenant, room] of pairs) {
        const suffix = tenant === student ? '21' : '22'
        await sql(`UPDATE "User" SET phone = '0812000000${suffix}' WHERE id = $1`, [tenant.userId])
        const applicationId = await apply(tenant, room.id)
        await approve(owner, owner.kosId, applicationId)
        const [tenancyRow] = await sql<{ tenancyId: string }>(
          'SELECT "tenancyId" FROM "RentalApplication" WHERE id = $1',
          [applicationId],
        )
        await sql(`UPDATE "Tenancy" SET status = 'ACTIVE' WHERE id = $1`, [tenancyRow.tenancyId])
        const [invoiceRow] = await sql<{ id: string }>(
          `UPDATE "Invoice" SET "dueDate" = (now() AT TIME ZONE 'Asia/Jakarta')::date + 1 WHERE "tenancyId" = $1 RETURNING id`,
          [tenancyRow.tenancyId],
        )
        entries.push({ invoiceId: invoiceRow.id, tenancyId: tenancyRow.tenancyId })
      }
      await sql('UPDATE "User" SET "notifyOptOut" = true WHERE id = $1', [quietStudent.userId])

      const [{ today }] = await sql<{ today: string }>(
        `SELECT to_char((now() AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM-DD') AS today`,
      )
      const notifyTime = new Date(`${today}T10:00:00+07:00`)
      await tick(owner.ctx, 'notify', notifyTime)
      await tick(owner.ctx, 'notify', new Date(notifyTime.getTime() + 3_600_000))

      const invoiceIds = entries.map((entry) => entry.invoiceId)
      const logs = await sql<{ invoiceId: string; kind: string; channel: string }>(
        'SELECT "invoiceId", kind, channel FROM "NotificationLog" WHERE "invoiceId" = ANY($1) ORDER BY channel',
        [invoiceIds],
      )
      expect(logs.map((logEntry) => `${logEntry.kind}/${logEntry.channel}`)).toEqual([
        'REMINDER_H1/EMAIL',
        'REMINDER_H1/WHATSAPP',
      ])
      expect(new Set(logs.map((logEntry) => logEntry.invoiceId))).toEqual(
        new Set([entries[0].invoiceId]),
      )
      const sent = await hook<{ to: string; kind: string }[]>(owner.ctx, 'whatsapp', {})
      expect(sent.filter((message) => message.to === '081200000021')).toHaveLength(1)

      await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
      const remindersLog = owner.page.getByTestId('reminders-log')
      await expect(owner.page.getByRole('heading', { name: /Pengingat yang dikirim/ })).toBeVisible()
      await remindersLog.getByText('Lihat riwayat pengingat').click()
      await expect(remindersLog).toContainText('Pengingat 1 hari lewat WhatsApp')
      await expect(remindersLog).toContainText('Terkirim')
    } finally {
      await closeAll(owner.ctx, student.ctx, quietStudent.ctx)
    }
  },
)
