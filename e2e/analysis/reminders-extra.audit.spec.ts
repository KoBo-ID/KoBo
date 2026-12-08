import { hold, hook, newOwnerWorld, newStudent, sql, tick } from '../tests/seams'
import { expect, test } from './safe-fixtures'

test('quiet hours, reminder outbox and consented emergency contact', async ({ browser }) => {
  const owner = await newOwnerWorld(browser, { label: 'notify-complete-owner', rooms: 2 })
  const consentedStudent = await newStudent(browser, { label: 'notify-complete-yes' })
  const unconsentedStudent = await newStudent(browser, { label: 'notify-complete-no' })

  try {
    const consentedHold = await hold(owner, consentedStudent, owner.rooms[0].id)
    const unconsentedHold = await hold(owner, unconsentedStudent, owner.rooms[1].id)
    const tenancyIds = [consentedHold.tenancyId, unconsentedHold.tenancyId]
    const invoiceIds = [consentedHold.invoiceId, unconsentedHold.invoiceId]

    await sql(`UPDATE "Tenancy" SET status='ACTIVE' WHERE id=ANY($1)`, [tenancyIds])
    await sql(
      `UPDATE "Invoice" SET "dueDate"=(now() AT TIME ZONE 'Asia/Jakarta')::date+30 WHERE id=ANY($1)`,
      [invoiceIds],
    )
    await sql(
      `UPDATE "User" SET phone=$2,"emergencyContactName"=$3,"emergencyContactPhone"=$4,"emergencyContactConsentAt"=now() WHERE id=$1`,
      [consentedStudent.userId, '081200000031', 'Kontak Uji', '081200000032'],
    )
    await sql(
      `UPDATE "User" SET "emergencyContactName"=$2,"emergencyContactPhone"=$3,"emergencyContactConsentAt"=NULL WHERE id=$1`,
      [unconsentedStudent.userId, 'Kontak Tanpa Izin', '081200000033'],
    )

    const [{ todayWib }] = await sql<{ todayWib: string }>(
      `SELECT to_char((now() AT TIME ZONE 'Asia/Jakarta')::date,'YYYY-MM-DD') AS "todayWib"`,
    )
    const quietResult = (await tick(
      owner.ctx,
      'notify',
      new Date(`${todayWib}T22:00:00+07:00`),
    )) as { skippedQuietHours: boolean }
    expect(quietResult.skippedQuietHours).toBe(true)

    await sql(
      `UPDATE "Invoice" SET "dueDate"=(now() AT TIME ZONE 'Asia/Jakarta')::date+1 WHERE id=$1`,
      [consentedHold.invoiceId],
    )
    await tick(owner.ctx, 'notify', new Date(`${todayWib}T10:00:00+07:00`))
    const emails = await sql<{ payload: { url?: string } }>(
      `SELECT payload FROM "EmailOutbox" WHERE "to"=$1 AND template='invoice-reminder'`,
      [consentedStudent.email],
    )
    expect(emails).toHaveLength(1)
    expect(emails[0].payload.url).toContain('/my-kos')

    await sql(
      `UPDATE "Invoice" SET "dueDate"=(now() AT TIME ZONE 'Asia/Jakarta')::date-7 WHERE id=ANY($1)`,
      [invoiceIds],
    )
    await tick(owner.ctx, 'notify', new Date(`${todayWib}T11:00:00+07:00`))
    await tick(owner.ctx, 'notify', new Date(`${todayWib}T12:00:00+07:00`))
    const logs = await sql<{ invoiceId: string; kind: string }>(
      `SELECT "invoiceId",kind FROM "NotificationLog" WHERE "invoiceId"=ANY($1) AND kind='EMERGENCY_CONTACT'`,
      [invoiceIds],
    )
    expect(logs).toEqual([{ invoiceId: consentedHold.invoiceId, kind: 'EMERGENCY_CONTACT' }])

    const messages = await hook<{ to: string; kind: string; text: string }[]>(
      owner.ctx,
      'whatsapp',
      {},
    )
    const emergencyMessages = messages.filter(
      (message) => message.to === '081200000032' && message.kind === 'EMERGENCY_CONTACT',
    )
    expect(emergencyMessages.length).toBeGreaterThanOrEqual(1)
    expect(emergencyMessages.at(-1)?.text).toContain('BERHENTI')
    expect(emergencyMessages.at(-1)?.text).not.toMatch(/Rp\s*\d/)
  } finally {
    await owner.ctx.close()
    await consentedStudent.ctx.close()
    await unconsentedStudent.ctx.close()
  }
})
