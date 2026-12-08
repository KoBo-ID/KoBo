import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { renderEmail } from '../../src/emailTemplates.ts'
import { FakeWhatsApp, scanNotifications } from '../../src/notifications.ts'
import { drainOutbox, type EmailMessage } from '../../src/outbox.ts'
import { callerFor, cash, DEMO_STUDENT_ID, newStudent, prisma } from '../helpers.ts'
import { makeKos, newOwner } from './gap-helpers.ts'

beforeEach(async () => {
  await resetDb(prisma)
  await prisma.emailOutbox.deleteMany()
})

async function captureTrpcError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error) {
    return error as TRPCError
  }
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }
  return value
}

async function makeRealKosWithRooms(count = 1) {
  const rooms = Array.from({ length: count }, (_, index) => ({
    n: `20${index + 1}`,
    type: 'Standar',
    price: 1_800_000,
  }))
  const kosFixture = await makeKos(rooms, { applicationFee: 25_000, studentDiscountAmount: 0 })
  const ownerUser = await prisma.user.findUniqueOrThrow({ where: { id: kosFixture.ownerUserId } })

  return { ...kosFixture, ownerCaller: callerFor(kosFixture.ownerUserId), ownerUser }
}

describe('application.decide reason, note, contact filter, and sibling auto-reject', () => {
  it('rejects reason or note on APPROVE with BAD_REQUEST', async () => {
    const kosFixture = await makeRealKosWithRooms(1)
    const student = await newStudent()
    const application = await callerFor(student.id).application.create({
      roomId: kosFixture.room('201').id,
      startDate: addDays(todayWIB(new Date()), 5),
      durationMonths: 6,
    })

    const withReason = await captureTrpcError(
      kosFixture.ownerCaller.application.decide({
        kosId: kosFixture.kos.id,
        applicationId: application.id,
        decision: 'APPROVE',
        reason: 'LAINNYA',
      }),
    )
    const withNote = await captureTrpcError(
      kosFixture.ownerCaller.application.decide({
        kosId: kosFixture.kos.id,
        applicationId: application.id,
        decision: 'APPROVE',
        note: 'Selamat datang',
      }),
    )
    const storedApplication = await prisma.rentalApplication.findUniqueOrThrow({
      where: { id: application.id },
    })

    expect(withReason?.code).toBe('BAD_REQUEST')
    expect(withNote?.code).toBe('BAD_REQUEST')
    expect(storedApplication.status).toBe('PENDING')
  })

  it('rejects contact details (phone, email, wa.me) and over-long notes with BAD_REQUEST', async () => {
    const kosFixture = await makeRealKosWithRooms(1)
    const student = await newStudent()
    const application = await callerFor(student.id).application.create({
      roomId: kosFixture.room('201').id,
      startDate: addDays(todayWIB(new Date()), 5),
      durationMonths: 6,
    })
    const invalidNotes = [
      'Hubungi saya di 081234567890 ya',
      'Email ke pemilik@example.com saja',
      'Chat lewat wa.me/628123456789',
      'a'.repeat(201),
    ]

    for (const badNote of invalidNotes) {
      const decisionError = await captureTrpcError(
        kosFixture.ownerCaller.application.decide({
          kosId: kosFixture.kos.id,
          applicationId: application.id,
          decision: 'REJECT',
          reason: 'LAINNYA',
          note: badNote,
        }),
      )
      expect(decisionError?.code, badNote).toBe('BAD_REQUEST')
    }

    const storedApplication = await prisma.rentalApplication.findUniqueOrThrow({
      where: { id: application.id },
    })
    expect(storedApplication.status).toBe('PENDING')
  })

  it('persists manual rejection reason and note, exposes them in application.mine, and sets MEMILIH_PENGAJU_LAIN on auto-rejected siblings', async () => {
    const kosFixture = await makeRealKosWithRooms(2)
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    const thirdStudent = await newStudent()
    const startDate = addDays(todayWIB(new Date()), 5)

    const firstApplication = await callerFor(firstStudent.id).application.create({
      roomId: kosFixture.room('201').id,
      startDate,
      durationMonths: 6,
    })
    await kosFixture.ownerCaller.application.decide({
      kosId: kosFixture.kos.id,
      applicationId: firstApplication.id,
      decision: 'REJECT',
      reason: 'TANGGAL_TIDAK_COCOK',
      note: 'Kamar baru kosong mulai bulan depan.',
    })
    const firstStudentApps = await callerFor(firstStudent.id).application.mine()
    const firstMine = requireValue(
      firstStudentApps.find((item) => item.id === firstApplication.id),
      'first rejected application',
    )

    expect(firstMine).toMatchObject({
      status: 'REJECTED',
      decisionReason: 'TANGGAL_TIDAK_COCOK',
      decisionNote: 'Kamar baru kosong mulai bulan depan.',
    })

    const secondApplication = await callerFor(secondStudent.id).application.create({
      roomId: kosFixture.room('202').id,
      startDate,
      durationMonths: 6,
    })
    const thirdApplication = await callerFor(thirdStudent.id).application.create({
      roomId: kosFixture.room('202').id,
      startDate,
      durationMonths: 6,
    })
    await kosFixture.ownerCaller.application.decide({
      kosId: kosFixture.kos.id,
      applicationId: secondApplication.id,
      decision: 'APPROVE',
    })
    const thirdStudentApps = await callerFor(thirdStudent.id).application.mine()
    const thirdMine = requireValue(
      thirdStudentApps.find((item) => item.id === thirdApplication.id),
      'auto-rejected sibling application',
    )

    expect(thirdMine).toMatchObject({
      status: 'REJECTED',
      decisionReason: 'MEMILIH_PENGAJU_LAIN',
      decisionNote: null,
    })
  })
})

describe('application outbox notifications and demo exclusion', () => {
  it('enqueues owner, approved student, and rejected student notifications exactly once with typed payloads that render cleanly', async () => {
    const kosFixture = await makeRealKosWithRooms(2)
    const startDate = addDays(todayWIB(new Date()), 7)
    const winner = await newStudent()
    const sibling = await newStudent()
    const manualRejectee = await newStudent()

    const winningApplication = await callerFor(winner.id).application.create({
      roomId: kosFixture.room('201').id,
      startDate,
      durationMonths: 6,
    })
    const ownerRows = await prisma.emailOutbox.findMany({ where: { template: 'application-new' } })
    const firstOwnerRow = requireValue(ownerRows[0], 'owner outbox row')

    expect(ownerRows).toHaveLength(1)
    expect(firstOwnerRow.to).toBe(kosFixture.ownerUser.email)
    expect(firstOwnerRow.payload).toMatchObject({
      ownerName: kosFixture.ownerUser.name,
      studentName: winner.name,
      kosName: kosFixture.kos.name,
      roomNumber: '201',
      startDate,
      durationMonths: 6,
    })
    expect(String((firstOwnerRow.payload as Record<string, unknown>).dashboardUrl)).toContain(
      `/owner/dashboard?kos=${kosFixture.kos.id}`,
    )

    await callerFor(sibling.id).application.create({
      roomId: kosFixture.room('201').id,
      startDate,
      durationMonths: 6,
    })
    const rejectedApplication = await callerFor(manualRejectee.id).application.create({
      roomId: kosFixture.room('202').id,
      startDate,
      durationMonths: 3,
    })
    expect(await prisma.emailOutbox.count({ where: { template: 'application-new' } })).toBe(3)

    await kosFixture.ownerCaller.application.decide({
      kosId: kosFixture.kos.id,
      applicationId: winningApplication.id,
      decision: 'APPROVE',
    })
    const approvedRows = await prisma.emailOutbox.findMany({
      where: { template: 'application-approved' },
    })
    const approvedRow = requireValue(approvedRows[0], 'approved outbox row')

    expect(approvedRows).toHaveLength(1)
    expect(approvedRow.to).toBe(winner.email)
    expect(approvedRow.payload).toMatchObject({
      studentName: winner.name,
      kosName: kosFixture.kos.name,
      roomNumber: '201',
      amount: 1_825_000,
    })
    expect(String((approvedRow.payload as Record<string, unknown>).myKosUrl)).toMatch(/\/my-kos$/)
    expect(typeof (approvedRow.payload as Record<string, unknown>).holdExpiresAt).toBe('string')

    await kosFixture.ownerCaller.application.decide({
      kosId: kosFixture.kos.id,
      applicationId: rejectedApplication.id,
      decision: 'REJECT',
      reason: 'KAMAR_TIDAK_TERSEDIA',
      note: 'Sedang renovasi minggu ini.',
    })
    const rejectedRows = await prisma.emailOutbox.findMany({
      where: { template: 'application-rejected' },
      orderBy: { createdAt: 'asc' },
    })

    expect(rejectedRows).toHaveLength(2)
    const siblingMail = requireValue(
      rejectedRows.find((row) => row.to === sibling.email),
      'sibling rejection email',
    )
    expect(siblingMail.payload).toMatchObject({
      studentName: sibling.name,
      kosName: kosFixture.kos.name,
      roomNumber: '201',
      reasonText: 'Pemilik menerima pengajuan lain untuk kamar ini.',
    })
    expect((siblingMail.payload as Record<string, unknown>).note).toBeUndefined()

    const rejectedMail = requireValue(
      rejectedRows.find((row) => row.to === manualRejectee.email),
      'manual rejection email',
    )
    expect(rejectedMail.payload).toMatchObject({
      studentName: manualRejectee.name,
      kosName: kosFixture.kos.name,
      roomNumber: '202',
      reasonText: 'Kamar ini tidak tersedia untuk tanggal yang Anda ajukan.',
      note: 'Sedang renovasi minggu ini.',
    })

    const sent: EmailMessage[] = []
    const drained = await drainOutbox(
      prisma,
      { send: async (message) => void sent.push(message) },
      { batchSize: 20 },
    )
    const winnerEmail = requireValue(
      sent.find((message) => message.to === winner.email),
      'sent winner email',
    )
    const manualRejectEmail = requireValue(
      sent.find((message) => message.to === manualRejectee.email),
      'sent rejection email',
    )

    expect(drained).toEqual({ claimed: 6, sent: 6, failed: 0 })
    expect(winnerEmail.text).toContain('Rp 1.825.000')
    expect(manualRejectEmail.text).toContain('Sedang renovasi minggu ini.')
    expect(manualRejectEmail.text).toContain('Tidak ada biaya yang ditagihkan')
    expect(manualRejectEmail.text).not.toContain('..')
  })

  it('sends no emails for demo students or demo-owned kos', async () => {
    const kosFixture = await makeRealKosWithRooms(1)
    const startDate = addDays(todayWIB(new Date()), 5)

    const demoStudentApplication = await callerFor(DEMO_STUDENT_ID, {
      isDemo: true,
    }).application.create({
      roomId: kosFixture.room('201').id,
      startDate,
      durationMonths: 3,
    })
    await kosFixture.ownerCaller.application.decide({
      kosId: kosFixture.kos.id,
      applicationId: demoStudentApplication.id,
      decision: 'APPROVE',
    })
    expect(await prisma.emailOutbox.count()).toBe(0)

    const demoOwner = await newOwner()
    await prisma.user.update({ where: { id: demoOwner.userId }, data: { isDemo: true } })
    const demoKos = await prisma.kos.create({
      data: {
        slug: `demo-notif-${Date.now()}`,
        name: 'Kos Demo Notif',
        gender: 'CAMPUR',
        address: 'Jl. Demo',
        district: 'Kemanggisan',
        city: 'Jakarta',
        lat: -6.2,
        lng: 106.8,
        electricityType: 'INCLUDED',
        ownerId: demoOwner.ownerId,
        rooms: {
          create: [
            {
              roomNumber: 'D1',
              floor: 1,
              type: 'Standar',
              size: '3x3',
              bedType: 'Single',
              priceMonthly: 1_500_000,
            },
          ],
        },
      },
      include: { rooms: true },
    })
    const demoRoom = requireValue(demoKos.rooms[0], 'demo room')
    const realStudent = await newStudent()
    const demoKosApplication = await callerFor(realStudent.id).application.create({
      roomId: demoRoom.id,
      startDate,
      durationMonths: 3,
    })
    await demoOwner.c.application.decide({
      kosId: demoKos.id,
      applicationId: demoKosApplication.id,
      decision: 'REJECT',
      reason: 'LAINNYA',
    })

    expect(await prisma.emailOutbox.count()).toBe(0)
  })
})

describe('hold-expiring worker and Indonesian reminder date formatting', () => {
  it('fires hold-expiring once inside the 6h window, skips demo users, and never fires outside the window, after payment, or after expiry', async () => {
    await prisma.invoice.updateMany({ data: { status: 'PAID' } })
    await prisma.tenancy.updateMany({ where: { status: 'PENDING' }, data: { status: 'ENDED' } })

    const kosFixture = await makeRealKosWithRooms(4)
    const startDate = addDays(todayWIB(new Date()), 5)
    const now = new Date('2026-11-25T10:00:00.000Z')

    const makeHold = async (
      roomNumber: string,
      expiresAt: Date,
      options: { isDemo?: boolean; shouldPay?: boolean } = {},
    ) => {
      const student = await newStudent()
      if (options.isDemo) {
        await prisma.user.update({ where: { id: student.id }, data: { isDemo: true } })
      }
      const application = await callerFor(student.id, {
        isDemo: options.isDemo,
      }).application.create({
        roomId: kosFixture.room(roomNumber).id,
        startDate,
        durationMonths: 3,
      })
      const decision = await kosFixture.ownerCaller.application.decide({
        kosId: kosFixture.kos.id,
        applicationId: application.id,
        decision: 'APPROVE',
      })
      const tenancyId = requireValue(decision.tenancyId, 'approved tenancy id')
      const invoice = await prisma.invoice.findFirstOrThrow({ where: { tenancyId } })
      await prisma.tenancy.update({ where: { id: tenancyId }, data: { expiresAt } })
      if (options.shouldPay) {
        await kosFixture.ownerCaller.payment.recordManual(await cash(kosFixture.kos.id, invoice.id))
      }

      return { student, tenancyId, invoiceId: invoice.id }
    }

    const inside = await makeHold('201', new Date(now.getTime() + 5 * 3600_000))
    const tooEarly = await makeHold('202', new Date(now.getTime() + 7 * 3600_000))
    const expired = await makeHold('203', new Date(now.getTime() - 60_000))
    const paid = await makeHold('204', new Date(now.getTime() + 4 * 3600_000), { shouldPay: true })
    await prisma.emailOutbox.deleteMany()

    const firstScan = await scanNotifications(prisma, now, { whatsapp: new FakeWhatsApp() })
    expect(firstScan.sent).toBe(1)

    const firstHoldRows = await prisma.emailOutbox.findMany({
      where: { template: 'hold-expiring' },
    })
    const firstHoldRow = requireValue(firstHoldRows[0], 'hold-expiring outbox row')
    expect(firstHoldRows).toHaveLength(1)
    expect(firstHoldRow.to).toBe(inside.student.email)
    expect(firstHoldRow.payload).toMatchObject({
      studentName: inside.student.name,
      kosName: kosFixture.kos.name,
      roomNumber: '201',
      amount: 1_825_000,
    })

    const log = await prisma.notificationLog.findFirstOrThrow({
      where: { invoiceId: inside.invoiceId, kind: 'hold-expiring' },
    })
    expect(log).toMatchObject({
      kind: 'hold-expiring',
      channel: 'EMAIL',
      recipient: 'PENYEWA',
      status: 'SENT',
    })

    const secondScan = await scanNotifications(prisma, new Date(now.getTime() + 3600_000), {
      whatsapp: new FakeWhatsApp(),
    })
    expect(secondScan.sent).toBe(1)

    const allRows = await prisma.emailOutbox.findMany({ where: { template: 'hold-expiring' } })
    const recipientEmails = allRows.map((row) => row.to)
    const sortedRecipients = [...recipientEmails].sort()
    const expectedRecipients = [inside.student.email, tooEarly.student.email].sort()
    expect(sortedRecipients).toEqual(expectedRecipients)
    expect(await prisma.notificationLog.count({ where: { invoiceId: expired.invoiceId } })).toBe(0)
    expect(await prisma.notificationLog.count({ where: { invoiceId: paid.invoiceId } })).toBe(0)

    const sent: EmailMessage[] = []
    const drained = await drainOutbox(
      prisma,
      { send: async (message) => void sent.push(message) },
      { batchSize: 10 },
    )
    const firstSent = requireValue(sent[0], 'first sent email')
    expect(drained.failed).toBe(0)
    expect(firstSent.text).toContain('25 November 2026 pukul 22.00 WIB')
  })

  it('formats invoice-reminder dueDate as "26 November 2026" instead of raw ISO', () => {
    const rendered = renderEmail('invoice-reminder', {
      name: 'Dimas',
      kosName: 'Kost Melati',
      roomNumber: '101',
      amount: 1_800_000,
      dueDate: '2026-11-26',
      days: 2,
      url: 'https://kobo.rent/my-kos',
    })

    expect(rendered).not.toBeNull()
    const email = requireValue(rendered, 'rendered invoice-reminder email')
    expect(email.text).toContain('26 November 2026')
    expect(email.text).not.toContain('2026-11-26')
    expect(email.html).toContain('26 November 2026')
    expect(email.html).not.toContain('2026-11-26')
  })

  it('payment-received email uses "Pembayaran terverifikasi" and never implies KoBo holds funds', () => {
    const rendered = renderEmail('payment-received', {
      name: 'Dimas',
      url: 'https://kobo.rent/kuitansi/12',
    })

    expect(rendered).not.toBeNull()
    const email = requireValue(rendered, 'rendered payment-received email')
    expect(email.subject).toBe('Pembayaran terverifikasi - KoBo')
    expect(email.text).toContain('terverifikasi')
    expect(email.text).not.toContain('kami terima')
    expect(email.html).not.toContain('kami terima')
  })
})
