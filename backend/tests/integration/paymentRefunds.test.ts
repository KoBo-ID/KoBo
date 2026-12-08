import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { MockPaymentProvider } from '../../src/payment/mock.ts'
import type { PaymentProvider, RefundSnapshot } from '../../src/payment/provider.ts'
import { drainPaymentRefunds, providerRefundReason } from '../../src/payment/refunds.ts'
import { PaymentService } from '../../src/payment/service.ts'
import { XenditError } from '../../src/payment/xendit.ts'
import {
  approveApplication,
  newStudent,
  postXenditWebhook,
  prisma,
  TEST_BUSINESS_ID,
  vacantRoom,
} from '../helpers.ts'

beforeEach(() => resetDb(prisma))

const buildRefundSnapshot = (
  state: RefundSnapshot['state'] = 'PENDING',
  id = 'rfd-1',
): RefundSnapshot => ({ providerRefundId: id, state, updatedAt: new Date() })

const buildXenditError = (code: string, isRetryable: boolean, isUnknown = false) =>
  new XenditError(
    'CREATE_REFUND',
    isRetryable ? 503 : 400,
    code,
    isRetryable,
    isUnknown,
    'raw body secret',
  )

function createFakeService(createRefund = vi.fn().mockResolvedValue(buildRefundSnapshot())) {
  const provider: PaymentProvider = {
    kind: 'XENDIT',
    createCheckout: vi.fn(),
    getSession: vi.fn(),
    createRefund,
  }
  return { createRefund, service: new PaymentService({ defaultProvider: provider }) }
}

async function createQueuedRefund(
  overrides: {
    provider?: 'XENDIT' | 'MOCK'
    paymentRequestId?: string | null
    reason?: string
  } = {},
) {
  const student = await newStudent()
  const room = await vacantRoom()
  const { invoiceId, invoice } = await approveApplication(student.id, room.id)
  const provider = overrides.provider ?? 'XENDIT'
  const providerPaymentRequestId = overrides.paymentRequestId === undefined
    ? `pr_${invoiceId}`
    : overrides.paymentRequestId

  const payment = await prisma.payment.create({
    data: {
      invoiceId,
      provider,
      status: 'REFUND_PENDING',
      amount: invoice.amount,
      providerSessionId: `ps_${invoiceId}`,
      providerBusinessId: provider === 'MOCK' ? 'kobo-mock' : TEST_BUSINESS_ID,
      providerPaymentRequestId,
      providerPaymentId: `py_${invoiceId}`,
      paidAt: new Date(),
    },
  })
  const refund = await prisma.paymentRefund.create({
    data: {
      paymentId: payment.id,
      referenceId: `refund_${payment.id}`,
      amount: payment.amount,
      reason: overrides.reason ?? 'HOLD_EXPIRED',
      nextAttemptAt: new Date(0),
    },
  })

  return { payment, refund }
}

const reloadRefundState = async (paymentId: string) => ({
  payment: await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } }),
  refund: await prisma.paymentRefund.findUniqueOrThrow({ where: { paymentId } }),
})

const buildRefundEvent = (
  type: 'succeeded' | 'failed',
  payment: { id: string; amount: number; providerPaymentRequestId: string | null },
  overrides: Record<string, unknown> = {},
  businessId = TEST_BUSINESS_ID,
) => ({
  event: `refund.${type}`,
  business_id: businessId,
  created: '2026-10-14T05:00:00.000Z',
  data: {
    id: 'rfd-1',
    reference_id: `refund_${payment.id}`,
    payment_request_id: payment.providerPaymentRequestId,
    amount: payment.amount,
    currency: 'IDR',
    status: type === 'succeeded' ? 'SUCCEEDED' : 'FAILED',
    failure_code: type === 'failed' ? 'INSUFFICIENT_BALANCE' : null,
    updated: '2026-10-14T05:00:00.000Z',
    ...overrides,
  },
})

describe('drainPaymentRefunds', () => {
  it('submits a queued refund with the stable reference, mapped reason and request id', async () => {
    const { payment, refund } = await createQueuedRefund({ reason: 'INVOICE_ALREADY_PAID' })
    const { service, createRefund } = createFakeService()

    const result = await drainPaymentRefunds(prisma, service)

    expect(result).toMatchObject({ claimed: 1, submitted: 1 })
    expect(createRefund).toHaveBeenCalledOnce()
    expect(createRefund.mock.calls[0][0]).toMatchObject({
      referenceId: `refund_${payment.id}`,
      providerPaymentRequestId: payment.providerPaymentRequestId,
      amount: payment.amount,
      currency: 'IDR',
      reason: 'DUPLICATE',
      providerBusinessId: TEST_BUSINESS_ID,
    })
    expect(
      await prisma.paymentRefund.findUniqueOrThrow({ where: { id: refund.id } }),
    ).toMatchObject({ status: 'SUBMITTED', providerRefundId: 'rfd-1', attempts: 1 })
    expect((await reloadRefundState(payment.id)).payment.status).toBe('REFUND_PENDING')
  })

  it('maps every internal reason to a provider reason', () => {
    expect(
      ['INVOICE_ALREADY_PAID', 'HOLD_EXPIRED', 'TENANCY_ENDED', 'X'].map(providerRefundReason),
    ).toEqual(['DUPLICATE', 'CANCELLATION', 'CANCELLATION', 'OTHERS'])
  })

  it('completes a MOCK refund locally without a webhook', async () => {
    const { payment } = await createQueuedRefund({ provider: 'MOCK' })
    const service = new PaymentService({ defaultProvider: new MockPaymentProvider() })

    const result = await drainPaymentRefunds(prisma, service)

    expect(result).toMatchObject({ succeeded: 1 })
    const state = await reloadRefundState(payment.id)
    expect(state.payment).toMatchObject({ status: 'REFUNDED' })
    expect(state.payment.refundedAt).not.toBeNull()
    expect(state.refund.status).toBe('SUCCEEDED')
  })

  it('makes one provider call when drains run concurrently, and does not reclaim a leased row', async () => {
    await createQueuedRefund()
    const { service, createRefund } = createFakeService(
      vi.fn().mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100))
        return buildRefundSnapshot()
      }),
    )

    await Promise.all([drainPaymentRefunds(prisma, service), drainPaymentRefunds(prisma, service)])

    expect(createRefund).toHaveBeenCalledOnce()
    expect((await drainPaymentRefunds(prisma, service)).claimed).toBe(0)
  })

  it('backs off on a retryable error and does not retry before the delay', async () => {
    const { payment, refund } = await createQueuedRefund()
    const { service, createRefund } = createFakeService(
      vi.fn().mockRejectedValue(buildXenditError('TEMPORARILY_UNAVAILABLE', true)),
    )

    const result = await drainPaymentRefunds(prisma, service)

    expect(result).toMatchObject({ retried: 1 })
    const row = await prisma.paymentRefund.findUniqueOrThrow({ where: { id: refund.id } })
    expect(row).toMatchObject({
      status: 'PENDING',
      lastError: 'TEMPORARILY_UNAVAILABLE',
      attempts: 1,
    })
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30_000)
    expect((await drainPaymentRefunds(prisma, service)).claimed).toBe(0)
    expect(createRefund).toHaveBeenCalledOnce()
    expect((await reloadRefundState(payment.id)).payment.status).toBe('REFUND_PENDING')
  })

  it('retries after the backoff with the same reference, then fails operator-visibly at the attempt limit', async () => {
    const { payment, refund } = await createQueuedRefund()
    const { service, createRefund } = createFakeService(
      vi.fn().mockRejectedValue(buildXenditError('TEMPORARILY_UNAVAILABLE', true)),
    )
    await drainPaymentRefunds(prisma, service, { maxAttempts: 2 })
    await prisma.paymentRefund.update({
      where: { id: refund.id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    })

    const result = await drainPaymentRefunds(prisma, service, { maxAttempts: 2 })

    expect(result).toMatchObject({ failed: 1 })
    expect(
      createRefund.mock.calls.map((call) => call[0].referenceId),
    ).toEqual([`refund_${payment.id}`, `refund_${payment.id}`])
    const state = await reloadRefundState(payment.id)
    expect(state.payment.status).toBe('REFUND_FAILED')
    expect(state.refund).toMatchObject({ status: 'FAILED' })
    expect(state.refund.lastError).toContain('GAVE_UP')
  })

  it('fails immediately on a non-retryable error without leaking provider text', async () => {
    const { payment } = await createQueuedRefund()
    const { service } = createFakeService(
      vi.fn().mockRejectedValue(buildXenditError('INVALID_REQUEST', false)),
    )

    const result = await drainPaymentRefunds(prisma, service)

    expect(result).toMatchObject({ failed: 1 })
    const state = await reloadRefundState(payment.id)
    expect(state.payment).toMatchObject({
      status: 'REFUND_FAILED',
      failureCode: 'INVALID_REQUEST',
    })
    expect(state.refund.lastError).toBe('INVALID_REQUEST')
    expect(JSON.stringify(state)).not.toContain('secret')
  })

  it('fails a refund with no provider payment request id without calling the provider', async () => {
    const { payment } = await createQueuedRefund({ paymentRequestId: null })
    const { service, createRefund } = createFakeService()

    const result = await drainPaymentRefunds(prisma, service)

    expect(result).toMatchObject({ failed: 1 })
    expect(createRefund).not.toHaveBeenCalled()
    expect((await reloadRefundState(payment.id)).payment).toMatchObject({
      status: 'REFUND_FAILED',
      failureCode: 'MISSING_PAYMENT_REQUEST_ID',
    })
  })

  it('treats a provider "refund already in progress" answer as submitted, leaving the outcome to the webhook', async () => {
    const { payment } = await createQueuedRefund()
    const { service } = createFakeService(
      vi.fn().mockRejectedValue(buildXenditError('DUPLICATE_ERROR', false)),
    )

    const result = await drainPaymentRefunds(prisma, service)

    expect(result).toMatchObject({ submitted: 1 })
    expect((await reloadRefundState(payment.id)).refund).toMatchObject({
      status: 'SUBMITTED',
      providerRefundId: null,
    })

    const response = await postXenditWebhook(buildRefundEvent('succeeded', payment))

    expect(response.status).toBe(200)
    expect(await reloadRefundState(payment.id)).toMatchObject({
      payment: { status: 'REFUNDED' },
      refund: { status: 'SUCCEEDED', providerRefundId: 'rfd-1' },
    })
  })
})

describe('refund webhooks', () => {
  it('marks the refund and payment succeeded, and a duplicate delivery changes nothing', async () => {
    const { payment } = await createQueuedRefund()
    await drainPaymentRefunds(prisma, createFakeService().service)
    const body = buildRefundEvent('succeeded', payment)

    const firstResponse = await postXenditWebhook(body)
    const secondResponse = await postXenditWebhook(
      buildRefundEvent('succeeded', payment, { updated: '2026-10-14T06:00:00.000Z' }),
    )

    expect(firstResponse.status).toBe(200)
    expect(secondResponse.status).toBe(200)
    const state = await reloadRefundState(payment.id)
    expect(state.payment.status).toBe('REFUNDED')
    expect(state.refund).toMatchObject({ status: 'SUCCEEDED', providerRefundId: 'rfd-1' })
    const events = await prisma.paymentWebhookEvent.findMany({ orderBy: { createdAt: 'asc' } })
    expect(events.map((event) => event.reason)).toEqual(['REFUNDED', 'DUPLICATE'])
  })

  it('stores the failure code on a failed refund and keeps it operator-visible', async () => {
    const { payment } = await createQueuedRefund()
    await drainPaymentRefunds(prisma, createFakeService().service)

    await postXenditWebhook(buildRefundEvent('failed', payment))

    const state = await reloadRefundState(payment.id)
    expect(state.payment).toMatchObject({
      status: 'REFUND_FAILED',
      failureCode: 'INSUFFICIENT_BALANCE',
    })
    expect(state.refund).toMatchObject({ status: 'FAILED', lastError: 'INSUFFICIENT_BALANCE' })
  })

  it('is not undone by a worker that persists SUBMITTED after the webhook already won', async () => {
    const { payment } = await createQueuedRefund()
    await postXenditWebhook(buildRefundEvent('succeeded', payment))
    expect((await reloadRefundState(payment.id)).payment.status).toBe('REFUNDED')
    const { service } = createFakeService()
    await prisma.paymentRefund.update({
      where: { paymentId: payment.id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    })

    await drainPaymentRefunds(prisma, service)

    expect(await reloadRefundState(payment.id)).toMatchObject({
      payment: { status: 'REFUNDED' },
      refund: { status: 'SUCCEEDED' },
    })
  })

  it('rejects a mismatched amount, business or payment request id, and reports an unknown reference', async () => {
    const { payment } = await createQueuedRefund()
    await drainPaymentRefunds(prisma, createFakeService().service)

    await postXenditWebhook(buildRefundEvent('succeeded', payment, { amount: payment.amount + 1 }))
    await postXenditWebhook(
      buildRefundEvent('succeeded', payment, { updated: '2026-10-14T05:01:00.000Z' }, 'other_biz'),
    )
    await postXenditWebhook(
      buildRefundEvent('succeeded', payment, {
        payment_request_id: 'pr_other',
        updated: '2026-10-14T05:02:00.000Z',
      }),
    )
    await postXenditWebhook(
      buildRefundEvent('succeeded', { ...payment, id: 'ghost' }, { id: 'rfd-ghost' }),
    )

    const events = await prisma.paymentWebhookEvent.findMany({ orderBy: { createdAt: 'asc' } })
    expect(events.map((event) => event.result)).toEqual([
      'REJECTED',
      'REJECTED',
      'REJECTED',
      'IGNORED',
    ])
    expect(await reloadRefundState(payment.id)).toMatchObject({
      payment: { status: 'REFUND_PENDING' },
      refund: { status: 'SUBMITTED' },
    })
  })

  it('refuses a failure that arrives after the refund already succeeded', async () => {
    const { payment } = await createQueuedRefund()
    await postXenditWebhook(buildRefundEvent('succeeded', payment))

    await postXenditWebhook(
      buildRefundEvent('failed', payment, { updated: '2026-10-14T07:00:00.000Z' }),
    )

    expect(await reloadRefundState(payment.id)).toMatchObject({
      payment: { status: 'REFUNDED' },
      refund: { status: 'SUCCEEDED' },
    })
  })
})
