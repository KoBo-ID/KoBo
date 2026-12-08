import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { applyVerification } from '../../src/studentVerification/verifier.ts'
import { approveApplication, newStudent, prisma } from '../helpers.ts'
import { makeKos, verifyAtCampus } from './gap-helpers.ts'

const DAY_MS = 86_400_000
const LONG_VERIFICATION_DAYS = 300
const SHORT_VERIFICATION_DAYS = 30
const DISCOUNT_AMOUNT = 200_000

beforeEach(() => resetDb(prisma))

const kosWithDiscount = () =>
  makeKos(
    ['M1', 'M2'].map((roomNumber) => ({ n: roomNumber, type: 'Standar', price: 1_500_000 })),
    { applicationFee: 100_000, studentDiscountAmount: DISCOUNT_AMOUNT },
  )

async function invoiceFor(verify: (id: string) => Promise<void>) {
  const kosFixture = await kosWithDiscount()
  const student = await newStudent()
  await verify(student.id)
  const { invoice } = await approveApplication(student.id, kosFixture.room('M1').id)
  return { invoice, student, kosFixture }
}

describe('Diskon Kampus Mitra', () => {
  it('seeds BINUS as affiliated and keeps the list through resetDb', async () => {
    const rows = await prisma.campusAffiliation.findMany({ where: { active: true } })
    expect(rows.map((row) => row.campusId)).toEqual(expect.arrayContaining(['binus']))
    const demo = await prisma.user.findUniqueOrThrow({ where: { id: 'user-demo-student' } })
    expect(demo.verifiedCampusId).toBe('binus')
  })

  it('gives an affiliated, currently verified student the discount', async () => {
    const { invoice } = await invoiceFor((id) => verifyAtCampus(id, 'binus-anggrek'))
    expect(invoice).toMatchObject({ discountAmount: DISCOUNT_AMOUNT, amount: 1_400_000 })
  })

  it('gives 0 to a verified student at a non-affiliated campus', async () => {
    const { invoice } = await invoiceFor((id) => verifyAtCampus(id, 'ui-depok'))
    expect(invoice).toMatchObject({ discountAmount: 0, amount: 1_600_000 })
  })

  it('gives 0 to a verified student with no verified campus recorded', async () => {
    const { invoice } = await invoiceFor(async (id) => {
      await verifyAtCampus(id)
      await prisma.user.update({ where: { id }, data: { verifiedCampusId: null } })
    })
    expect(invoice.discountAmount).toBe(0)
  })

  it('gives 0 when the verification has expired', async () => {
    const { invoice } = await invoiceFor((id) =>
      verifyAtCampus(id, 'binus-syahdan', new Date(Date.now() - DAY_MS)),
    )
    expect(invoice).toMatchObject({ discountAmount: 0, amount: 1_600_000 })
  })

  it('covers a branch whose parent campus is affiliated', async () => {
    const parent = await prisma.campus.findUniqueOrThrow({ where: { id: 'ui-depok' } })
    await prisma.campus.create({
      data: {
        id: 'ui-branch-test',
        name: 'UI Cabang',
        shortName: 'UIC',
        city: 'Depok',
        lat: -6.36,
        lng: 106.83,
        emailDomains: [],
        parentId: parent.id,
      },
    })
    await prisma.campusAffiliation.create({ data: { campusId: parent.id, label: 'UI' } })

    const { invoice } = await invoiceFor((id) => verifyAtCampus(id, 'ui-branch-test'))

    expect(invoice).toMatchObject({ discountAmount: DISCOUNT_AMOUNT, amount: 1_400_000 })
  })

  it('gives 0 once the affiliation is inactive', async () => {
    await prisma.campusAffiliation.updateMany({
      where: { campusId: 'binus' },
      data: { active: false },
    })

    const { invoice } = await invoiceFor((id) => verifyAtCampus(id, 'binus-syahdan'))

    expect(invoice.discountAmount).toBe(0)
  })

  it('keeps the invoice of an application approved before the affiliation changed', async () => {
    const { invoice, kosFixture } = await invoiceFor((id) => verifyAtCampus(id, 'binus-syahdan'))
    expect(invoice.discountAmount).toBe(DISCOUNT_AMOUNT)

    await prisma.campusAffiliation.updateMany({ data: { active: false } })

    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })
    expect(after).toMatchObject({ discountAmount: DISCOUNT_AMOUNT, amount: 1_400_000 })
    const other = await newStudent()
    await verifyAtCampus(other.id, 'binus-syahdan')
    const laterApproval = await approveApplication(other.id, kosFixture.room('M2').id)
    expect(laterApproval.invoice.discountAmount).toBe(0)
  })
})

describe('applyVerification verifiedCampusId', () => {
  const NOW = new Date('2026-11-18T03:00:00Z')
  const apply = (id: string, via: 'EMAIL' | 'KTM', days: number, campusId?: string) =>
    prisma.$transaction((tx) => {
      const until = new Date(NOW.getTime() + days * DAY_MS)
      return applyVerification(tx, id, { via, until, campusId }, NOW)
    })
  const verifiedCampusOf = async (id: string) =>
    (await prisma.user.findUniqueOrThrow({ where: { id } })).verifiedCampusId

  it('latest wins, without shortening the expiry', async () => {
    const student = await newStudent()
    await apply(student.id, 'EMAIL', LONG_VERIFICATION_DAYS, 'binus-syahdan')
    expect(await verifiedCampusOf(student.id)).toBe('binus-syahdan')

    await apply(student.id, 'KTM', SHORT_VERIFICATION_DAYS, 'ui-depok')

    const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(user).toMatchObject({
      verifiedCampusId: 'ui-depok',
      campusVerifiedVia: 'EMAIL',
      campusVerifiedUntil: new Date(NOW.getTime() + LONG_VERIFICATION_DAYS * DAY_MS),
    })
  })

  it('leaves verifiedCampusId alone when no campus id is given', async () => {
    const student = await newStudent()
    await apply(student.id, 'EMAIL', LONG_VERIFICATION_DAYS, 'binus-syahdan')

    await apply(student.id, 'EMAIL', LONG_VERIFICATION_DAYS)

    expect(await verifiedCampusOf(student.id)).toBe('binus-syahdan')
  })
})
