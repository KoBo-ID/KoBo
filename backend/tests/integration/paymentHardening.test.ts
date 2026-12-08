import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { resetDemo } from '../../src/demoReset.ts'
import { paymentEnv } from '../../src/env.ts'
import type { PaymentProvider, PaymentSessionSnapshot } from '../../src/payment/provider.ts'
import { sweepStalePayments } from '../../src/payment/reconcile.ts'
import { drainPaymentRefunds, requeueRefund } from '../../src/payment/refunds.ts'
import { PaymentService } from '../../src/payment/service.ts'
import { applyPaymentEventTx } from '../../src/payment/settlement.ts'
import { XenditError } from '../../src/payment/xendit.ts'
import {
  app,
  approveApplication,
  callerFor,
  DEMO_STUDENT_ID,
  newStudent,
  postXenditWebhook,
  prisma,
  sessionWebhook,
  TEST_BUSINESS_ID,
  TEST_CALLBACK_TOKEN,
  vacantRoom,
} from '../helpers.ts'

beforeEach(() => resetDb(prisma))

const SETTLEMENT_OPTIONS = {
  provider: 'XENDIT' as const,
  expectedBusinessId: TEST_BUSINESS_ID,
}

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

async function createPaymentFixture(userId?: string, overrides: Record<string, unknown> = {}) {
  const studentId = userId ?? (await newStudent()).id
  const room = await vacantRoom()
  const approved = await approveApplication(studentId, room.id)

  const payment = await prisma.payment.create({
    data: {
      invoiceId: approved.invoiceId,
      provider: 'XENDIT',
      status: 'PENDING',
      amount: approved.invoice.amount,
      providerSessionId: `ps_${approved.invoiceId}`,
      providerBusinessId: TEST_BUSINESS_ID,
      providerPaymentRequestId: `pr_${approved.invoiceId}`,
      checkoutUrl: 'https://checkout.xendit.co/web/x',
      expiresAt: new Date(Date.now() + 20 * 60_000),
      ...overrides,
    },
  })

  return { studentId, ...approved, payment }
}

const buildCompletedEvent = (
  payment: { id: string; amount: number; providerSessionId: string | null },
  occurredAt: Date,
) => ({
  kind: 'SESSION_COMPLETED' as const,
  referenceId: payment.id,
  providerBusinessId: TEST_BUSINESS_ID,
  amount: payment.amount,
  currency: 'IDR' as const,
  occurredAt,
  providerSessionId: requireValue(payment.providerSessionId, 'providerSessionId'),
  providerPaymentRequestId: `pr_${payment.id}`,
  providerPaymentId: `py_${payment.id}`,
})

const createRefundRow = (paymentId: string, amount: number) =>
  prisma.paymentRefund.create({
    data: { paymentId, referenceId: `refund_${paymentId}`, amount, reason: 'HOLD_EXPIRED' },
  })

describe('refund rows and cascading deletes', () => {
  it('demo reset completes when the demo student has a refund row, and removes it with its payment', async () => {
    const { payment, tenancyId } = await createPaymentFixture(DEMO_STUDENT_ID)
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'REFUND_PENDING' } })
    await createRefundRow(payment.id, payment.amount)

    await resetDemo(prisma, new Date())

    expect(await prisma.tenancy.findUnique({ where: { id: tenancyId } })).toBeNull()
    expect(await prisma.paymentRefund.count()).toBe(0)
  })

  it('archives (never deletes) a kos or room that holds refund history, and keeps every financial row', async () => {
    const { room, payment, tenancyId } = await createPaymentFixture()
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'REFUNDED' } })
    await createRefundRow(payment.id, payment.amount)
    await prisma.tenancy.update({ where: { id: tenancyId }, data: { status: 'ENDED' } })
    await prisma.tenancy.updateMany({
      where: { room: { kosId: room.kosId }, status: { in: ['ACTIVE', 'PENDING'] } },
      data: { status: 'ENDED' },
    })
    await prisma.rentalApplication.updateMany({
      where: { room: { kosId: room.kosId }, status: 'PENDING' },
      data: { status: 'REJECTED' },
    })
    const ownerProfile = await prisma.ownerProfile.findFirstOrThrow({
      where: { kos: { some: { id: room.kosId } } },
    })
    await prisma.user.update({ where: { id: ownerProfile.userId }, data: { isDemo: false } })
    const owner = callerFor(ownerProfile.userId)

    const roomResult = await owner.owner.room.delete({ kosId: room.kosId, roomId: room.id })
    const kosResult = await owner.owner.kos.delete({ kosId: room.kosId })

    expect(roomResult).toEqual({ id: room.id, archived: true })
    expect(kosResult).toEqual({ id: room.kosId, archived: true })
    expect(await prisma.paymentRefund.count({ where: { paymentId: payment.id } })).toBe(1)
    expect(await prisma.payment.count({ where: { id: payment.id } })).toBe(1)
  })

  it('simulate refuses a lapsed demo attempt instead of queuing a refund', async () => {
    const { payment, studentId } = await createPaymentFixture(DEMO_STUDENT_ID, {
      provider: 'MOCK',
      checkoutUrl: null,
      expiresAt: new Date(Date.now() - 1000),
    })

    const error = await catchTrpcError(
      callerFor(DEMO_STUDENT_ID, { isDemo: true }).payment.simulate({ paymentId: payment.id }),
    )

    expect(studentId).toBe(DEMO_STUDENT_ID)
    expect(error?.code).toBe('NOT_FOUND')
    expect(await prisma.paymentRefund.count()).toBe(0)
  })
})

describe('webhook route hardening', () => {
  it('rejects an oversized body with 413 before authentication and without touching the database', async () => {
    const oversizedBody = JSON.stringify({ event: 'x', data: { pad: 'a'.repeat(70 * 1024) } })

    const response = await app.request('/api/webhooks/xendit', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-callback-token': 'nope' },
      body: oversizedBody,
    })

    expect(response.status).toBe(413)
    expect(await prisma.paymentWebhookEvent.count()).toBe(0)
  })

  it('settles a completed event that only carries latest_payment_request_id and records it in webhook metadata', async () => {
    const { payment, tenancyId } = await createPaymentFixture()
    const body = sessionWebhook('completed', payment)
    const bodyData = body.data as Record<string, unknown>
    delete bodyData.payment_request_id
    bodyData.latest_payment_request_id = 'pr_latest'

    const response = await postXenditWebhook(body)

    expect(response.status).toBe(200)
    expect(
      (await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })).status,
    ).toBe('ACTIVE')
    expect(
      (await prisma.payment.findUniqueOrThrow({
        where: { id: payment.id },
      })).providerPaymentRequestId,
    ).toBe('pr_latest')
    const audit = await prisma.paymentWebhookEvent.findFirstOrThrow({
      where: { paymentId: payment.id },
    })
    expect((audit.metadata as Record<string, unknown>).paymentRequestId).toBe('pr_latest')
  })

  it('deduplicates a webhook without created/updated deterministically and keeps metadata.providerUpdatedAt null', async () => {
    const { payment } = await createPaymentFixture()
    const body = sessionWebhook('completed', payment)
    delete (body as Record<string, unknown>).created
    delete (body.data as Record<string, unknown>).updated

    const firstResponse = await postXenditWebhook(body)
    await new Promise((resolve) => setTimeout(resolve, 15))
    const secondResponse = await postXenditWebhook(body)

    expect(firstResponse.status).toBe(200)
    expect(secondResponse.status).toBe(200)
    const rows = await prisma.paymentWebhookEvent.findMany()
    expect(rows).toHaveLength(1)
    expect((rows[0].metadata as Record<string, unknown>).providerUpdatedAt).toBeNull()
  })

  it('accepts a refund webhook carrying business_id on data when envelope business_id is absent', async () => {
    const { payment } = await createPaymentFixture(undefined, {
      status: 'REFUND_PENDING',
      providerPaymentId: 'py_x',
    })
    await createRefundRow(payment.id, payment.amount)
    const callback = {
      event: 'refund.succeeded',
      created: '2026-10-14T05:00:00.000Z',
      data: {
        id: 'rfd-data-biz',
        business_id: TEST_BUSINESS_ID,
        reference_id: `refund_${payment.id}`,
        payment_request_id: payment.providerPaymentRequestId,
        amount: payment.amount,
        currency: 'IDR',
        status: 'SUCCEEDED',
        failure_code: null,
        updated: '2026-10-14T05:00:00.000Z',
      },
    }

    const response = await postXenditWebhook(callback)

    expect(response.status).toBe(200)
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('REFUNDED')
  })

  it('audits (200) a completed event it cannot verify, instead of a 400 that Xendit would drop after retries', async () => {
    const { payment } = await createPaymentFixture()
    const noAmount = sessionWebhook('completed', payment)
    delete (noAmount.data as Record<string, unknown>).amount
    delete (noAmount.data as Record<string, unknown>).currency
    const noIds = sessionWebhook('completed', payment, { updated: '2026-10-14T04:00:00.000Z' })
    delete (noIds.data as Record<string, unknown>).payment_id

    const firstResponse = await postXenditWebhook(noAmount)
    const secondResponse = await postXenditWebhook(noIds)

    expect(firstResponse.status).toBe(200)
    expect(secondResponse.status).toBe(200)
    const events = await prisma.paymentWebhookEvent.findMany({ orderBy: { createdAt: 'asc' } })
    expect(events.map((event) => event.reason)).toEqual(['MISSING_AMOUNT', 'MISSING_PAYMENT_IDS'])
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('PENDING')
  })
})

describe('a payment completed before the hold ended', () => {
  it('is honoured when the callback is processed just after the hold, unless the room was offered to someone else', async () => {
    const fixture = await createPaymentFixture()
    await prisma.tenancy.update({
      where: { id: fixture.tenancyId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })

    const result = await applyPaymentEventTx(
      prisma,
      SETTLEMENT_OPTIONS,
      buildCompletedEvent(fixture.payment, new Date(Date.now() - 5000)),
    )

    expect(result.outcome).toBe('SETTLED')
    expect(
      (await prisma.tenancy.findUniqueOrThrow({ where: { id: fixture.tenancyId } })).status,
    ).toBe('ACTIVE')
  })

  it('is refunded when it completed after the hold ended', async () => {
    const fixture = await createPaymentFixture()
    await prisma.tenancy.update({
      where: { id: fixture.tenancyId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    })

    const result = await applyPaymentEventTx(
      prisma,
      SETTLEMENT_OPTIONS,
      buildCompletedEvent(fixture.payment, new Date()),
    )

    expect(result.outcome).toBe('REFUND_QUEUED')
  })

  it('is refunded when a live waitlist offer reserved the room in the meantime', async () => {
    const fixture = await createPaymentFixture()
    await prisma.tenancy.update({
      where: { id: fixture.tenancyId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    const waiter = await newStudent()
    await prisma.waitlistEntry.create({
      data: {
        userId: waiter.id,
        kosId: fixture.room.kosId,
        status: 'OFFERED',
        offeredRoomId: fixture.room.id,
        offerExpiresAt: new Date(Date.now() + 3600_000),
      },
    })

    const result = await applyPaymentEventTx(
      prisma,
      SETTLEMENT_OPTIONS,
      buildCompletedEvent(fixture.payment, new Date(Date.now() - 5000)),
    )

    expect(result.outcome).toBe('REFUND_QUEUED')
  })
})

describe('refund edge cases', () => {
  const createRefundService = (createRefund: PaymentProvider['createRefund']) =>
    new PaymentService({
      defaultProvider: {
        kind: 'XENDIT',
        createCheckout: vi.fn(),
        getSession: vi.fn(),
        createRefund,
      },
    })

  it('treats REFUND_AMOUNT_EXCEEDED on resubmission as already refunding, not a failed refund', async () => {
    const { payment } = await createPaymentFixture(undefined, {
      status: 'REFUND_PENDING',
      providerPaymentId: 'py_x',
    })
    await createRefundRow(payment.id, payment.amount)
    const createRefund = vi.fn().mockRejectedValue(
      new XenditError('CREATE_REFUND', 400, 'REFUND_AMOUNT_EXCEEDED', false, false, 'x'),
    )

    const result = await drainPaymentRefunds(prisma, createRefundService(createRefund))

    expect(result).toMatchObject({ submitted: 1, failed: 0 })
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('REFUND_PENDING')
  })

  it('still matches a late callback for the ORIGINAL reference after an operator re-queue', async () => {
    const { payment } = await createPaymentFixture(undefined, {
      status: 'REFUND_FAILED',
      providerPaymentId: 'py_x',
    })
    const refund = await prisma.paymentRefund.create({
      data: {
        paymentId: payment.id,
        referenceId: `refund_${payment.id}`,
        amount: payment.amount,
        reason: 'HOLD_EXPIRED',
        status: 'FAILED',
        lastError: 'INSUFFICIENT_BALANCE',
      },
    })
    await requeueRefund(prisma, refund.id, { confirmNotRefunded: true })
    const callback = {
      event: 'refund.succeeded',
      business_id: TEST_BUSINESS_ID,
      created: '2026-10-14T05:00:00.000Z',
      data: {
        id: 'rfd-original',
        reference_id: `refund_${payment.id}`,
        payment_request_id: payment.providerPaymentRequestId,
        amount: payment.amount,
        currency: 'IDR',
        status: 'SUCCEEDED',
        failure_code: null,
        updated: '2026-10-14T05:00:00.000Z',
      },
    }

    const response = await postXenditWebhook(callback)

    expect(response.status).toBe(200)
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('REFUNDED')
  })
})

describe('sweepStalePayments', () => {
  const buildSessionSnapshot = (
    payment: { id: string; amount: number; providerSessionId: string | null },
    overrides: Partial<PaymentSessionSnapshot> = {},
  ): PaymentSessionSnapshot => ({
    state: 'COMPLETED',
    referenceId: payment.id,
    providerSessionId: requireValue(payment.providerSessionId, 'providerSessionId'),
    providerPaymentRequestId: `pr_${payment.id}`,
    providerPaymentId: `py_${payment.id}`,
    providerBusinessId: TEST_BUSINESS_ID,
    amount: payment.amount,
    currency: 'IDR',
    updatedAt: new Date(),
    ...overrides,
  })

  const createSessionService = (getSession: PaymentProvider['getSession']) =>
    new PaymentService({
      defaultProvider: {
        kind: 'XENDIT',
        createCheckout: vi.fn(),
        getSession,
        createRefund: vi.fn(),
      },
      xenditWebhook: { callbackToken: TEST_CALLBACK_TOKEN, businessId: TEST_BUSINESS_ID },
    })

  it('credits a payment whose callbacks never arrived, with no tenant action', async () => {
    const { payment, tenancyId } = await createPaymentFixture()
    await prisma.payment.update({
      where: { id: payment.id },
      data: { createdAt: new Date(Date.now() - 20 * 60_000) },
    })
    const getSession = vi.fn().mockResolvedValue(buildSessionSnapshot(payment))

    const firstSweep = await sweepStalePayments(prisma, createSessionService(getSession))
    const secondSweep = await sweepStalePayments(prisma, createSessionService(getSession))

    expect(firstSweep).toEqual({ checked: 1 })
    expect(
      (await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })).status,
    ).toBe('ACTIVE')
    expect(secondSweep).toEqual({ checked: 0 })
  })

  it('rechecks a recently expired attempt once, not on every pass, and skips fresh or old ones', async () => {
    const { payment } = await createPaymentFixture()
    const staleCreatedAtMs = Date.now() - 20 * 60_000
    await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: 'EXPIRED',
        createdAt: new Date(staleCreatedAtMs),
        expiresAt: new Date(Date.now() - 5 * 60_000),
      },
    })
    const getSession = vi.fn().mockResolvedValue(
      buildSessionSnapshot(payment, { state: 'EXPIRED', providerPaymentId: null }),
    )

    expect(await sweepStalePayments(prisma, createSessionService(getSession))).toEqual({
      checked: 1,
    })
    expect(await sweepStalePayments(prisma, createSessionService(getSession))).toEqual({
      checked: 0,
    })

    await prisma.payment.update({
      where: { id: payment.id },
      data: { lastReconciledAt: null, expiresAt: new Date(Date.now() - 3 * 24 * 3600_000) },
    })

    expect(await sweepStalePayments(prisma, createSessionService(getSession))).toEqual({
      checked: 0,
    })
  })

  it('survives a provider error and leaves the attempt unchanged', async () => {
    const { payment } = await createPaymentFixture()
    await prisma.payment.update({
      where: { id: payment.id },
      data: { createdAt: new Date(Date.now() - 20 * 60_000) },
    })
    const getSession = vi.fn().mockRejectedValue(
      new XenditError('GET_SESSION', 503, 'TEMPORARILY_UNAVAILABLE', true, false, 'x'),
    )

    const result = await sweepStalePayments(prisma, createSessionService(getSession))

    expect(result).toEqual({ checked: 1 })
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('PENDING')
  })
})

describe('config', () => {
  it('rejects a non-https PAYMENT_RETURN_ORIGIN or fallback BETTER_AUTH_URL when using Xendit', () => {
    const baseEnv = {
      PAYMENT_PROVIDER: 'xendit',
      XENDIT_SECRET_API_KEY: 'xnd_development_k',
      XENDIT_CALLBACK_TOKEN: 't',
      XENDIT_BUSINESS_ID: 'b',
      NODE_ENV: 'test',
    }

    expect(
      () => paymentEnv({ ...baseEnv, PAYMENT_RETURN_ORIGIN: 'http://kobo.test' }),
    ).toThrow(/https/)
    expect(
      () => paymentEnv({ ...baseEnv, PAYMENT_RETURN_ORIGIN: 'https://kobo.test' }),
    ).not.toThrow()
    expect(
      () => paymentEnv({ ...baseEnv, BETTER_AUTH_URL: 'http://localhost:3000' }),
    ).toThrow(/https/)
    expect(
      () => paymentEnv({ ...baseEnv, BETTER_AUTH_URL: 'https://kobo.test' }),
    ).not.toThrow()
    expect(
      () => paymentEnv({
        ...baseEnv,
        BETTER_AUTH_URL: 'http://localhost:3000',
        PAYMENT_RETURN_ORIGIN: 'https://kobo.test',
      }),
    ).not.toThrow()
  })
})
