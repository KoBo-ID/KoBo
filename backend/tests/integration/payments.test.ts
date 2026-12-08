import { addDays, addMonths, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { renderEmail } from '../../src/emailTemplates.ts'
import {
  approveApplication,
  callerFor,
  cash,
  createPendingMockPayment,
  DEMO_STUDENT_ID,
  lapseAttempts,
  postXenditWebhook,
  prisma,
  sessionWebhook,
  settleMock,
  TEST_BUSINESS_ID,
  TEST_CALLBACK_TOKEN,
  vacantRoom,
} from '../helpers.ts'

beforeEach(() => resetDb(prisma))

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

async function catchTrpcError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

const getStartDate = () => addDays(todayWIB(new Date()), 3)

async function bookWithMock(userId = DEMO_STUDENT_ID, months = 4) {
  const room = await vacantRoom()
  const approved = await approveApplication(userId, room.id, {
    startDate: getStartDate(),
    durationMonths: months,
  })
  const payment = await createPendingMockPayment(approved.invoiceId)

  return { room, approved, payment }
}

async function bookWithXendit(userId = DEMO_STUDENT_ID, months = 4) {
  const room = await vacantRoom()
  const approved = await approveApplication(userId, room.id, {
    startDate: getStartDate(),
    durationMonths: months,
  })

  const payment = await prisma.payment.create({
    data: {
      invoiceId: approved.invoiceId,
      provider: 'XENDIT',
      status: 'PENDING',
      amount: approved.invoice.amount,
      providerSessionId: `ps_${approved.invoiceId}`,
      providerBusinessId: TEST_BUSINESS_ID,
    },
  })

  return { room, approved, payment }
}

const listAuditRows = () =>
  prisma.paymentWebhookEvent.findMany({ orderBy: { createdAt: 'asc' } })

describe('POST /api/webhooks/xendit', () => {
  it('rejects a missing or wrong callback token with 401, changes nothing and records nothing', async () => {
    const { payment } = await bookWithXendit()
    const body = sessionWebhook('completed', payment)

    expect((await postXenditWebhook(body, { token: null })).status).toBe(401)
    expect((await postXenditWebhook(body, { token: 'wrong' })).status).toBe(401)
    expect((await postXenditWebhook(body, { token: `${TEST_CALLBACK_TOKEN}x` })).status).toBe(401)

    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('PENDING')
    expect(await listAuditRows()).toHaveLength(0)
  })

  it('rejects invalid JSON and a known event missing required fields with 400', async () => {
    const { payment } = await bookWithXendit()
    const body = sessionWebhook('completed', payment)
    delete (body.data as Record<string, unknown>).reference_id

    expect((await postXenditWebhook('not json')).status).toBe(400)
    expect((await postXenditWebhook({ nope: 1 })).status).toBe(400)
    expect((await postXenditWebhook(body)).status).toBe(400)

    expect(await listAuditRows()).toHaveLength(0)
  })

  it('audits an unknown event and answers 200', async () => {
    const response = await postXenditWebhook({ event: 'something.else', data: { a: 1 } })

    expect(response.status).toBe(200)
    expect(await listAuditRows()).toMatchObject([
      { result: 'IGNORED', reason: 'UNKNOWN_EVENT', eventType: 'something.else' },
    ])
  })

  it('activates the booking: payment, invoice 1, tenancy, room, remaining invoices, one email and one audit row', async () => {
    const { room, approved, payment } = await bookWithXendit(DEMO_STUDENT_ID, 4)

    const response = await postXenditWebhook(sessionWebhook('completed', payment))

    expect(response.status).toBe(200)
    const paidPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })
    expect(paidPayment).toMatchObject({ status: 'PAID', providerPaymentId: `py_${payment.id}` })
    expect(paidPayment.paidAt).not.toBeNull()
    const tenancy = await prisma.tenancy.findUniqueOrThrow({
      where: { id: approved.tenancyId },
      include: { invoices: { orderBy: { dueDate: 'asc' } } },
    })
    expect(tenancy.status).toBe('ACTIVE')
    expect(tenancy.expiresAt).toBeNull()
    expect(
      (await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).occupancy,
    ).toBe('OCCUPIED')
    expect(tenancy.invoices.map((invoice) => invoice.status)).toEqual([
      'PAID',
      'UNPAID',
      'UNPAID',
      'UNPAID',
    ])
    const expectedDueDates = [0, 1, 2, 3].map((monthOffset) =>
      addMonths(getStartDate(), monthOffset),
    )
    expect(
      tenancy.invoices.map((invoice) => invoice.dueDate.toISOString().slice(0, 10)),
    ).toEqual(expectedDueDates)
    expect(tenancy.invoices[0].amount).toBe(approved.invoice.amount)
    const subsequentInvoices = tenancy.invoices.slice(1)
    expect(subsequentInvoices.every((invoice) => invoice.amount === room.priceMonthly)).toBe(true)

    const emails = await prisma.emailOutbox.findMany({ where: { template: 'payment-received' } })
    expect(emails).toHaveLength(1)
    expect(emails[0].to).toBe('dimas.pratama@kobo.test')
    expect(
      (emails[0].payload as { url: string }).url,
    ).toMatch(new RegExp(`/kuitansi/${paidPayment.receiptNo}$`))

    const audit = await listAuditRows()
    expect(audit).toMatchObject([
      {
        result: 'APPLIED',
        reason: 'SETTLED',
        paymentId: payment.id,
        eventType: 'payment_session.completed',
      },
    ])
    expect(JSON.stringify(audit[0].metadata)).not.toContain(TEST_CALLBACK_TOKEN)
  })

  it('answers 200 and audits REJECTED for a wrong business, amount, currency or session, changing nothing', async () => {
    const { payment } = await bookWithXendit()
    const bodies = [
      sessionWebhook('completed', payment, {
        businessId: 'other_biz',
        updated: '2026-10-14T03:01:00.000Z',
      }),
      sessionWebhook('completed', payment, {
        data: { amount: payment.amount + 1 },
        updated: '2026-10-14T03:02:00.000Z',
      }),
      sessionWebhook('completed', payment, { data: { currency: 'USD' } }),
      sessionWebhook('completed', payment, { data: { payment_session_id: 'ps_other' } }),
    ]

    for (const body of bodies) {
      expect((await postXenditWebhook(body)).status).toBe(200)
    }

    const audits = await listAuditRows()
    expect(audits.map((row) => row.result)).toEqual([
      'REJECTED',
      'REJECTED',
      'REJECTED',
      'REJECTED',
    ])
    expect(
      await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }),
    ).toMatchObject({ status: 'PENDING', providerPaymentId: null })
  })

  it('answers 200 and audits IGNORED/UNMATCHED for an unknown reference', async () => {
    const body = sessionWebhook('completed', {
      id: 'ghost',
      amount: 1000,
      providerSessionId: 'ps_ghost',
    })

    const response = await postXenditWebhook(body)

    expect(response.status).toBe(200)
    expect(await listAuditRows()).toMatchObject([
      { result: 'IGNORED', reason: 'UNMATCHED', paymentId: null },
    ])
  })

  it('delivered twice or concurrently credits once and keeps one audit row', async () => {
    const { approved, payment } = await bookWithXendit(DEMO_STUDENT_ID, 3)
    const body = sessionWebhook('completed', payment)

    expect((await postXenditWebhook(body)).status).toBe(200)
    expect((await postXenditWebhook(body)).status).toBe(200)
    await Promise.all([postXenditWebhook(body), postXenditWebhook(body), postXenditWebhook(body)])

    expect(
      await prisma.payment.count({
        where: { status: 'PAID', invoice: { tenancyId: approved.tenancyId } },
      }),
    ).toBe(1)
    expect(await prisma.invoice.count({ where: { tenancyId: approved.tenancyId } })).toBe(3)
    expect(await prisma.emailOutbox.count({ where: { template: 'payment-received' } })).toBe(1)
    expect(await listAuditRows()).toHaveLength(1)
  })

  it('treats a newer update of an already-paid session as a duplicate, not a second credit', async () => {
    const { approved, payment } = await bookWithXendit()

    await postXenditWebhook(sessionWebhook('completed', payment))
    await postXenditWebhook(
      sessionWebhook('completed', payment, { updated: '2026-10-14T04:00:00.000Z' }),
    )

    const audits = await listAuditRows()
    expect(audits.map((row) => row.reason)).toEqual(['SETTLED', 'DUPLICATE'])
    expect(
      await prisma.payment.count({
        where: { status: 'PAID', invoice: { tenancyId: approved.tenancyId } },
      }),
    ).toBe(1)
  })

  it('expires the attempt on payment_session.expired and leaves the invoice payable', async () => {
    const { approved, payment } = await bookWithXendit()

    const response = await postXenditWebhook(sessionWebhook('expired', payment))

    expect(response.status).toBe(200)
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('EXPIRED')
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: approved.invoiceId } })).status,
    ).toBe('UNPAID')
  })

  it('queues a refund for a late completed event after the owner recorded the invoice manually', async () => {
    const { room, payment } = await bookWithXendit()
    const ownerUserId = (await prisma.ownerProfile.findFirstOrThrow({
      where: { kos: { some: { id: room.kosId } } },
    })).userId
    await lapseAttempts(payment.invoiceId)
    await callerFor(ownerUserId).payment.recordManual(await cash(room.kosId, payment.invoiceId))

    const response = await postXenditWebhook(sessionWebhook('completed', payment))

    expect(response.status).toBe(200)
    expect(
      await prisma.paymentRefund.findUniqueOrThrow({ where: { paymentId: payment.id } }),
    ).toMatchObject({ status: 'PENDING', reason: 'INVOICE_ALREADY_PAID' })
    expect((await listAuditRows()).at(-1)).toMatchObject({
      result: 'APPLIED',
      reason: 'INVOICE_ALREADY_PAID',
    })
  })

  it('returns 500 without recording the fingerprint on a transient failure, so the retry is processed', async () => {
    const { payment } = await bookWithXendit()
    const body = sessionWebhook('completed', payment)
    const spy = vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(
      new Error('connection reset'),
    )

    expect((await postXenditWebhook(body)).status).toBe(500)
    spy.mockRestore()
    expect(await listAuditRows()).toHaveLength(0)

    expect((await postXenditWebhook(body)).status).toBe(200)
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('PAID')
  })

  it('acknowledges unknown refund events with 200', async () => {
    const body = {
      event: 'refund.succeeded',
      business_id: TEST_BUSINESS_ID,
      created: '2026-10-14T03:00:00.000Z',
      data: {
        id: 'rfd-1',
        reference_id: 'refund_x',
        payment_request_id: 'pr_x',
        amount: 1000,
        currency: 'IDR',
        status: 'SUCCEEDED',
        failure_code: null,
        updated: '2026-10-14T03:00:00.000Z',
      },
    }

    const response = await postXenditWebhook(body)

    expect(response.status).toBe(200)
    expect(await listAuditRows()).toMatchObject([
      { result: 'IGNORED', eventType: 'refund.succeeded' },
    ])
  })
})

describe('payment.simulate', () => {
  it("cannot simulate someone else's payment", async () => {
    const { payment } = await bookWithMock(DEMO_STUDENT_ID)

    const error = await catchTrpcError(
      callerFor('user-student-5', { isDemo: true }).payment.simulate({ paymentId: payment.id }),
    )

    expect(['FORBIDDEN', 'NOT_FOUND']).toContain(error?.code)
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('PENDING')
  })

  it("pays the caller's own PENDING payment through the webhook handler", async () => {
    const { approved, payment } = await bookWithMock(DEMO_STUDENT_ID)

    const result = await callerFor(DEMO_STUDENT_ID, { isDemo: true }).payment.simulate({
      paymentId: payment.id,
    })

    expect(result).toMatchObject({ status: 'PAID' })
    expect(
      (await prisma.tenancy.findUniqueOrThrow({ where: { id: approved.tenancyId } })).status,
    ).toBe('ACTIVE')
    expect(await prisma.emailOutbox.count({ where: { template: 'payment-received' } })).toBe(1)

    const replayError = await catchTrpcError(
      callerFor(DEMO_STUDENT_ID, { isDemo: true }).payment.simulate({ paymentId: payment.id }),
    )
    expect(replayError?.code).toBe('NOT_FOUND')
    expect(
      await prisma.payment.count({
        where: { status: 'PAID', invoice: { tenancyId: approved.tenancyId } },
      }),
    ).toBe(1)
  })

  it('refuses a non-demo caller outright', async () => {
    const { payment } = await bookWithMock(DEMO_STUDENT_ID)

    const error = await catchTrpcError(
      callerFor(DEMO_STUDENT_ID).payment.simulate({ paymentId: payment.id }),
    )

    expect(error?.code).toBe('FORBIDDEN')
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('PENDING')
  })

  it('refuses a MANUAL payment', async () => {
    const { payment } = await bookWithMock(DEMO_STUDENT_ID)
    await prisma.payment.update({ where: { id: payment.id }, data: { provider: 'MANUAL' } })

    const error = await catchTrpcError(
      callerFor(DEMO_STUDENT_ID, { isDemo: true }).payment.simulate({ paymentId: payment.id }),
    )

    expect(error?.code).toBe('NOT_FOUND')
  })
})

describe('payment.recordManual', () => {
  const getOwnerUserId = async (kosId: string) =>
    (await prisma.ownerProfile.findFirstOrThrow({
      where: { kos: { some: { id: kosId } } },
    })).userId

  it('lets the kos owner mark invoice 1 paid, which activates the tenancy like the webhook', async () => {
    const { room, approved, payment } = await bookWithMock(DEMO_STUDENT_ID, 3)
    const invoice = await prisma.invoice.findFirstOrThrow({
      where: { tenancyId: approved.tenancyId },
    })
    await lapseAttempts(invoice.id)

    const result = await callerFor(await getOwnerUserId(room.kosId)).payment.recordManual(
      await cash(room.kosId, invoice.id),
    )

    expect(result.receiptNumber).toBeGreaterThan(0)
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).status,
    ).toBe('PAID')
    const payments = await prisma.payment.findMany({ where: { invoiceId: invoice.id } })
    expect(
      payments.filter(
        (paymentRow) => paymentRow.status === 'PAID' && paymentRow.provider === 'MANUAL',
      ),
    ).toHaveLength(1)
    expect(payments.filter((paymentRow) => paymentRow.status === 'PENDING')).toHaveLength(0)
    expect(
      (await prisma.tenancy.findUniqueOrThrow({ where: { id: approved.tenancyId } })).status,
    ).toBe('ACTIVE')
    expect(await prisma.invoice.count({ where: { tenancyId: approved.tenancyId } })).toBe(3)
    expect(
      (await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).occupancy,
    ).toBe('OCCUPIED')

    expect((await settleMock(payment.id)).outcome).toBe('REFUND_QUEUED')
    expect(
      await prisma.payment.count({ where: { status: 'PAID', invoiceId: invoice.id } }),
    ).toBe(1)
  })

  it('marks a later invoice paid without touching the tenancy', async () => {
    const { room, approved, payment } = await bookWithMock(DEMO_STUDENT_ID, 3)
    await settleMock(payment.id)
    const nextInvoice = await prisma.invoice.findFirstOrThrow({
      where: { tenancyId: approved.tenancyId, status: 'UNPAID' },
      orderBy: { dueDate: 'asc' },
    })
    await lapseAttempts(nextInvoice.id)

    await callerFor(await getOwnerUserId(room.kosId)).payment.recordManual(
      await cash(room.kosId, nextInvoice.id),
    )

    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: nextInvoice.id } })).status,
    ).toBe('PAID')
    expect(await prisma.emailOutbox.count({ where: { template: 'payment-received' } })).toBe(1)
  })

  it('rejects the owner of another kos and non-owners', async () => {
    const { room, approved } = await bookWithMock(DEMO_STUDENT_ID)
    const invoice = await prisma.invoice.findFirstOrThrow({
      where: { tenancyId: approved.tenancyId },
    })
    const otherKos = await prisma.kos.findFirstOrThrow({
      where: { ownerId: { not: room.kos.ownerId } },
    })
    const otherOwnerId = await getOwnerUserId(otherKos.id)

    const wrongKosError = await catchTrpcError(
      callerFor(otherOwnerId).payment.recordManual(await cash(otherKos.id, invoice.id)),
    )
    const foreignOwnerError = await catchTrpcError(
      callerFor(otherOwnerId).payment.recordManual(await cash(room.kosId, invoice.id)),
    )
    const studentError = await catchTrpcError(
      callerFor(DEMO_STUDENT_ID).payment.recordManual(await cash(room.kosId, invoice.id)),
    )

    expect(wrongKosError?.code).toBe('NOT_FOUND')
    expect(foreignOwnerError?.code).toBe('FORBIDDEN')
    expect(studentError?.code).toBe('FORBIDDEN')
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).status,
    ).toBe('UNPAID')
  })

  it('does not double-pay when called twice (also concurrently)', async () => {
    const { room, approved } = await bookWithMock(DEMO_STUDENT_ID)
    const invoice = await prisma.invoice.findFirstOrThrow({
      where: { tenancyId: approved.tenancyId },
    })
    const owner = callerFor(await getOwnerUserId(room.kosId))
    await lapseAttempts(invoice.id)
    const input = await cash(room.kosId, invoice.id)

    const results = await Promise.all([
      catchTrpcError(owner.payment.recordManual(input)),
      catchTrpcError(owner.payment.recordManual(input)),
    ])

    expect(results.filter((error) => error === null)).toHaveLength(1)
    expect(results.find((error) => error)?.code).toBe('CONFLICT')
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id, status: 'PAID' } }),
    ).toBe(1)
    expect(await prisma.emailOutbox.count({ where: { template: 'payment-received' } })).toBe(1)
  })

  it('queues manual-specific owner email copy that does not claim KoBo verification or payout disclaimer', async () => {
    const { room, approved } = await bookWithMock(DEMO_STUDENT_ID, 2)
    const invoice = await prisma.invoice.findFirstOrThrow({
      where: { tenancyId: approved.tenancyId },
    })
    await lapseAttempts(invoice.id)

    await callerFor(await getOwnerUserId(room.kosId)).payment.recordManual(
      await cash(room.kosId, invoice.id),
    )

    const ownerMail = await prisma.emailOutbox.findFirstOrThrow({
      where: { template: 'payment-received-owner' },
    })
    const rendered = requireValue(
      renderEmail('payment-received-owner', ownerMail.payload),
      'rendered owner email',
    )
    expect(rendered.subject).toContain('dicatat manual')
    expect(rendered.text).toContain('manual')
    expect(rendered.text).not.toContain('sudah terverifikasi oleh KoBo')
    expect(rendered.text).not.toContain('pencairan dana')
  })
})
