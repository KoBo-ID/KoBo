import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { drainPaymentRefunds } from '../../src/payment/refunds.ts'
import { PaymentService } from '../../src/payment/service.ts'
import { XenditPaymentProvider } from '../../src/payment/xendit.ts'
import {
  TEST_BUSINESS_ID,
  TEST_CALLBACK_TOKEN,
  approveApplication,
  callerFor,
  newStudent,
  postXenditWebhook,
  prisma,
  sessionWebhook,
  vacantRoom,
} from '../helpers.ts'

interface RecordedCall {
  method: string
  path: string
  headers: Headers
  body: Record<string, unknown> | null
}

const SESSION_PREFIX = 'ps-'
let recordedCalls: RecordedCall[]
let completedPaymentIds: Set<string>

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be defined`)
  }
  return value
}

function toIsoOffset(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString()
}

function createFakeXenditFetch(): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
    recordedCalls.push({ method, path: url.pathname, headers: new Headers(init?.headers), body })

    if (method === 'POST' && url.pathname === '/sessions') {
      const payload = requireValue(body, 'session request body')
      const referenceId = payload.reference_id as string
      return Response.json(
        {
          payment_session_id: `${SESSION_PREFIX}${referenceId}`,
          reference_id: referenceId,
          status: 'ACTIVE',
          amount: payload.amount,
          currency: 'IDR',
          payment_link_url: `https://checkout-staging.xendit.co/web/${referenceId}`,
          payment_request_id: null,
          business_id: TEST_BUSINESS_ID,
          expires_at: payload.expires_at,
        },
        { status: 201 },
      )
    }

    if (method === 'GET' && url.pathname.startsWith('/sessions/')) {
      const lastSegment = requireValue(url.pathname.split('/').at(-1), 'session id')
      const sessionId = decodeURIComponent(lastSegment)
      const referenceId = sessionId.slice(SESSION_PREFIX.length)
      const isCompleted = completedPaymentIds.has(referenceId)
      const payment = await prisma.payment.findUniqueOrThrow({ where: { id: referenceId } })
      return Response.json({
        payment_session_id: sessionId,
        reference_id: referenceId,
        status: isCompleted ? 'COMPLETED' : 'ACTIVE',
        payment_request_id: isCompleted ? `pr-${referenceId}` : null,
        payment_id: isCompleted ? `py-${referenceId}` : null,
        business_id: TEST_BUSINESS_ID,
        amount: payment.amount,
        currency: 'IDR',
        updated: toIsoOffset(),
      })
    }

    if (method === 'POST' && url.pathname === '/refunds') {
      const payload = requireValue(body, 'refund request body')
      return Response.json(
        {
          id: `rfd-${payload.reference_id as string}`,
          reference_id: payload.reference_id,
          payment_request_id: payload.payment_request_id,
          currency: 'IDR',
          amount: payload.amount,
          status: 'PENDING',
          updated: toIsoOffset(),
        },
        { status: 201 },
      )
    }

    return new Response('{}', { status: 404 })
  }) as typeof fetch
}

function createPaymentService() {
  const provider = new XenditPaymentProvider(
    {
      secretApiKey: 'xnd_development_test',
      businessId: TEST_BUSINESS_ID,
      apiBaseUrl: 'https://api.xendit.test',
      fetch: createFakeXenditFetch(),
    },
  )
  return new PaymentService(
    {
      defaultProvider: provider,
      xenditWebhook: { callbackToken: TEST_CALLBACK_TOKEN, businessId: TEST_BUSINESS_ID },
    },
  )
}

beforeEach(async () => {
  recordedCalls = []
  completedPaymentIds = new Set()
  vi.stubEnv('PAYMENT_RETURN_ORIGIN', 'https://kobo.test')
  await resetDb(prisma)
})

afterEach(() => vi.unstubAllEnvs())

async function startPaymentFlow() {
  const student = await newStudent()
  const room = await vacantRoom()
  const approved = await approveApplication(student.id, room.id)
  const paymentService = createPaymentService()

  const startResult = await callerFor(
    student.id,
    { paymentService },
  ).payment.start({ invoiceId: approved.invoiceId })
  if (startResult.kind !== 'REDIRECT') {
    throw new Error(`expected REDIRECT, got ${startResult.kind}`)
  }

  return {
    student,
    paymentService,
    ...approved,
    paymentId: startResult.paymentId,
    startResult,
  }
}

describe('Xendit client wired through the payment flow', () => {
  it('starts a session with Basic auth, no for-user-id for the master business, and https return URLs', async () => {
    const { paymentId, startResult } = await startPaymentFlow()

    expect(startResult.checkoutUrl).toBe(`https://checkout-staging.xendit.co/web/${paymentId}`)
    const createCall = requireValue(
      recordedCalls.find((call) => call.path === '/sessions'),
      'create session call',
    )
    expect(createCall.headers.get('authorization')).toMatch(/^Basic /)
    expect(createCall.headers.has('for-user-id')).toBe(false)
    expect(createCall.body).toMatchObject(
      { reference_id: paymentId, currency: 'IDR', country: 'ID' },
    )
    expect(JSON.stringify(createCall.body)).toContain('https://kobo.test/my-kos?payment=')
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject(
      {
        status: 'PENDING',
        providerSessionId: `${SESSION_PREFIX}${paymentId}`,
        providerBusinessId: TEST_BUSINESS_ID,
      },
    )
  })

  it('settles through the callback route after the real client created the session', async () => {
    const { paymentId, tenancyId } = await startPaymentFlow()
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })

    const response = await postXenditWebhook(sessionWebhook('completed', payment))

    expect(response.status).toBe(200)
    const tenancy = await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })
    expect(tenancy.status).toBe('ACTIVE')
  })

  it('reconcile asks the real client for the session and settles when Xendit says COMPLETED', async () => {
    const { student, paymentService, paymentId, tenancyId } = await startPaymentFlow()
    completedPaymentIds.add(paymentId)

    const reconcileResult = await callerFor(
      student.id,
      { paymentService },
    ).payment.reconcile({ paymentId })

    expect(reconcileResult.status).toBe('PAID')
    const tenancy = await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })
    expect(tenancy.status).toBe('ACTIVE')
    const getCall = requireValue(
      recordedCalls.find((call) => call.method === 'GET'),
      'get session call',
    )
    expect(getCall.headers.has('for-user-id')).toBe(false)
  })

  it('a late payment is refunded through the real client with a stable idempotency key, then closed by the refund callback', async () => {
    const { paymentService, paymentId, tenancyId } = await startPaymentFlow()
    await prisma.tenancy.update(
      { where: { id: tenancyId }, data: { expiresAt: new Date(Date.now() - 1000) } },
    )
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })

    await postXenditWebhook(sessionWebhook('completed', payment, { updated: toIsoOffset() }))
    const pendingRefund = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })
    expect(pendingRefund.status).toBe('REFUND_PENDING')

    expect(await drainPaymentRefunds(prisma, paymentService)).toMatchObject({ submitted: 1 })
    const refundCall = requireValue(
      recordedCalls.find((call) => call.path === '/refunds'),
      'refund call',
    )
    expect(refundCall.headers.get('idempotency-key')).toBe(`refund_${paymentId}`)
    expect(refundCall.headers.has('for-user-id')).toBe(false)
    expect(refundCall.body).toMatchObject(
      {
        reference_id: `refund_${paymentId}`,
        payment_request_id: `pr_${paymentId}`,
        amount: payment.amount,
        currency: 'IDR',
        reason: 'CANCELLATION',
      },
    )

    const paid = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })
    const callback = {
      event: 'refund.succeeded',
      business_id: TEST_BUSINESS_ID,
      created: toIsoOffset(),
      data: {
        id: `rfd-refund_${paymentId}`,
        reference_id: `refund_${paymentId}`,
        payment_request_id: paid.providerPaymentRequestId,
        amount: paid.amount,
        currency: 'IDR',
        status: 'SUCCEEDED',
        failure_code: null,
        updated: toIsoOffset(),
      },
    }
    expect((await postXenditWebhook(callback)).status).toBe(200)
    const refundedPayment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })
    expect(refundedPayment.status).toBe('REFUNDED')
  })
})
