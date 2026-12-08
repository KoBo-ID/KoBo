import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { renderEmail } from '../../src/emailTemplates.ts'
import type { NormalizedPaymentEvent } from '../../src/payment/provider.ts'
import { applyPaymentEventTx } from '../../src/payment/settlement.ts'
import {
  approveApplication,
  callerFor,
  cash,
  lapseAttempts,
  newStudent,
  prisma,
  vacantRoom,
} from '../helpers.ts'

beforeEach(() => resetDb(prisma))

const BUSINESS_ID = 'biz_test'

type SettlementOptions = Parameters<typeof applyPaymentEventTx>[1]
type CompletedEventOverrides = Partial<
  Extract<NormalizedPaymentEvent, { kind: 'SESSION_COMPLETED' }>
>

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

const buildSettlementOptions = (
  overrides: Partial<SettlementOptions> = {},
): SettlementOptions => ({
  provider: 'XENDIT' as const,
  expectedBusinessId: BUSINESS_ID,
  ...overrides,
})

async function createSettlementFixture() {
  const student = await newStudent()
  const room = await vacantRoom()
  const approved = await approveApplication(student.id, room.id, { durationMonths: 3 })

  return { student, ...approved }
}

let sessionSequence = 0

async function createAttempt(invoiceId: string, overrides: Record<string, unknown> = {}) {
  const invoice = await prisma.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: { amount: true },
  })
  sessionSequence++

  return prisma.payment.create({
    data: {
      invoiceId,
      provider: 'XENDIT',
      status: 'PENDING',
      amount: invoice.amount,
      providerSessionId: `ps_${sessionSequence}`,
      providerBusinessId: BUSINESS_ID,
      expiresAt: new Date(Date.now() + 20 * 60_000),
      ...overrides,
    },
  })
}

const buildCompletedEvent = (
  payment: { id: string; amount: number; providerSessionId: string | null },
  overrides: CompletedEventOverrides = {},
): NormalizedPaymentEvent => ({
  kind: 'SESSION_COMPLETED',
  referenceId: payment.id,
  providerBusinessId: BUSINESS_ID,
  amount: payment.amount,
  currency: 'IDR',
  occurredAt: new Date(),
  providerSessionId: payment.providerSessionId ?? `ps_${payment.id}`,
  providerPaymentRequestId: `pr_${payment.id}`,
  providerPaymentId: `pay_${payment.id}`,
  ...overrides,
})

const countPaymentEmails = () =>
  prisma.emailOutbox.count({ where: { template: 'payment-received' } })

describe('applyPaymentEvent: completed', () => {
  it('settles the first invoice: payment, invoice, tenancy, room, later invoices and one email', async () => {
    const { invoiceId, tenancyId, room } = await createSettlementFixture()
    const payment = await createAttempt(invoiceId)

    const result = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(payment),
    )

    expect(result).toMatchObject({ outcome: 'SETTLED', paymentId: payment.id })
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({
      status: 'PAID',
      providerPaymentId: `pay_${payment.id}`,
      providerPaymentRequestId: `pr_${payment.id}`,
    })
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status,
    ).toBe('PAID')
    expect(
      (await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })).status,
    ).toBe('ACTIVE')
    expect(
      (await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).occupancy,
    ).toBe('OCCUPIED')
    expect(await prisma.invoice.count({ where: { tenancyId } })).toBe(3)
    expect(await countPaymentEmails()).toBe(1)

    const ownerMails = await prisma.emailOutbox.findMany({
      where: { template: 'payment-received-owner' },
    })
    expect(ownerMails).toHaveLength(1)
    expect(
      renderEmail('payment-received-owner', ownerMails[0].payload)?.text,
    ).toContain('terverifikasi')
    expect(
      renderEmail('payment-received-owner', ownerMails[0].payload)?.text,
    ).toContain('bukan pemberitahuan pencairan dana')
  })

  it('is idempotent, sequentially and under concurrent delivery', async () => {
    const { invoiceId, tenancyId } = await createSettlementFixture()
    const payment = await createAttempt(invoiceId)

    const results = await Promise.all(
      [1, 2, 3].map(() =>
        applyPaymentEventTx(prisma, buildSettlementOptions(), buildCompletedEvent(payment)),
      ),
    )

    expect(results.filter((result) => result.outcome === 'SETTLED')).toHaveLength(1)
    expect(results.filter((result) => result.outcome === 'DUPLICATE')).toHaveLength(2)
    expect(
      (await applyPaymentEventTx(prisma, buildSettlementOptions(), buildCompletedEvent(payment)))
        .outcome,
    ).toBe('DUPLICATE')
    expect(await prisma.invoice.count({ where: { tenancyId } })).toBe(3)
    expect(await countPaymentEmails()).toBe(1)
    expect(await prisma.paymentRefund.count()).toBe(0)
  })

  it('rejects every mismatch without touching the attempt, and reports an unknown reference', async () => {
    const { invoiceId } = await createSettlementFixture()
    const payment = await createAttempt(invoiceId)
    const cases: [string, SettlementOptions, CompletedEventOverrides][] = [
      ['PROVIDER_MISMATCH', buildSettlementOptions({ provider: 'MOCK' }), {}],
      ['BUSINESS_MISMATCH', buildSettlementOptions(), { providerBusinessId: 'other' }],
      ['SESSION_MISMATCH', buildSettlementOptions(), { providerSessionId: 'ps_other' }],
      ['CURRENCY_MISMATCH', buildSettlementOptions(), { currency: 'USD' as 'IDR' }],
      ['AMOUNT_MISMATCH', buildSettlementOptions(), { amount: payment.amount + 1 }],
      ['AMOUNT_MISMATCH', buildSettlementOptions(), { amount: payment.amount - 1 }],
    ]

    for (const [reason, options, overrides] of cases) {
      expect(
        await applyPaymentEventTx(prisma, options, buildCompletedEvent(payment, overrides)),
      ).toMatchObject({ outcome: 'REJECTED', reason })
    }

    expect(
      (await applyPaymentEventTx(
        prisma,
        buildSettlementOptions(),
        buildCompletedEvent({ id: 'ghost', amount: 1, providerSessionId: null }),
      )).outcome,
    ).toBe('UNMATCHED')
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({
      status: 'PENDING',
      providerPaymentId: null,
    })
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status,
    ).toBe('UNPAID')
  })

  it('settles an attempt that was failed by crash recovery before the money arrived', async () => {
    const { invoiceId } = await createSettlementFixture()
    const payment = await createAttempt(invoiceId, {
      status: 'FAILED',
      failureCode: 'STALE_CREATING',
      providerSessionId: null,
      providerBusinessId: null,
    })

    const result = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(payment),
    )

    expect(result.outcome).toBe('SETTLED')
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({
      status: 'PAID',
      providerSessionId: `ps_${payment.id}`,
      providerBusinessId: BUSINESS_ID,
    })
  })

  it('pays the first attempt and queues a refund for the second, which fulfilment also supersedes', async () => {
    const { invoiceId } = await createSettlementFixture()
    const expiredAttempt = await createAttempt(invoiceId, { status: 'EXPIRED' })
    const secondAttempt = await createAttempt(invoiceId)

    const firstResult = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(expiredAttempt),
    )
    const secondResult = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(secondAttempt),
    )

    expect(firstResult.outcome).toBe('SETTLED')
    expect(secondResult).toMatchObject({
      outcome: 'REFUND_QUEUED',
      reason: 'INVOICE_ALREADY_PAID',
    })
    expect(
      await prisma.payment.findUniqueOrThrow({ where: { id: secondAttempt.id } }),
    ).toMatchObject({ status: 'REFUND_PENDING', providerPaymentId: `pay_${secondAttempt.id}` })
    expect(
      await prisma.paymentRefund.findUniqueOrThrow({ where: { paymentId: secondAttempt.id } }),
    ).toMatchObject({
      referenceId: `refund_${secondAttempt.id}`,
      amount: secondAttempt.amount,
      status: 'PENDING',
      reason: 'INVOICE_ALREADY_PAID',
    })
    expect(await prisma.payment.count({ where: { invoiceId, status: 'PAID' } })).toBe(1)
  })

  it('supersedes the other live attempt when one wins, and refunds it if its money still arrives', async () => {
    const { invoiceId } = await createSettlementFixture()
    const expiredAttempt = await createAttempt(invoiceId, { status: 'EXPIRED' })
    const liveAttempt = await createAttempt(invoiceId)

    const settled = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(expiredAttempt),
    )

    expect(settled.outcome).toBe('SETTLED')
    expect(
      await prisma.payment.findUniqueOrThrow({ where: { id: liveAttempt.id } }),
    ).toMatchObject({ status: 'FAILED', failureCode: 'SUPERSEDED' })

    const lateResult = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(liveAttempt),
    )
    expect(lateResult.outcome).toBe('REFUND_QUEUED')
  })

  it('refunds instead of reviving a lapsed hold or an ended tenancy, leaving invoice and tenancy untouched', async () => {
    const { invoiceId, tenancyId, room } = await createSettlementFixture()
    const payment = await createAttempt(invoiceId)
    await prisma.tenancy.update({
      where: { id: tenancyId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })

    const holdExpiredResult = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(payment),
    )

    expect(holdExpiredResult).toMatchObject({ outcome: 'REFUND_QUEUED', reason: 'HOLD_EXPIRED' })
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status,
    ).toBe('UNPAID')
    expect(
      (await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })).status,
    ).toBe('PENDING')
    expect(
      (await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).occupancy,
    ).not.toBe('OCCUPIED')

    const endedAttempt = await createAttempt(invoiceId)
    await prisma.tenancy.update({ where: { id: tenancyId }, data: { status: 'ENDED' } })

    const endedResult = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(endedAttempt),
    )

    expect(endedResult).toMatchObject({ outcome: 'REFUND_QUEUED', reason: 'TENANCY_ENDED' })
    expect(await prisma.paymentRefund.count()).toBe(2)
    expect(await countPaymentEmails()).toBe(0)
  })

  it('refunds when the owner already recorded the invoice manually', async () => {
    const { invoiceId, tenancyId } = await createSettlementFixture()
    const kos = await prisma.tenancy.findUniqueOrThrow({
      where: { id: tenancyId },
      select: {
        room: {
          select: { kosId: true, kos: { select: { owner: { select: { userId: true } } } } },
        },
      },
    })
    const payment = await createAttempt(invoiceId)
    await lapseAttempts(invoiceId)
    await callerFor(kos.room.kos.owner.userId).payment.recordManual(
      await cash(kos.room.kosId, invoiceId),
    )

    const result = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(payment),
    )

    expect(result).toMatchObject({ outcome: 'REFUND_QUEUED', reason: 'INVOICE_ALREADY_PAID' })
    expect(await prisma.paymentRefund.count({ where: { paymentId: payment.id } })).toBe(1)
    expect(await prisma.payment.count({ where: { invoiceId, status: 'PAID' } })).toBe(1)
  })

  it('settles a later monthly invoice without touching the tenancy', async () => {
    const { tenancyId } = await createSettlementFixture()
    await prisma.tenancy.update({
      where: { id: tenancyId },
      data: { status: 'ACTIVE', expiresAt: null },
    })
    const laterInvoice = await prisma.invoice.create({
      data: {
        tenancyId,
        periodStart: new Date(),
        dueDate: new Date(Date.now() + 86_400_000),
        amount: 100,
        rentAmount: 100,
        discountAmount: 0,
        applicationFeeAmount: 0,
        ownerReceivableAmount: 100,
        gatewayFeeBearer: 'PLATFORM',
      },
    })
    const before = await prisma.invoice.count({ where: { tenancyId } })
    const payment = await createAttempt(laterInvoice.id)

    const result = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(payment),
    )

    expect(result.outcome).toBe('SETTLED')
    expect(await prisma.invoice.count({ where: { tenancyId } })).toBe(before)
    expect(
      (await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })).status,
    ).toBe('ACTIVE')
  })

  it('treats repeated events on refund states as duplicates with a single refund row', async () => {
    const { invoiceId, tenancyId } = await createSettlementFixture()
    const payment = await createAttempt(invoiceId)
    await prisma.tenancy.update({
      where: { id: tenancyId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })

    await applyPaymentEventTx(prisma, buildSettlementOptions(), buildCompletedEvent(payment))
    const pendingDuplicate = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(payment),
    )
    expect(pendingDuplicate.outcome).toBe('DUPLICATE')

    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'REFUNDED' } })
    const refundedDuplicate = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildCompletedEvent(payment),
    )
    expect(refundedDuplicate.outcome).toBe('DUPLICATE')
    expect(await prisma.paymentRefund.count()).toBe(1)
  })
})

describe('applyPaymentEvent: expired', () => {
  it('expires a live attempt, ignores a paid one, and leaves the invoice payable', async () => {
    const { student, invoiceId } = await createSettlementFixture()
    const payment = await createAttempt(invoiceId)
    const providerSessionId = requireValue(payment.providerSessionId, 'providerSessionId')
    const buildExpiredEvent = (id: string, sessionId: string): NormalizedPaymentEvent => ({
      kind: 'SESSION_EXPIRED',
      referenceId: id,
      providerBusinessId: BUSINESS_ID,
      amount: payment.amount,
      currency: 'IDR',
      occurredAt: new Date(),
      providerSessionId: sessionId,
    })

    const expiredResult = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildExpiredEvent(payment.id, providerSessionId),
    )

    expect(expiredResult.outcome).toBe('EXPIRED')
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('EXPIRED')
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status,
    ).toBe('UNPAID')

    const ignoredResult = await applyPaymentEventTx(
      prisma,
      buildSettlementOptions(),
      buildExpiredEvent(payment.id, providerSessionId),
    )
    expect(ignoredResult.outcome).toBe('IGNORED')
    expect(
      (await callerFor(student.id, { isDemo: true }).payment.start({ invoiceId })).kind,
    ).toBe('DEMO')
  })
})
