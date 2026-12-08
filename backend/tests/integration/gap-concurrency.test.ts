import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import {
  approveApplication,
  callerFor,
  cash,
  newStudent,
  prisma,
  vacantRoom,
} from '../helpers.ts'
import {
  kosInput,
  makeKos,
  newOwner,
  occupy,
  paidTenancy,
  roomInput,
  startIn,
} from './gap-helpers.ts'

beforeEach(() => resetDb(prisma))

async function settleAll(...promises: Promise<unknown>[]) {
  return Promise.allSettled(promises)
}

function resultCodeOf(result: PromiseSettledResult<unknown>): string | undefined {
  return result.status === 'rejected' ? (result.reason as { code?: string }).code : 'OK'
}

function sortedResultCodes(results: PromiseSettledResult<unknown>[]) {
  const codes = results.map(resultCodeOf)
  codes.sort()
  return codes
}

describe('two manual payments on one invoice', () => {
  it('records exactly one PAID MANUAL payment; the other call is refused', async () => {
    const room = await vacantRoom()
    const booking = await approveApplication((await newStudent()).id, room.id)
    const owner = await prisma.ownerProfile.findUniqueOrThrow({
      where: { id: booking.room.kos.ownerId },
    })
    const ownerCaller = callerFor(owner.userId)
    const input = await cash(booking.room.kosId, booking.invoiceId)

    const results = await settleAll(
      ownerCaller.payment.recordManual(input),
      ownerCaller.payment.recordManual(input),
    )

    expect(sortedResultCodes(results)).toEqual(['CONFLICT', 'OK'])
    const payments = await prisma.payment.findMany({
      where: { invoiceId: booking.invoiceId, provider: 'MANUAL' },
    })
    expect(payments).toHaveLength(1)
    expect(payments[0]?.status).toBe('PAID')
    expect(new Set(payments.map((payment) => payment.receiptNo)).size).toBe(1)
  })
})

describe('a double-submitted application', () => {
  it('creates exactly one PENDING application; the duplicate is a CONFLICT, not a server error', async () => {
    const room = await vacantRoom()
    const renter = callerFor((await newStudent()).id)
    const input = { roomId: room.id, startDate: startIn(5), durationMonths: 3 }

    const results = await settleAll(
      renter.application.create(input),
      renter.application.create(input),
    )

    expect(sortedResultCodes(results)).toEqual(['CONFLICT', 'OK'])
    expect(
      await prisma.rentalApplication.count({ where: { roomId: room.id, status: 'PENDING' } }),
    ).toBe(1)
  })
})

describe('a double-clicked waitlist join', () => {
  it('leaves exactly one live entry', async () => {
    const kosFixture = await makeKos([{ n: 'W1', type: 'Standar' }])
    await occupy(kosFixture.room('W1').id)
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    const results = await settleAll(
      studentCaller.waitlist.join({ kosId: kosFixture.kos.id, roomType: null }),
      studentCaller.waitlist.join({ kosId: kosFixture.kos.id, roomType: null }),
    )

    expect(sortedResultCodes(results)).toEqual(['CONFLICT', 'OK'])
    expect(
      await prisma.waitlistEntry.count({
        where: {
          kosId: kosFixture.kos.id,
          userId: student.id,
          status: { in: ['WAITING', 'OFFERED'] },
        },
      }),
    ).toBe(1)
  })
})

describe('two simultaneous reviews of one tenancy', () => {
  it('stores one review; the other is a CONFLICT', async () => {
    const student = await newStudent()
    const { tenancy } = await paidTenancy(student.id)
    const studentCaller = callerFor(student.id)
    const input = { tenancyId: tenancy.id, rating: 4, subRatings: {}, comment: 'Bagus.' }

    const results = await settleAll(
      studentCaller.review.create(input),
      studentCaller.review.create(input),
    )

    expect(sortedResultCodes(results)).toEqual(['CONFLICT', 'OK'])
    expect(await prisma.review.count({ where: { tenancyId: tenancy.id } })).toBe(1)
  })
})

describe('abuse caps under parallel requests', () => {
  it('never lets parallel room.create calls exceed 40 rooms in a kos', async () => {
    const owner = await newOwner()
    const kos = await owner.c.owner.kos.create(
      kosInput({ initialRooms: { count: 38, priceMonthly: 1_000_000 } }) as never,
    )
    expect(await prisma.room.count({ where: { kosId: kos.id } })).toBe(38)

    const results = await settleAll(
      ...Array.from({ length: 10 }, (_, i) =>
        owner.c.owner.room.create({
          ...roomInput({ roomNumber: `P${i}` }),
          kosId: kos.id,
        } as never),
      ),
    )

    expect(sortedResultCodes(results)).toEqual([
      'CONFLICT',
      'CONFLICT',
      'CONFLICT',
      'CONFLICT',
      'CONFLICT',
      'CONFLICT',
      'CONFLICT',
      'CONFLICT',
      'OK',
      'OK',
    ])
    for (const result of results) {
      if (result.status === 'rejected') {
        expect((result.reason as Error).message).toContain('maksimal 40 kamar')
      }
    }
    expect(await prisma.room.count({ where: { kosId: kos.id, archivedAt: null } })).toBe(40)
  })

  it('never lets parallel kos.create calls exceed 5 kos for one owner', async () => {
    const owner = await newOwner()
    for (let i = 0; i < 4; i++) {
      await owner.c.owner.kos.create(kosInput({ name: `Kos ${i}` }) as never)
    }

    const results = await settleAll(
      ...Array.from({ length: 3 }, (_, i) =>
        owner.c.owner.kos.create(kosInput({ name: `Paralel ${i}` }) as never),
      ),
    )

    expect(sortedResultCodes(results)).toEqual(['CONFLICT', 'CONFLICT', 'OK'])
    for (const result of results) {
      if (result.status === 'rejected') {
        expect((result.reason as Error).message).toContain('maksimal 5 kos')
      }
    }
    expect(await prisma.kos.count({ where: { ownerId: owner.ownerId } })).toBe(5)
  })
})
