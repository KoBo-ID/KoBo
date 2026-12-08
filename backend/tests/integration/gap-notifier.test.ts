import { addDays, todayWIB } from '@kobo/shared/domain'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { FakeWhatsApp, scanNotifications } from '../../src/notifications.ts'
import { approveApplication, callerFor, newStudent, prisma, vacantRoom } from '../helpers.ts'

beforeEach(async () => {
  await resetDb(prisma)
  await prisma.invoice.updateMany({ data: { status: 'PAID' } })
})

function todayDate(): string {
  return todayWIB(new Date())
}

function buildWibDate(date: string, time: string): Date {
  return new Date(`${date}T${time}+07:00`)
}

async function createActiveInvoice(options: { hasContact?: boolean } = {}) {
  const student = await newStudent()
  const emergencyContact =
    options.hasContact === false
      ? {}
      : {
          emergencyContactName: 'Bu Sari',
          emergencyContactRelation: 'Ibu',
          emergencyContactPhone: '081200000009',
          emergencyContactConsentAt: new Date(),
        }
  await prisma.user.update({
    where: { id: student.id },
    data: { phone: '081200000001', ...emergencyContact },
  })

  const booking = await approveApplication(student.id, (await vacantRoom()).id)
  await prisma.tenancy.update({
    where: { id: booking.tenancyId },
    data: { status: 'ACTIVE', expiresAt: null },
  })
  const setDue = (date: string) =>
    prisma.invoice.update({
      where: { id: booking.invoiceId },
      data: { dueDate: new Date(`${date}T00:00:00Z`) },
    })

  return { ...booking, userId: student.id, setDue }
}

function listNotificationLogs(invoiceId: string) {
  return prisma.notificationLog.findMany({
    where: { invoiceId },
    orderBy: [{ kind: 'asc' }, { channel: 'asc' }],
  })
}

function getEmergencyMessages(whatsapp: FakeWhatsApp) {
  return whatsapp.sent.filter((message) => message.kind === 'EMERGENCY_CONTACT')
}

describe('the emergency contact', () => {
  it('is reached exactly once, from day 7 at any hour', async () => {
    const invoiceFixture = await createActiveInvoice()
    const due = addDays(todayDate(), -7)
    await invoiceFixture.setDue(due)
    const whatsapp = new FakeWhatsApp()

    await scanNotifications(prisma, buildWibDate(todayDate(), '03:00:00'), { whatsapp })
    expect(getEmergencyMessages(whatsapp)).toHaveLength(1)
    expect(getEmergencyMessages(whatsapp)[0]).toMatchObject({ to: '081200000009' })

    await scanNotifications(prisma, buildWibDate(addDays(todayDate(), 1), '10:00:00'), {
      whatsapp,
    })
    await scanNotifications(prisma, buildWibDate(addDays(todayDate(), 2), '10:00:00'), {
      whatsapp,
    })

    expect(getEmergencyMessages(whatsapp)).toHaveLength(1)
    const notificationLogs = await listNotificationLogs(invoiceFixture.invoiceId)
    expect(notificationLogs.filter((log) => log.recipient === 'KONTAK_DARURAT')).toHaveLength(1)
  })

  it('is never reached after the student withdrew consent', async () => {
    const invoiceFixture = await createActiveInvoice()
    await invoiceFixture.setDue(addDays(todayDate(), -7))
    await callerFor(invoiceFixture.userId).auth.clearEmergencyContact()
    const whatsapp = new FakeWhatsApp()

    await scanNotifications(prisma, buildWibDate(todayDate(), '08:00:00'), { whatsapp })
    await scanNotifications(prisma, buildWibDate(addDays(todayDate(), 1), '10:00:00'), {
      whatsapp,
    })

    expect(getEmergencyMessages(whatsapp)).toHaveLength(0)
    const notificationLogs = await listNotificationLogs(invoiceFixture.invoiceId)
    expect(notificationLogs.filter((log) => log.recipient === 'KONTAK_DARURAT')).toHaveLength(0)
  })
})

describe('reminders stop when the student opts out or the tenancy ends', () => {
  it('sends H-7, then nothing at H-3 and H-1 after opt-out through auth.setNotifyOptOut', async () => {
    const invoiceFixture = await createActiveInvoice({ hasContact: false })
    const due = addDays(todayDate(), 10)
    await invoiceFixture.setDue(due)
    const whatsapp = new FakeWhatsApp()

    await scanNotifications(prisma, buildWibDate(addDays(due, -7), '10:00:00'), { whatsapp })
    expect(whatsapp.sent.map((message) => message.kind)).toEqual(['REMINDER_H7'])

    await callerFor(invoiceFixture.userId).auth.setNotifyOptOut({ optOut: true })
    await scanNotifications(prisma, buildWibDate(addDays(due, -3), '10:00:00'), { whatsapp })
    await scanNotifications(prisma, buildWibDate(addDays(due, -1), '10:00:00'), { whatsapp })

    expect(whatsapp.sent.map((message) => message.kind)).toEqual(['REMINDER_H7'])
    const notificationLogs = await listNotificationLogs(invoiceFixture.invoiceId)
    expect(notificationLogs.map((log) => log.kind)).not.toContain('REMINDER_H3')
  })

  it('sends nothing for an invoice of an ENDED tenancy', async () => {
    const invoiceFixture = await createActiveInvoice({ hasContact: false })
    const due = addDays(todayDate(), 10)
    await invoiceFixture.setDue(due)
    const whatsapp = new FakeWhatsApp()
    await scanNotifications(prisma, buildWibDate(addDays(due, -7), '10:00:00'), { whatsapp })
    const sentBefore = whatsapp.sent.length
    const outboxBefore = await prisma.emailOutbox.count({
      where: { template: 'invoice-reminder' },
    })

    await prisma.tenancy.update({
      where: { id: invoiceFixture.tenancyId },
      data: { status: 'ENDED', endedAt: new Date() },
    })
    await scanNotifications(prisma, buildWibDate(addDays(due, -3), '10:00:00'), { whatsapp })
    await scanNotifications(prisma, buildWibDate(addDays(due, -1), '10:00:00'), { whatsapp })

    expect(whatsapp.sent).toHaveLength(sentBefore)
    expect(await prisma.emailOutbox.count({ where: { template: 'invoice-reminder' } })).toBe(
      outboxBefore,
    )
  })
})

describe('two scans at once', () => {
  it('log, message and email every reminder exactly once', async () => {
    const invoiceFixture = await createActiveInvoice({ hasContact: false })
    await invoiceFixture.setDue(addDays(todayDate(), 1))
    const whatsapp = new FakeWhatsApp()

    await Promise.all([
      scanNotifications(prisma, buildWibDate(todayDate(), '10:00:00'), { whatsapp }),
      scanNotifications(prisma, buildWibDate(todayDate(), '10:00:00'), { whatsapp }),
    ])

    const notificationLogs = await listNotificationLogs(invoiceFixture.invoiceId)
    expect(notificationLogs.map((log) => `${log.kind}/${log.channel}`)).toEqual([
      'REMINDER_H1/EMAIL',
      'REMINDER_H1/WHATSAPP',
    ])
    expect(whatsapp.sent).toHaveLength(1)
    expect(await prisma.emailOutbox.count({ where: { template: 'invoice-reminder' } })).toBe(1)
  })
})
