import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { startPaymentAttempt } from '../../src/payment/attempts.ts'
import { MockPaymentProvider } from '../../src/payment/mock.ts'
import { applyPaymentEventTx } from '../../src/payment/settlement.ts'
import {
  approveApplication,
  callerFor,
  cash,
  newStudent,
  prisma,
  TEST_BUSINESS_ID,
} from '../helpers.ts'
import { makeKos } from './gap-helpers.ts'

beforeEach(() => resetDb(prisma))
afterEach(() => {
  vi.useRealTimers()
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

interface ActiveLeaseOptions {
  month2Due?: string
  month3Due?: string
  now?: Date
  rent?: number
}

async function activeLeaseWithMonths(options: ActiveLeaseOptions = {}) {
  const now = options.now ?? new Date()
  const today = todayWIB(now)
  const rent = options.rent ?? 1_800_000
  const kosFixture = await makeKos([{ n: '101', type: 'Standar', price: rent }], {
    applicationFee: 25_000,
    studentDiscountAmount: 0,
  })
  const ownerCaller = callerFor(kosFixture.ownerUserId)
  const room = kosFixture.room('101')
  const student = await newStudent()
  const approved = await approveApplication(student.id, room.id, {
    startDate: addDays(today, 2),
    durationMonths: 3,
  })
  const firstPaid = await ownerCaller.payment.recordManual(
    await cash(kosFixture.kos.id, approved.invoiceId),
  )
  const invoices = await prisma.invoice.findMany({
    where: { tenancyId: approved.tenancyId },
    orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
  })
  expect(invoices).toHaveLength(3)

  const firstInvoice = requireValue(invoices[0], 'first month invoice')
  const secondInvoice = requireValue(invoices[1], 'second month invoice')
  const thirdInvoice = requireValue(invoices[2], 'third month invoice')
  const firstDue = addDays(today, -35)
  const secondDue = options.month2Due ?? addDays(today, -5)
  const thirdDue = options.month3Due ?? addDays(today, 25)

  await prisma.invoice.update({
    where: { id: firstInvoice.id },
    data: {
      periodStart: new Date(`${firstDue}T00:00:00Z`),
      dueDate: new Date(`${firstDue}T00:00:00Z`),
    },
  })
  await prisma.invoice.update({
    where: { id: secondInvoice.id },
    data: {
      periodStart: new Date(`${secondDue}T00:00:00Z`),
      dueDate: new Date(`${secondDue}T00:00:00Z`),
    },
  })
  await prisma.invoice.update({
    where: { id: thirdInvoice.id },
    data: {
      periodStart: new Date(`${thirdDue}T00:00:00Z`),
      dueDate: new Date(`${thirdDue}T00:00:00Z`),
    },
  })

  return {
    kosFixture,
    ownerCaller,
    room,
    student,
    tenancyId: approved.tenancyId,
    firstPaid,
    firstInvoice,
    secondInvoice,
    thirdInvoice,
    rent,
  }
}

describe('owner.tenancy.endPreview', () => {
  it('separates arrears (dueDate <= todayWIB) from future unpaid months, respecting the WIB date boundary', async () => {
    const wibMidnightPlus = new Date('2026-11-25T17:30:00Z')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(wibMidnightPlus)
    expect(todayWIB(new Date())).toBe('2026-11-26')

    const { kosFixture, ownerCaller, tenancyId, secondInvoice } = await activeLeaseWithMonths({
      now: wibMidnightPlus,
      month2Due: '2026-11-26',
      month3Due: '2026-11-27',
    })
    const preview = await ownerCaller.owner.tenancy.endPreview({
      kosId: kosFixture.kos.id,
      tenancyId,
    })

    expect(preview).toEqual({
      arrears: [
        {
          invoiceId: secondInvoice.id,
          periodStart: '2026-11-26',
          dueDate: '2026-11-26',
          amount: 1_800_000,
        },
      ],
      arrearsTotal: 1_800_000,
      futureUnpaidCount: 1,
    })

    vi.setSystemTime(new Date('2026-11-25T16:30:00Z'))
    expect(todayWIB(new Date())).toBe('2026-11-25')
    const previewBeforeMidnight = await ownerCaller.owner.tenancy.endPreview({
      kosId: kosFixture.kos.id,
      tenancyId,
    })

    expect(previewBeforeMidnight).toEqual({
      arrears: [],
      arrearsTotal: 0,
      futureUnpaidCount: 2,
    })
  })
})

describe('owner.tenancy.end, board formerTenantArrears, MyKos billingState, and post-end manual pay', () => {
  it('ends as before when there are no arrears; future months are NOT_BILLED and PAID history stays untouched', async () => {
    const today = todayWIB(new Date())
    const {
      kosFixture,
      ownerCaller,
      tenancyId,
      student,
      firstPaid,
      firstInvoice,
      secondInvoice,
      thirdInvoice,
    } = await activeLeaseWithMonths({
      month2Due: addDays(today, 10),
      month3Due: addDays(today, 40),
    })

    await ownerCaller.owner.tenancy.end({ kosId: kosFixture.kos.id, tenancyId })

    const endedTenancy = await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })
    const storedFirst = await prisma.invoice.findUniqueOrThrow({ where: { id: firstInvoice.id } })
    const storedSecond = await prisma.invoice.findUniqueOrThrow({ where: { id: secondInvoice.id } })
    const storedThird = await prisma.invoice.findUniqueOrThrow({ where: { id: thirdInvoice.id } })
    expect(endedTenancy.status).toBe('ENDED')
    expect(storedFirst.status).toBe('PAID')
    expect(storedSecond.status).toBe('UNPAID')
    expect(storedThird.status).toBe('UNPAID')

    const board = await ownerCaller.owner.board({ kosId: kosFixture.kos.id })
    expect(board.summary.overdueAmount).toBe(0)
    expect(board.summary.formerTenantArrears).toEqual([])
    expect(board.summary.formerTenantArrearsTotal).toBe(0)

    const tenancies = await callerFor(student.id).booking.mine()
    const mine = requireValue(
      tenancies.find((tenancy) => tenancy.id === tenancyId),
      'student tenancy',
    )
    expect(mine.invoices.map((invoice) => invoice.billingState)).toEqual([
      'PAID',
      'NOT_BILLED',
      'NOT_BILLED',
    ])
    expect(mine.invoices.every((invoice) => !invoice.canPay)).toBe(true)

    const receipt = await callerFor(student.id).kuitansi.get({
      receiptNo: firstPaid.receiptNumber,
    })
    expect(receipt.status).toBe('PAID')
    const manualPayError = await captureTrpcError(
      ownerCaller.payment.recordManual(await cash(kosFixture.kos.id, secondInvoice.id)),
    )
    expect(manualPayError?.code).toBe('CONFLICT')
  })

  it('refuses ending with arrears when arrears choice is missing (CONFLICT naming the total) and leaves tenancy ACTIVE', async () => {
    const { kosFixture, ownerCaller, tenancyId, secondInvoice } = await activeLeaseWithMonths()

    const endError = await captureTrpcError(
      ownerCaller.owner.tenancy.end({ kosId: kosFixture.kos.id, tenancyId }),
    )

    expect(endError?.code).toBe('CONFLICT')
    expect(endError?.message).toContain('1.800.000')
    expect((await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })).status).toBe(
      'ACTIVE',
    )
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: secondInvoice.id } })).status,
    ).toBe('UNPAID')
  })

  it('KEEP: leaves past-due invoice UNPAID, lists it in formerTenantArrears (separate from overdueAmount), exposes OVERDUE in MyKos, and accepts manual payment afterwards', async () => {
    const {
      kosFixture,
      ownerCaller,
      tenancyId,
      student,
      firstPaid,
      firstInvoice,
      secondInvoice,
      thirdInvoice,
    } = await activeLeaseWithMonths()
    const secondDue = (
      await prisma.invoice.findUniqueOrThrow({ where: { id: secondInvoice.id } })
    ).dueDate
      .toISOString()
      .slice(0, 10)

    await ownerCaller.owner.tenancy.end({
      kosId: kosFixture.kos.id,
      tenancyId,
      arrears: 'KEEP',
    })

    expect((await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })).status).toBe(
      'ENDED',
    )
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: firstInvoice.id } })).status,
    ).toBe('PAID')
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: secondInvoice.id } })).status,
    ).toBe('UNPAID')

    const board = await ownerCaller.owner.board({ kosId: kosFixture.kos.id })
    expect(board.summary.overdueAmount).toBe(0)
    expect(board.summary.formerTenantArrearsTotal).toBe(1_800_000)
    expect(board.summary.formerTenantArrears).toEqual([
      {
        tenancyId,
        roomNumber: '101',
        tenantName: student.name,
        amount: 1_800_000,
        oldestDueDate: secondDue,
        invoices: [
          {
            invoiceId: secondInvoice.id,
            periodStart: secondDue,
            dueDate: secondDue,
            amount: 1_800_000,
          },
        ],
      },
    ])

    const tenancies = await callerFor(student.id).booking.mine()
    const mine = requireValue(
      tenancies.find((tenancy) => tenancy.id === tenancyId),
      'student tenancy',
    )
    const secondMineInvoice = requireValue(mine.invoices[1], 'second invoice in booking.mine')
    expect(mine.invoices.map((invoice) => invoice.billingState)).toEqual([
      'PAID',
      'OVERDUE',
      'NOT_BILLED',
    ])
    expect(secondMineInvoice.canPay).toBe(false)

    const onlinePayError = await captureTrpcError(
      startPaymentAttempt(prisma, new MockPaymentProvider(), student.id, secondInvoice.id),
    )
    expect(onlinePayError?.code).toBe('CONFLICT')

    const futurePayError = await captureTrpcError(
      ownerCaller.payment.recordManual(await cash(kosFixture.kos.id, thirdInvoice.id)),
    )
    expect(futurePayError?.code).toBe('CONFLICT')

    const paidArrear = await ownerCaller.payment.recordManual(
      await cash(kosFixture.kos.id, secondInvoice.id, {
        method: 'BANK_TRANSFER',
        reference: 'TRF-ARREAR-1',
      }),
    )
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: secondInvoice.id } })).status,
    ).toBe('PAID')
    expect((await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })).status).toBe(
      'ENDED',
    )

    const boardAfter = await ownerCaller.owner.board({ kosId: kosFixture.kos.id })
    expect(boardAfter.summary.formerTenantArrears).toEqual([])
    expect(boardAfter.summary.formerTenantArrearsTotal).toBe(0)
    expect(
      (await callerFor(student.id).kuitansi.get({ receiptNo: paidArrear.receiptNumber })).status,
    ).toBe('PAID')
    expect(
      (await callerFor(student.id).kuitansi.get({ receiptNo: firstPaid.receiptNumber })).status,
    ).toBe('PAID')
  })

  it('WAIVE: requires a 5-200 char reason, marks arrears WAIVED with audit fields, excludes from all totals, blocks Kuitansi & payments, keeps PAID history', async () => {
    const {
      kosFixture,
      ownerCaller,
      tenancyId,
      student,
      firstPaid,
      firstInvoice,
      secondInvoice,
      thirdInvoice,
    } = await activeLeaseWithMonths()

    const missingReasonError = await captureTrpcError(
      ownerCaller.owner.tenancy.end({ kosId: kosFixture.kos.id, tenancyId, arrears: 'WAIVE' }),
    )
    const shortReasonError = await captureTrpcError(
      ownerCaller.owner.tenancy.end({
        kosId: kosFixture.kos.id,
        tenancyId,
        arrears: 'WAIVE',
        waiverReason: '  abc  ',
      }),
    )
    const longReasonError = await captureTrpcError(
      ownerCaller.owner.tenancy.end({
        kosId: kosFixture.kos.id,
        tenancyId,
        arrears: 'WAIVE',
        waiverReason: 'x'.repeat(201),
      }),
    )
    expect(missingReasonError?.code).toBe('BAD_REQUEST')
    expect(shortReasonError?.code).toBe('BAD_REQUEST')
    expect(longReasonError?.code).toBe('BAD_REQUEST')

    const reason = 'Penyewa sudah pindah mendadak dan pemilik setuju menghapus tunggakan.'
    await ownerCaller.owner.tenancy.end({
      kosId: kosFixture.kos.id,
      tenancyId,
      arrears: 'WAIVE',
      waiverReason: `  ${reason}  `,
    })

    const waivedInvoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: secondInvoice.id },
    })
    expect(waivedInvoice.status).toBe('WAIVED')
    expect(waivedInvoice.waivedAt).toBeInstanceOf(Date)
    expect(waivedInvoice.waivedById).toBe(kosFixture.ownerUserId)
    expect(waivedInvoice.waiverReason).toBe(reason)
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: firstInvoice.id } })).status,
    ).toBe('PAID')
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: thirdInvoice.id } })).status,
    ).toBe('UNPAID')

    const board = await ownerCaller.owner.board({ kosId: kosFixture.kos.id })
    expect(board.summary.overdueAmount).toBe(0)
    expect(board.summary.formerTenantArrears).toEqual([])
    expect(board.summary.formerTenantArrearsTotal).toBe(0)
    expect(board.summary.collectedThisMonth).toBe(0)

    const tenancies = await callerFor(student.id).booking.mine()
    const mine = requireValue(
      tenancies.find((tenancy) => tenancy.id === tenancyId),
      'student tenancy',
    )
    expect(mine.invoices.map((invoice) => invoice.billingState)).toEqual([
      'PAID',
      'WAIVED',
      'NOT_BILLED',
    ])
    expect(mine.invoices[1]).toMatchObject({
      status: 'WAIVED',
      waiverReason: reason,
      canPay: false,
      receiptNo: null,
      receiptNumber: null,
    })

    const payWaivedError = await captureTrpcError(
      ownerCaller.payment.recordManual(await cash(kosFixture.kos.id, secondInvoice.id)),
    )
    const payPaidError = await captureTrpcError(
      ownerCaller.payment.recordManual(await cash(kosFixture.kos.id, firstInvoice.id)),
    )
    const onlineWaivedError = await captureTrpcError(
      startPaymentAttempt(prisma, new MockPaymentProvider(), student.id, secondInvoice.id),
    )
    expect(payWaivedError?.code).toBe('CONFLICT')
    expect(payPaidError?.code).toBe('CONFLICT')
    expect(onlineWaivedError?.code).toBe('CONFLICT')

    const strayPayment = await prisma.payment.create({
      data: {
        invoiceId: secondInvoice.id,
        provider: 'XENDIT',
        status: 'PENDING',
        amount: secondInvoice.amount,
        providerSessionId: 'ps_waived',
        providerBusinessId: TEST_BUSINESS_ID,
      },
    })
    const settled = await applyPaymentEventTx(
      prisma,
      { provider: 'XENDIT', expectedBusinessId: TEST_BUSINESS_ID },
      {
        kind: 'SESSION_COMPLETED',
        referenceId: strayPayment.id,
        providerBusinessId: TEST_BUSINESS_ID,
        amount: secondInvoice.amount,
        currency: 'IDR',
        occurredAt: new Date(),
        providerSessionId: 'ps_waived',
        providerPaymentRequestId: 'pr_waived',
        providerPaymentId: 'py_waived',
      },
    )
    const strayReceiptError = await captureTrpcError(
      callerFor(student.id).kuitansi.get({ receiptNo: strayPayment.receiptNo }),
    )

    expect(settled).toMatchObject({ outcome: 'REFUND_QUEUED', reason: 'INVOICE_WAIVED' })
    expect(strayReceiptError?.code).toBe('NOT_FOUND')
    expect(
      (await callerFor(student.id).kuitansi.get({ receiptNo: firstPaid.receiptNumber })).status,
    ).toBe('PAID')
  })

  it('future unpaid months of an ended lease never turn into overdue debt, formerTenantArrears, or manual-payable invoices as time advances', async () => {
    const startNow = new Date('2026-11-25T05:00:00Z')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(startNow)

    const clean = await activeLeaseWithMonths({
      now: startNow,
      month2Due: '2026-12-05',
      month3Due: '2027-01-04',
    })
    await clean.ownerCaller.owner.tenancy.end({
      kosId: clean.kosFixture.kos.id,
      tenancyId: clean.tenancyId,
    })

    const kept = await activeLeaseWithMonths({
      now: startNow,
      month2Due: '2026-11-20',
      month3Due: '2026-12-20',
    })
    await kept.ownerCaller.owner.tenancy.end({
      kosId: kept.kosFixture.kos.id,
      tenancyId: kept.tenancyId,
      arrears: 'KEEP',
    })

    vi.setSystemTime(new Date('2027-01-09T05:00:00Z'))

    const cleanTenancies = await callerFor(clean.student.id).booking.mine()
    const cleanMine = requireValue(
      cleanTenancies.find((tenancy) => tenancy.id === clean.tenancyId),
      'clean ended tenancy',
    )
    expect(cleanMine.invoices.map((invoice) => invoice.billingState)).toEqual([
      'PAID',
      'NOT_BILLED',
      'NOT_BILLED',
    ])

    const cleanBoard = await clean.ownerCaller.owner.board({ kosId: clean.kosFixture.kos.id })
    expect(cleanBoard.summary.formerTenantArrears).toEqual([])
    expect(cleanBoard.summary.formerTenantArrearsTotal).toBe(0)
    expect(cleanBoard.summary.overdueAmount).toBe(0)

    const cleanSecondError = await captureTrpcError(
      clean.ownerCaller.payment.recordManual(
        await cash(clean.kosFixture.kos.id, clean.secondInvoice.id),
      ),
    )
    const cleanThirdError = await captureTrpcError(
      clean.ownerCaller.payment.recordManual(
        await cash(clean.kosFixture.kos.id, clean.thirdInvoice.id),
      ),
    )
    expect(cleanSecondError?.code).toBe('CONFLICT')
    expect(cleanThirdError?.code).toBe('CONFLICT')

    const keptTenancies = await callerFor(kept.student.id).booking.mine()
    const keptMine = requireValue(
      keptTenancies.find((tenancy) => tenancy.id === kept.tenancyId),
      'kept arrears tenancy',
    )
    expect(keptMine.invoices.map((invoice) => invoice.billingState)).toEqual([
      'PAID',
      'OVERDUE',
      'NOT_BILLED',
    ])

    const keptBoard = await kept.ownerCaller.owner.board({ kosId: kept.kosFixture.kos.id })
    expect(keptBoard.summary.formerTenantArrears).toHaveLength(1)
    const keptArrearRow = requireValue(
      keptBoard.summary.formerTenantArrears[0],
      'former tenant arrear row',
    )
    expect(keptArrearRow.invoices.map((invoice) => invoice.invoiceId)).toEqual([
      kept.secondInvoice.id,
    ])
    expect(keptBoard.summary.formerTenantArrearsTotal).toBe(kept.rent)

    const keptThirdError = await captureTrpcError(
      kept.ownerCaller.payment.recordManual(
        await cash(kept.kosFixture.kos.id, kept.thirdInvoice.id),
      ),
    )
    expect(keptThirdError?.code).toBe('CONFLICT')

    const paidSecondInvoice = await kept.ownerCaller.payment.recordManual(
      await cash(kept.kosFixture.kos.id, kept.secondInvoice.id),
    )
    expect(paidSecondInvoice.receiptNo).toMatch(/^KB\//)
  })
})
