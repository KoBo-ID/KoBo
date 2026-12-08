import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { MockPaymentProvider } from '../../src/payment/mock.ts'
import type { PaymentProvider } from '../../src/payment/provider.ts'
import { PaymentService } from '../../src/payment/service.ts'
import { XenditError } from '../../src/payment/xendit.ts'
import { approveApplication, callerFor, newStudent, prisma, vacantRoom } from '../helpers.ts'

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

let sessionSequence = 0

const buildSessionResponse = (overrides: { expiresAt?: Date } = {}) => ({
  providerSessionId: `ps_${++sessionSequence}`,
  providerPaymentRequestId: `pr_${sessionSequence}`,
  providerBusinessId: 'biz_1',
  checkoutUrl: `https://checkout.xendit.co/web/ps_${sessionSequence}`,
  expiresAt: new Date(Date.now() + 25 * 60_000),
  ...overrides,
})

const createStubService = (createCheckout = vi.fn()) => {
  const provider: PaymentProvider = {
    kind: 'XENDIT',
    createCheckout,
    getSession: vi.fn(),
    createRefund: vi.fn(),
  }
  return { provider, service: new PaymentService({ defaultProvider: provider }) }
}

const createStartFixture = async () => {
  const student = await newStudent()
  const room = await vacantRoom()
  const approved = await approveApplication(student.id, room.id)

  return { student, invoiceId: approved.invoiceId, tenancyId: approved.tenancyId }
}

const setHoldExpiry = (tenancyId: string, offsetMs: number) =>
  prisma.tenancy.update({
    where: { id: tenancyId },
    data: { expiresAt: new Date(Date.now() + offsetMs) },
  })

const buildXenditError = (code: string, isUnknown: boolean) =>
  new XenditError(
    'CREATE_SESSION',
    isUnknown ? 504 : 400,
    code,
    isUnknown,
    isUnknown,
    'raw provider body secret',
  )

describe('payment.start', () => {
  it('rejects anonymous, foreign and paid invoices', async () => {
    const { student, invoiceId } = await createStartFixture()
    const { service } = createStubService()

    const anonError = await catchTrpcError(
      callerFor(null as never, { paymentService: service }).payment.start({ invoiceId }),
    )
    expect(anonError?.code).toBe('UNAUTHORIZED')

    const other = await newStudent()
    const foreignError = await catchTrpcError(
      callerFor(other.id, { paymentService: service }).payment.start({ invoiceId }),
    )
    expect(foreignError?.code).toBe('NOT_FOUND')

    await prisma.invoice.update({ where: { id: invoiceId }, data: { status: 'PAID' } })
    const paidError = await catchTrpcError(
      callerFor(student.id, { paymentService: service }).payment.start({ invoiceId }),
    )
    expect(paidError?.code).toBe('CONFLICT')
  })

  it('rejects ended and expired holds, and holds shorter than the provider minimum', async () => {
    const { student, invoiceId, tenancyId } = await createStartFixture()
    const xendit = createStubService(vi.fn().mockResolvedValue(buildSessionResponse()))
    const startPayment = (isDemo = false) =>
      catchTrpcError(
        callerFor(student.id, { paymentService: xendit.service, isDemo }).payment.start({
          invoiceId,
        }),
      )

    await setHoldExpiry(tenancyId, 10 * 60_000)
    expect((await startPayment())?.code).toBe('CONFLICT')
    await setHoldExpiry(tenancyId, 4 * 60_000)
    expect((await startPayment(true))?.code).toBe('CONFLICT')
    await setHoldExpiry(tenancyId, -1000)
    expect((await startPayment())?.code).toBe('CONFLICT')
    await prisma.tenancy.update({ where: { id: tenancyId }, data: { status: 'ENDED' } })
    expect((await startPayment())?.code).toBe('CONFLICT')

    expect(await prisma.payment.count({ where: { invoiceId } })).toBe(0)
    expect(xendit.provider.createCheckout).not.toHaveBeenCalled()
  })

  it('caps the session at the tenancy hold and gives a demo user an in-app attempt that simulate can pay', async () => {
    const { student, invoiceId, tenancyId } = await createStartFixture()
    await setHoldExpiry(tenancyId, 15 * 60_000)
    const { provider, service } = createStubService()
    const studentCaller = callerFor(student.id, { paymentService: service, isDemo: true })

    const started = await studentCaller.payment.start({ invoiceId })

    expect(started.kind).toBe('DEMO')
    expect(provider.createCheckout).not.toHaveBeenCalled()
    const row = await prisma.payment.findFirstOrThrow({ where: { invoiceId } })
    expect(row).toMatchObject({
      provider: 'MOCK',
      status: 'PENDING',
      providerSessionId: `mock_session_${row.id}`,
    })
    const expiresAt = requireValue(row.expiresAt, 'row.expiresAt')
    expect(Math.abs(expiresAt.getTime() - (Date.now() + 15 * 60_000))).toBeLessThan(10_000)

    await studentCaller.payment.simulate({ paymentId: row.id })

    expect((await prisma.payment.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('PAID')
  })

  it('creates a Xendit redirect, stores provider ids, and reuses the live attempt', async () => {
    const { student, invoiceId } = await createStartFixture()
    const { provider, service } = createStubService(
      vi.fn().mockImplementation(async () => buildSessionResponse()),
    )
    const studentCaller = callerFor(student.id, { paymentService: service })

    const first = await studentCaller.payment.start({ invoiceId })
    const second = await studentCaller.payment.start({ invoiceId })

    expect(first).toMatchObject({
      kind: 'REDIRECT',
      checkoutUrl: expect.stringMatching(/^https:\/\/checkout\.xendit\.co\//),
    })
    expect(second.paymentId).toBe(first.paymentId)
    expect(provider.createCheckout).toHaveBeenCalledOnce()
    expect(vi.mocked(provider.createCheckout).mock.calls[0][0]).toMatchObject({
      paymentId: first.paymentId,
      currency: 'IDR',
    })
    expect(await prisma.payment.findFirstOrThrow({ where: { invoiceId } })).toMatchObject({
      provider: 'XENDIT',
      status: 'PENDING',
      providerSessionId: expect.stringMatching(/^ps_/),
      providerPaymentRequestId: expect.stringMatching(/^pr_/),
    })
  })

  it('fails the attempt on a definite provider error without leaking provider text, and stays PROCESSING when the outcome is unknown', async () => {
    const { student, invoiceId } = await createStartFixture()
    const createCheckout = vi
      .fn()
      .mockRejectedValueOnce(buildXenditError('INVALID_REQUEST', false))
      .mockRejectedValueOnce(buildXenditError('TIMEOUT', true))
    const studentCaller = callerFor(student.id, {
      paymentService: createStubService(createCheckout).service,
    })

    const error = await catchTrpcError(studentCaller.payment.start({ invoiceId }))

    expect(error?.code).toBe('BAD_GATEWAY')
    expect(error?.message).not.toContain('secret')
    expect(await prisma.payment.findFirstOrThrow({ where: { invoiceId } })).toMatchObject({
      status: 'FAILED',
      failureCode: 'INVALID_REQUEST',
    })

    expect((await studentCaller.payment.start({ invoiceId })).kind).toBe('PROCESSING')
    expect(await prisma.payment.count({ where: { invoiceId, status: 'CREATING' } })).toBe(1)
    expect((await studentCaller.payment.start({ invoiceId })).kind).toBe('PROCESSING')
    expect(createCheckout).toHaveBeenCalledTimes(2)
  })

  it('expires a lapsed attempt and reaps a stale CREATING row before opening a new one', async () => {
    const { student, invoiceId } = await createStartFixture()
    const studentCaller = callerFor(student.id, {
      paymentService: createStubService(
        vi.fn().mockImplementation(async () => buildSessionResponse()),
      ).service,
    })
    const expiredPayment = await prisma.payment.create({
      data: {
        invoiceId,
        provider: 'XENDIT',
        status: 'PENDING',
        amount: 1,
        expiresAt: new Date(Date.now() - 1000),
      },
    })

    expect((await studentCaller.payment.start({ invoiceId })).kind).toBe('REDIRECT')
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: expiredPayment.id } })).status,
    ).toBe('EXPIRED')

    await prisma.payment.updateMany({
      where: { invoiceId, status: 'PENDING' },
      data: { status: 'FAILED' },
    })
    const stalePayment = await prisma.payment.create({
      data: {
        invoiceId,
        provider: 'XENDIT',
        status: 'CREATING',
        amount: 1,
        createdAt: new Date(Date.now() - 3 * 60_000),
      },
    })

    expect((await studentCaller.payment.start({ invoiceId })).kind).toBe('REDIRECT')
    expect(
      await prisma.payment.findUniqueOrThrow({ where: { id: stalePayment.id } }),
    ).toMatchObject({ status: 'FAILED', failureCode: 'STALE_CREATING' })
  })

  it('gives later invoices of an ACTIVE tenancy a full 30-minute window', async () => {
    const { student, tenancyId } = await createStartFixture()
    await prisma.tenancy.update({
      where: { id: tenancyId },
      data: { status: 'ACTIVE', expiresAt: null },
    })
    const laterInvoice = await prisma.invoice.create({
      data: {
        tenancyId,
        periodStart: new Date(),
        dueDate: new Date(),
        amount: 100,
        rentAmount: 100,
        discountAmount: 0,
        applicationFeeAmount: 0,
        ownerReceivableAmount: 100,
        gatewayFeeBearer: 'PLATFORM',
      },
    })
    const { service } = createStubService(
      vi.fn().mockImplementation(
        async (input: { expiresAt: Date }) => buildSessionResponse({ expiresAt: input.expiresAt }),
      ),
    )

    await callerFor(student.id, { paymentService: service }).payment.start({
      invoiceId: laterInvoice.id,
    })

    const row = await prisma.payment.findFirstOrThrow({ where: { invoiceId: laterInvoice.id } })
    const expiresAt = requireValue(row.expiresAt, 'row.expiresAt')
    expect(Math.abs(expiresAt.getTime() - (Date.now() + 30 * 60_000))).toBeLessThan(10_000)
  })

  it('leaves exactly one live attempt when starts race on one invoice', async () => {
    const { student, invoiceId } = await createStartFixture()
    const createCheckout = vi.fn().mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      return buildSessionResponse()
    })
    const { service } = createStubService(createCheckout)

    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(
        () => callerFor(student.id, { paymentService: service }).payment.start({ invoiceId }),
      ),
    )

    expect(new Set(results.map((result) => result.paymentId)).size).toBe(1)
    expect(results.some((result) => result.kind === 'PROCESSING')).toBe(true)
    expect(createCheckout).toHaveBeenCalledOnce()
    expect(
      await prisma.payment.count({ where: { invoiceId, status: { in: ['CREATING', 'PENDING'] } } }),
    ).toBe(1)
  })

  it('refuses a non-demo user when only the MOCK provider is active, creating no blocking attempt', async () => {
    const { student, invoiceId } = await createStartFixture()
    const mockOnlyService = new PaymentService({ defaultProvider: new MockPaymentProvider() })

    const error = await catchTrpcError(
      callerFor(student.id, { paymentService: mockOnlyService, isDemo: false }).payment.start({
        invoiceId,
      }),
    )

    expect(error?.code).toBe('PRECONDITION_FAILED')
    expect(await prisma.payment.count({ where: { invoiceId } })).toBe(0)
  })
})
