import { addDays, todayWIB } from '@kobo/shared/domain'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { FakeWhatsApp, reminderKind, scanNotifications } from '../../src/notifications.ts'
import { drainOutbox } from '../../src/outbox.ts'
import { approveApplication, callerFor, newStudent, prisma, vacantRoom } from '../helpers.ts'

beforeEach(async () => {
  await resetDb(prisma)
  await prisma.invoice.updateMany({ data: { status: 'PAID' } })
})

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

const atWib = (date: string, hour = 10) =>
  new Date(`${date}T${String(hour).padStart(2, '0')}:00:00+07:00`)

interface ActiveInvoiceOptions {
  phone?: string | null
  contact?: boolean
  optOut?: boolean
  isDemo?: boolean
}

async function createActiveInvoice(options: ActiveInvoiceOptions = {}) {
  const student = await newStudent()
  const emergencyContactData =
    options.contact === false
      ? {}
      : {
          emergencyContactName: 'Bu Sari',
          emergencyContactRelation: 'Ibu',
          emergencyContactPhone: '081200000009',
          emergencyContactConsentAt: new Date(),
        }

  await prisma.user.update({
    where: { id: student.id },
    data: {
      phone: options.phone === undefined ? '081200000001' : options.phone,
      notifyOptOut: options.optOut ?? false,
      isDemo: options.isDemo ?? false,
      ...emergencyContactData,
    },
  })

  const room = await vacantRoom()
  const approved = await approveApplication(student.id, room.id)
  await prisma.tenancy.update({ where: { id: approved.tenancyId }, data: { status: 'ACTIVE' } })

  const setDue = (date: string) =>
    prisma.invoice.update({
      where: { id: approved.invoiceId },
      data: { dueDate: new Date(`${date}T00:00:00Z`) },
    })

  return { ...approved, userId: student.id, setDue }
}

const listLogs = (invoiceId: string) =>
  prisma.notificationLog.findMany({
    where: { invoiceId },
    orderBy: [{ kind: 'asc' }, { channel: 'asc' }],
  })

describe('reminder kinds', () => {
  it('maps days-to-due to H-7, H-3, H-1 and nothing else', () => {
    expect([8, 7, 5, 4, 3, 2, 1, 0, -1].map(reminderKind)).toEqual([
      null,
      'REMINDER_H7',
      'REMINDER_H7',
      'REMINDER_H7',
      'REMINDER_H3',
      'REMINDER_H3',
      'REMINDER_H1',
      'REMINDER_H1',
      null,
    ])
  })
})

describe('scanNotifications', () => {
  const today = todayWIB(new Date())

  it('sends an email and a WhatsApp at H-3, once, however often it scans', async () => {
    const invoice = await createActiveInvoice()
    await invoice.setDue(addDays(today, 3))
    const whatsapp = new FakeWhatsApp()

    const first = await scanNotifications(prisma, atWib(today), { whatsapp })
    await scanNotifications(prisma, atWib(today, 15), { whatsapp })

    const firstMessage = requireValue(whatsapp.sent[0], 'sent WhatsApp reminder')
    const logRows = await listLogs(invoice.invoiceId)
    const outbox = await prisma.emailOutbox.findMany({ where: { template: 'invoice-reminder' } })
    const sentSubjects: string[] = []
    await drainOutbox(prisma, {
      send: async (message) => {
        sentSubjects.push(message.subject)
      },
    })

    expect(first.sent).toBe(2)
    expect(whatsapp.sent).toHaveLength(1)
    expect(firstMessage).toMatchObject({ to: '081200000001', kind: 'REMINDER_H3' })
    expect(firstMessage.text).toContain('3 hari lagi')
    expect(logRows.map((log) => `${log.kind}/${log.channel}/${log.status}`)).toEqual([
      'REMINDER_H3/EMAIL/SENT',
      'REMINDER_H3/WHATSAPP/SENT',
    ])
    expect(outbox).toHaveLength(1)
    expect(sentSubjects.some((subject) => subject.includes('jatuh tempo 3 hari lagi'))).toBe(true)
  })

  it('advances through H-7, H-3 and H-1 as the clock moves, one send per kind', async () => {
    const invoice = await createActiveInvoice({ contact: false })
    const dueDate = addDays(today, 10)
    await invoice.setDue(dueDate)
    const whatsapp = new FakeWhatsApp()

    for (const offset of [-12, -7, -6, -3, -2, -1, 0]) {
      const scanResult = await scanNotifications(prisma, atWib(addDays(dueDate, offset)), {
        whatsapp,
      })
      const expectedCount = [-7, -3, -1].filter((milestone) => milestone <= offset).length

      expect(scanResult.failed).toBe(0)
      expect(
        await prisma.notificationLog.count({
          where: { invoiceId: invoice.invoiceId, channel: 'WHATSAPP' },
        }),
      ).toBe(expectedCount)
    }

    expect(whatsapp.sent.map((message) => message.kind)).toEqual([
      'REMINDER_H7',
      'REMINDER_H3',
      'REMINDER_H1',
    ])
  })

  it('sends at any hour, including at night, and only once', async () => {
    const invoice = await createActiveInvoice()
    await invoice.setDue(addDays(today, 1))
    const whatsapp = new FakeWhatsApp()

    await scanNotifications(prisma, atWib(today, 22), { whatsapp })
    expect(whatsapp.sent).toHaveLength(1)

    await scanNotifications(prisma, atWib(today, 9), { whatsapp })
    expect(whatsapp.sent).toHaveLength(1)
  })

  it('skips reminders for a student who opted out, a missing phone (email still goes), and demo accounts', async () => {
    const optedOut = await createActiveInvoice({ optOut: true })
    const noPhone = await createActiveInvoice({ phone: null })
    const demo = await createActiveInvoice({ isDemo: true })

    for (const invoice of [optedOut, noPhone, demo]) {
      await invoice.setDue(addDays(today, 1))
    }

    const whatsapp = new FakeWhatsApp()

    await scanNotifications(prisma, atWib(today), { whatsapp })

    const noPhoneLogs = await listLogs(noPhone.invoiceId)

    expect(await listLogs(optedOut.invoiceId)).toHaveLength(0)
    expect(noPhoneLogs.map((log) => log.channel)).toEqual(['EMAIL'])
    expect(await listLogs(demo.invoiceId)).toHaveLength(0)
    expect(whatsapp.sent).toHaveLength(0)
  })

  it('ignores a paid invoice and a pending (unpaid hold) tenancy', async () => {
    const paid = await createActiveInvoice()
    await paid.setDue(addDays(today, 1))
    await prisma.invoice.update({ where: { id: paid.invoiceId }, data: { status: 'PAID' } })
    const held = await createActiveInvoice()
    await held.setDue(addDays(today, 1))
    await prisma.tenancy.update({ where: { id: held.tenancyId }, data: { status: 'PENDING' } })

    await scanNotifications(prisma, atWib(today), { whatsapp: new FakeWhatsApp() })

    expect(await listLogs(paid.invoiceId)).toHaveLength(0)
    expect(await listLogs(held.invoiceId)).toHaveLength(0)
  })

  it('contacts the emergency contact once, a week after the due date, only with consent, with minimal wording', async () => {
    const consenting = await createActiveInvoice()
    const withoutConsent = await createActiveInvoice({ contact: false })
    const dueDate = addDays(today, -7)
    await consenting.setDue(dueDate)
    await withoutConsent.setDue(dueDate)
    const whatsapp = new FakeWhatsApp()

    await scanNotifications(prisma, atWib(addDays(dueDate, 6)), { whatsapp })
    expect(whatsapp.sent).toHaveLength(0)

    await scanNotifications(prisma, atWib(today), { whatsapp })
    await scanNotifications(prisma, atWib(today, 16), { whatsapp })

    const message = requireValue(whatsapp.sent[0], 'emergency contact message')
    const consentingLogs = await listLogs(consenting.invoiceId)

    expect(whatsapp.sent).toHaveLength(1)
    expect(message).toMatchObject({ to: '081200000009', kind: 'EMERGENCY_CONTACT' })
    expect(message.text).toContain('Bu Sari')
    expect(message.text).not.toMatch(/Rp|\d{3}\.\d{3}/)
    expect(await listLogs(withoutConsent.invoiceId)).toHaveLength(0)
    expect(consentingLogs.map((log) => log.recipient)).toEqual(['KONTAK_DARURAT'])
  })

  it('marks a failed WhatsApp send FAILED and does not retry it every scan', async () => {
    const invoice = await createActiveInvoice({ contact: false })
    await invoice.setDue(addDays(today, 1))
    const whatsapp = new FakeWhatsApp()
    whatsapp.failWith = new Error('gateway 500')

    const scanResult = await scanNotifications(prisma, atWib(today), { whatsapp })
    const logRows = await listLogs(invoice.invoiceId)
    const whatsappLog = requireValue(
      logRows.find((log) => log.channel === 'WHATSAPP'),
      'WhatsApp failure log',
    )

    expect(scanResult.failed).toBe(1)
    expect(whatsappLog).toMatchObject({ status: 'FAILED', reason: 'gateway 500' })

    whatsapp.failWith = null
    await scanNotifications(prisma, atWib(today, 14), { whatsapp })
    expect(whatsapp.sent).toHaveLength(0)
  })

  it('shows the owner their kos log and no other owner', async () => {
    const invoice = await createActiveInvoice()
    await invoice.setDue(addDays(today, 1))
    await scanNotifications(prisma, atWib(today), { whatsapp: new FakeWhatsApp() })
    const kos = await prisma.kos.findUniqueOrThrow({
      where: { id: invoice.room.kosId },
      include: { owner: true },
    })

    const rows = await callerFor(kos.owner.userId).owner.tenant.notifications({ kosId: kos.id })
    const notificationKeys = rows.map((row) => `${row.kind}/${row.channel}`)
    const stranger = await prisma.ownerProfile.findFirstOrThrow({
      where: { id: { not: kos.ownerId } },
    })

    expect(notificationKeys.sort()).toEqual(['REMINDER_H1/EMAIL', 'REMINDER_H1/WHATSAPP'])
    expect(rows[0]).toMatchObject({ roomNumber: invoice.room.roomNumber, recipient: 'PENYEWA' })
    await expect(
      callerFor(stranger.userId).owner.tenant.notifications({ kosId: kos.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})
