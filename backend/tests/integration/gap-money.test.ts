import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { approveApplication, callerFor, newStudent, prisma, settleMock } from '../helpers.ts'
import { makeKos, verifyAtCampus } from './gap-helpers.ts'

beforeEach(() => resetDb(prisma))

async function createVerifiedStudent() {
  const student = await newStudent()
  await prisma.user.update({
    where: { id: student.id },
    data: { campusEmail: `${student.id}@binus.ac.id` },
  })
  await verifyAtCampus(student.id)

  return student
}

async function payFirstInvoice(userId: string, invoiceId: string) {
  const started = await callerFor(userId, { isDemo: true }).payment.start({ invoiceId })
  await settleMock(started.paymentId)
}

describe('a discounted 3-month lease, in hand-derived rupiah', () => {
  it('prices invoice 1 at rent + fee - discount for a campus-verified student, and at rent + fee otherwise', async () => {
    const kosFixture = await makeKos(
      [
        { n: 'M1', type: 'Standar', price: 1_500_000 },
        { n: 'M2', type: 'Standar', price: 1_500_000 },
      ],
      { applicationFee: 100_000, studentDiscountAmount: 200_000 },
    )
    const campusStudent = await createVerifiedStudent()
    const plainStudent = await newStudent()

    const withDiscount = await approveApplication(campusStudent.id, kosFixture.room('M1').id, {
      durationMonths: 3,
    })
    const withoutDiscount = await approveApplication(plainStudent.id, kosFixture.room('M2').id, {
      durationMonths: 3,
    })

    expect(withDiscount.invoice.amount).toBe(1_400_000)
    expect(withoutDiscount.invoice.amount).toBe(1_600_000)
    expect(withDiscount.invoice).toMatchObject({
      rentAmount: 1_500_000,
      discountAmount: 200_000,
      applicationFeeAmount: 100_000,
      ownerReceivableAmount: 1_300_000,
    })
    expect(withoutDiscount.invoice).toMatchObject({
      rentAmount: 1_500_000,
      discountAmount: 0,
      applicationFeeAmount: 100_000,
      ownerReceivableAmount: 1_500_000,
    })
    expect(await prisma.invoice.count({ where: { tenancyId: withDiscount.tenancyId } })).toBe(1)

    await payFirstInvoice(campusStudent.id, withDiscount.invoiceId)

    const invoices = await prisma.invoice.findMany({
      where: { tenancyId: withDiscount.tenancyId },
      orderBy: { dueDate: 'asc' },
    })
    expect(invoices).toHaveLength(3)
    expect(invoices[0]).toMatchObject({ status: 'PAID', amount: 1_400_000 })

    const remainingInvoices = invoices.slice(1)
    expect(remainingInvoices.every((invoice) => invoice.status === 'UNPAID')).toBe(true)

    const [firstDue, secondDue, thirdDue] = invoices.map((invoice) => invoice.dueDate.getTime())
    if (firstDue === undefined || secondDue === undefined || thirdDue === undefined) {
      throw new Error('Expected three invoice due dates')
    }
    expect(firstDue < secondDue && secondDue < thirdDue).toBe(true)
    expect(
      remainingInvoices.every((invoice) => Number.isInteger(invoice.amount) && invoice.amount > 0),
    ).toBe(true)
  })
})

describe('editing price, discount and fee after approval', () => {
  it('leaves the issued invoice alone and prices the next application at the new numbers', async () => {
    const kosFixture = await makeKos(
      [
        { n: 'E1', type: 'Standar', price: 1_500_000 },
        { n: 'E2', type: 'Standar', price: 1_500_000 },
      ],
      { applicationFee: 100_000, studentDiscountAmount: 200_000 },
    )
    const campusStudent = await createVerifiedStudent()
    const first = await approveApplication(campusStudent.id, kosFixture.room('E1').id, {
      durationMonths: 3,
    })
    expect(first.invoice.amount).toBe(1_400_000)

    const kos = await prisma.kos.findUniqueOrThrow({ where: { id: kosFixture.kos.id } })
    await kosFixture.owner.kos.update({
      kosId: kosFixture.kos.id,
      name: kos.name,
      gender: kos.gender,
      address: kos.address,
      district: kos.district,
      city: kos.city,
      lat: kos.lat,
      lng: kos.lng,
      electricityType: kos.electricityType,
      privateAmenities: [],
      sharedAmenities: [],
      studentDiscountAmount: 0,
      applicationFee: 0,
    } as never)
    const room = kosFixture.room('E1')
    await kosFixture.owner.room.update({
      kosId: kosFixture.kos.id,
      roomId: room.id,
      roomNumber: room.roomNumber,
      floor: room.floor,
      type: room.type,
      size: room.size,
      bedType: room.bedType,
      priceMonthly: 2_000_000,
    })

    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: first.invoiceId } })).amount,
    ).toBe(1_400_000)
    const next = await approveApplication(
      (await createVerifiedStudent()).id,
      kosFixture.room('E2').id,
      { durationMonths: 3 },
    )
    expect(next.invoice.amount).toBe(1_500_000)

    const bookings = await callerFor(campusStudent.id).booking.mine()
    const allInvoices = bookings.flatMap((tenancy) => tenancy.invoices)
    const matchingInvoice = allInvoices.find((invoice) => invoice.id === first.invoiceId)
    expect(matchingInvoice?.amount).toBe(1_400_000)
  })
})
