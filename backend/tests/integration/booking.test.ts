import { addDays, addMonths, formatReceiptNo, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import {
  approveApplication,
  caller,
  callerFor,
  createPendingMockPayment,
  DEMO_STUDENT_ID,
  newStudent,
  prisma,
  settleMock,
  vacantRoom,
} from '../helpers.ts'

beforeEach(() => resetDb(prisma))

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

function startDate() {
  return addDays(todayWIB(new Date()), 3)
}

describe('booking router', () => {
  it('does not expose a direct create mutation that bypasses owner approval', () => {
    expect('create' in caller.booking).toBe(false)
  })
})

describe('room status reads', () => {
  it('an expired hold reads as vacant in kos.detail and counts as available in kos.search', async () => {
    const room = await vacantRoom()
    const before = await caller.kos.detail({ id: room.kosId })
    const searchBefore = await caller.kos.search({})
    const availableBefore = requireValue(
      searchBefore.find((listing) => listing.id === room.kosId),
      'kos in search results',
    ).availableRooms

    const tenancy = await prisma.tenancy.create({
      data: {
        roomId: room.id,
        userId: DEMO_STUDENT_ID,
        status: 'PENDING',
        startDate: new Date(),
        durationMonths: 6,
        expiresAt: new Date(Date.now() + 3600_000),
      },
    })
    const duringDetail = await caller.kos.detail({ id: room.kosId })
    const duringRoom = requireValue(
      duringDetail.rooms.find((roomItem) => roomItem.id === room.id),
      'booked room in kos.detail',
    )
    const duringSearch = await caller.kos.search({})
    const duringKos = requireValue(
      duringSearch.find((listing) => listing.id === room.kosId),
      'kos in search during hold',
    )
    expect(duringRoom.status).toBe('booking')
    expect(duringKos.availableRooms).toBe(availableBefore - 1)

    await prisma.tenancy.update({
      where: { id: tenancy.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    const after = await caller.kos.detail({ id: room.kosId })
    const afterRoom = requireValue(
      after.rooms.find((roomItem) => roomItem.id === room.id),
      'room after hold expiry',
    )
    const afterSearch = await caller.kos.search({})
    const afterKos = requireValue(
      afterSearch.find((listing) => listing.id === room.kosId),
      'kos in search after expiry',
    )
    expect(afterRoom.status).toBe('vacant')
    expect(after.availableRooms).toBe(before.availableRooms)
    expect(afterKos.availableRooms).toBe(availableBefore)
  })

  it('an ACTIVE tenancy whose invoice fell due yesterday (WIB) reads as overdue', async () => {
    const room = await vacantRoom()
    const today = todayWIB(new Date())
    const tenancy = await prisma.tenancy.create({
      data: {
        roomId: room.id,
        userId: DEMO_STUDENT_ID,
        status: 'ACTIVE',
        startDate: new Date(),
        durationMonths: 6,
      },
    })
    await prisma.invoice.create({
      data: {
        tenancyId: tenancy.id,
        periodStart: new Date(`${addMonths(today, -1)}T00:00:00Z`),
        dueDate: new Date(`${addDays(today, -1)}T00:00:00Z`),
        amount: 1,
        rentAmount: 1,
        discountAmount: 0,
        applicationFeeAmount: 0,
        ownerReceivableAmount: 1,
        gatewayFeeBearer: 'PLATFORM',
        status: 'UNPAID',
      },
    })

    const detail = await caller.kos.detail({ id: room.kosId })
    const detailRoom = requireValue(
      detail.rooms.find((roomItem) => roomItem.id === room.id),
      'overdue room in kos.detail',
    )

    expect(detailRoom.status).toBe('overdue')
  })
})

describe('booking.mine and payment.status', () => {
  it('lists my tenancies with kos, room, invoices and derived status', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    const studentCaller = callerFor(student.id)
    expect(await studentCaller.booking.mine()).toEqual([])

    const approved = await approveApplication(student.id, room.id, {
      startDate: startDate(),
      durationMonths: 3,
    })

    const [pending] = await studentCaller.booking.mine()
    expect(pending).toMatchObject({
      id: approved.tenancyId,
      status: 'PENDING',
      derivedStatus: 'booking',
      durationMonths: 3,
      startDate: startDate(),
    })
    expect(pending.kos).toMatchObject({ id: room.kosId, name: room.kos.name })
    expect(pending.room).toMatchObject({ id: room.id, roomNumber: room.roomNumber })
    expect(pending.invoices).toHaveLength(1)
    expect(pending.invoices[0]).toMatchObject({
      status: 'UNPAID',
      dueDate: startDate(),
      amount: approved.invoice.amount,
      receiptNo: null,
    })
    expect(pending.invoices[0]).toMatchObject({
      activePayment: null,
      latestPayment: null,
      canPay: true,
    })

    const payment = await createPendingMockPayment(approved.invoiceId)
    await settleMock(payment.id)
    const [active] = await studentCaller.booking.mine()
    expect(active).toMatchObject({ status: 'ACTIVE', derivedStatus: 'paid' })
    expect(active.invoices).toHaveLength(3)

    const paidInvoices = active.invoices.filter((invoice) => invoice.status === 'PAID')
    expect(paidInvoices).toHaveLength(1)
    const storedPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })
    const paidAt = requireValue(storedPayment.paidAt, 'payment paidAt')
    expect(paidInvoices[0].receiptNo).toBe(formatReceiptNo(storedPayment.receiptNo, paidAt))
    expect(paidInvoices[0].receiptNumber).toBe(storedPayment.receiptNo)
    expect(active.invoices.map((invoice) => invoice.dueDate)).toEqual([
      startDate(),
      addMonths(startDate(), 1),
      addMonths(startDate(), 2),
    ])

    const storedInvoices = await prisma.invoice.findMany({
      where: { tenancyId: approved.tenancyId },
      orderBy: { dueDate: 'asc' },
    })
    expect(storedInvoices.slice(1)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          amount: room.priceMonthly,
          rentAmount: room.priceMonthly,
          discountAmount: 0,
          applicationFeeAmount: 0,
          ownerReceivableAmount: room.priceMonthly,
          gatewayFeeBearer: 'PLATFORM',
        }),
      ]),
    )
  })

  it("never shows someone else's tenancies", async () => {
    const room = await vacantRoom()
    const renter = await newStudent()
    await approveApplication(renter.id, room.id, { startDate: startDate(), durationMonths: 3 })
    const other = await newStudent()

    expect(await callerFor(other.id).booking.mine()).toEqual([])
  })

  it('payment.status is only visible to the payer', async () => {
    const room = await vacantRoom()
    const renter = await newStudent()
    const approved = await approveApplication(renter.id, room.id, {
      startDate: startDate(),
      durationMonths: 3,
    })
    const payment = await createPendingMockPayment(approved.invoiceId)

    const ownerStatus = await callerFor(renter.id).payment.status({ paymentId: payment.id })
    const otherError = await captureTrpcError(
      callerFor('user-student-4').payment.status({ paymentId: payment.id }),
    )
    const unauthError = await captureTrpcError(caller.payment.status({ paymentId: payment.id }))

    expect(ownerStatus).toMatchObject({
      status: 'PENDING',
      tenancyStatus: 'PENDING',
      receiptNumber: null,
    })
    expect(otherError?.code).toBe('NOT_FOUND')
    expect(unauthError?.code).toBe('UNAUTHORIZED')
  })
})
