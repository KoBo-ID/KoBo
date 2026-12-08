import { addDays, addMonths, formatReceiptNo, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { applyPaymentEventTx } from '../../src/payment/settlement.ts'
import {
  approveApplication,
  caller,
  callerFor,
  cash,
  createPendingMockPayment,
  DEMO_STUDENT_ID,
  newStudent,
  prisma,
  TEST_BUSINESS_ID,
  vacantRoom,
} from '../helpers.ts'

const ONE_MINUTE_MS = 60_000

beforeEach(() => resetDb(prisma))

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`)
  }

  return value
}

async function errorCode(promise: Promise<unknown>) {
  try {
    await promise
    return undefined
  } catch (error) {
    return (error as TRPCError).code
  }
}

async function findOwnerUserId(kosId: string) {
  const owner = await prisma.ownerProfile.findFirstOrThrow({
    where: { kos: { some: { id: kosId } } },
  })
  return owner.userId
}

async function createPaidReceipt() {
  const room = await vacantRoom()
  const booked = await approveApplication(DEMO_STUDENT_ID, room.id, {
    startDate: addDays(todayWIB(new Date()), 2),
    durationMonths: 3,
  })
  const ownerId = await findOwnerUserId(room.kosId)
  const paid = await callerFor(ownerId).payment.recordManual(
    await cash(room.kosId, booked.invoiceId),
  )

  return { room, booked, paid, ownerId }
}

describe('kuitansi.get', () => {
  it('lets the paying tenant read everything the receipt shows', async () => {
    const { room, booked, paid } = await createPaidReceipt()

    const receipt = await callerFor(DEMO_STUDENT_ID).kuitansi.get({
      receiptNo: paid.receiptNumber,
    })
    const paymentRow = await prisma.payment.findUniqueOrThrow({ where: { id: paid.paymentId } })
    const paidAt = requireValue(paymentRow.paidAt, 'payment paidAt')

    expect(receipt).toMatchObject({
      receiptNumber: paid.receiptNumber,
      receiptNo: formatReceiptNo(paid.receiptNumber, paidAt),
      method: 'MANUAL',
      amount: booked.invoice.amount,
      payer: { name: 'Dimas Pratama' },
      kos: { id: room.kosId, name: room.kos.name },
      room: { roomNumber: room.roomNumber },
    })
    expect(receipt.paidAt).toBe(paidAt.toISOString())
    expect(receipt.period.dueDate).toBe(addDays(todayWIB(new Date()), 2))
    expect(receipt.owner.name).toBeTruthy()
    expect(receipt.status).toBe('PAID')
    expect(receipt.breakdown.total).toBe(booked.invoice.amount)
    expect(
      receipt.breakdown.rent + receipt.breakdown.applicationFee - receipt.breakdown.discount,
    ).toBe(receipt.breakdown.total)
    expect(receipt.period.periodEnd).toBe(addDays(addMonths(receipt.period.periodStart, 1), -1))
    expect(receipt.kos.city).toBeTruthy()
    expect(receipt.reference).toBeNull()
  })

  it('shows a refunded receipt as REFUNDED, and keeps a refund-in-progress one PAID', async () => {
    const { paid, ownerId } = await createPaidReceipt()

    await prisma.payment.update({
      where: { id: paid.paymentId },
      data: { status: 'REFUND_PENDING' },
    })
    const pendingRefundReceipt = await callerFor(ownerId).kuitansi.get({
      receiptNo: paid.receiptNumber,
    })

    expect(pendingRefundReceipt.status).toBe('PAID')

    await prisma.payment.update({
      where: { id: paid.paymentId },
      data: { status: 'REFUNDED', refundedAt: new Date() },
    })
    const refundedReceipt = await callerFor(ownerId).kuitansi.get({
      receiptNo: paid.receiptNumber,
    })

    expect(refundedReceipt.status).toBe('REFUNDED')
  })

  it('lets the owner of the kos read it', async () => {
    const { paid, ownerId } = await createPaidReceipt()

    const receipt = await callerFor(ownerId).kuitansi.get({ receiptNo: paid.receiptNumber })

    expect(receipt.receiptNumber).toBe(paid.receiptNumber)
  })

  it('reports MOCK for a simulated payment without leaking internal mock payment ids', async () => {
    const room = await vacantRoom()
    const studentCaller = callerFor(DEMO_STUDENT_ID, { isDemo: true })
    const booked = await approveApplication(DEMO_STUDENT_ID, room.id, {
      startDate: addDays(todayWIB(new Date()), 2),
      durationMonths: 2,
    })
    const payment = await createPendingMockPayment(booked.invoiceId)

    await studentCaller.payment.simulate({ paymentId: payment.id })
    const paymentRow = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })
    const receipt = await studentCaller.kuitansi.get({ receiptNo: paymentRow.receiptNo })

    expect(receipt.method).toBe('MOCK')
    expect(receipt.reference).toBeNull()
  })

  it('exposes the Xendit payment reference on a settled Xendit receipt', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    const booked = await approveApplication(student.id, room.id, {
      startDate: addDays(todayWIB(new Date()), 2),
      durationMonths: 2,
    })
    const payment = await prisma.payment.create({
      data: {
        invoiceId: booked.invoiceId,
        provider: 'XENDIT',
        status: 'PENDING',
        amount: booked.invoice.amount,
        providerSessionId: 'ps_kui',
        providerBusinessId: TEST_BUSINESS_ID,
      },
    })

    await applyPaymentEventTx(
      prisma,
      { provider: 'XENDIT', expectedBusinessId: TEST_BUSINESS_ID },
      {
        kind: 'SESSION_COMPLETED',
        referenceId: payment.id,
        providerBusinessId: TEST_BUSINESS_ID,
        amount: booked.invoice.amount,
        currency: 'IDR',
        occurredAt: new Date(),
        providerSessionId: 'ps_kui',
        providerPaymentRequestId: 'pr_kui_1',
        providerPaymentId: 'py_kui_1',
      },
    )
    const receipt = await callerFor(student.id).kuitansi.get({ receiptNo: payment.receiptNo })

    expect(receipt.method).toBe('XENDIT')
    expect(receipt.reference).toBe('py_kui_1')
  })

  it('refuses a kuitansi for an unfulfilled late or duplicate refund payment', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    const booked = await approveApplication(student.id, room.id, {
      startDate: addDays(todayWIB(new Date()), 2),
      durationMonths: 2,
    })
    await prisma.tenancy.update({
      where: { id: booked.tenancyId },
      data: { expiresAt: new Date(Date.now() - ONE_MINUTE_MS) },
    })
    const latePayment = await prisma.payment.create({
      data: {
        invoiceId: booked.invoiceId,
        provider: 'XENDIT',
        status: 'PENDING',
        amount: booked.invoice.amount,
        providerSessionId: 'ps_late_kui',
        providerBusinessId: TEST_BUSINESS_ID,
      },
    })
    await applyPaymentEventTx(
      prisma,
      { provider: 'XENDIT', expectedBusinessId: TEST_BUSINESS_ID },
      {
        kind: 'SESSION_COMPLETED',
        referenceId: latePayment.id,
        providerBusinessId: TEST_BUSINESS_ID,
        amount: booked.invoice.amount,
        currency: 'IDR',
        occurredAt: new Date(),
        providerSessionId: 'ps_late_kui',
        providerPaymentRequestId: 'pr_late_kui',
        providerPaymentId: 'py_late_kui',
      },
    )

    expect(
      await errorCode(
        callerFor(student.id).kuitansi.get({ receiptNo: latePayment.receiptNo }),
      ),
    ).toBe('NOT_FOUND')

    const { booked: paidBooked, ownerId } = await createPaidReceipt()
    const duplicatePayment = await prisma.payment.create({
      data: {
        invoiceId: paidBooked.invoiceId,
        provider: 'XENDIT',
        status: 'PENDING',
        amount: paidBooked.invoice.amount,
        providerSessionId: 'ps_dup_kui',
        providerBusinessId: TEST_BUSINESS_ID,
      },
    })
    await applyPaymentEventTx(
      prisma,
      { provider: 'XENDIT', expectedBusinessId: TEST_BUSINESS_ID },
      {
        kind: 'SESSION_COMPLETED',
        referenceId: duplicatePayment.id,
        providerBusinessId: TEST_BUSINESS_ID,
        amount: paidBooked.invoice.amount,
        currency: 'IDR',
        occurredAt: new Date(),
        providerSessionId: 'ps_dup_kui',
        providerPaymentRequestId: 'pr_dup_kui',
        providerPaymentId: 'py_dup_kui',
      },
    )

    expect(
      await errorCode(
        callerFor(ownerId).kuitansi.get({ receiptNo: duplicatePayment.receiptNo }),
      ),
    ).toBe('NOT_FOUND')
  })

  it(
    'refuses any other signed-in user and another owner with NOT_FOUND (same as a missing receipt)',
    async () => {
    const { room, paid } = await createPaidReceipt()
    const otherOwner = await prisma.ownerProfile.findFirstOrThrow({
      where: { id: { not: room.kos.ownerId } },
    })

    expect(
      await errorCode(
        callerFor('user-student-5').kuitansi.get({ receiptNo: paid.receiptNumber }),
      ),
    ).toBe('NOT_FOUND')
    expect(
      await errorCode(
        callerFor(otherOwner.userId).kuitansi.get({ receiptNo: paid.receiptNumber }),
      ),
    ).toBe('NOT_FOUND')
  })

  it('is NOT_FOUND for an unknown number and for a payment that is not paid', async () => {
    const room = await vacantRoom()
    const booked = await approveApplication(DEMO_STUDENT_ID, room.id, {
      startDate: addDays(todayWIB(new Date()), 2),
      durationMonths: 2,
    })
    const pendingPayment = await createPendingMockPayment(booked.invoiceId)

    expect(
      await errorCode(callerFor(DEMO_STUDENT_ID).kuitansi.get({ receiptNo: 999999 })),
    ).toBe('NOT_FOUND')
    expect(
      await errorCode(
        callerFor(DEMO_STUDENT_ID).kuitansi.get({ receiptNo: pendingPayment.receiptNo }),
      ),
    ).toBe('NOT_FOUND')
  })

  it('requires a session', async () => {
    const { paid } = await createPaidReceipt()
    expect(await errorCode(caller.kuitansi.get({ receiptNo: paid.receiptNumber }))).toBe(
      'UNAUTHORIZED',
    )
  })
})
