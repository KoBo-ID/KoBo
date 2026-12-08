import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import seedData from '../../src/db/seedData.json' with { type: 'json' }
import { caller, newStudent, prisma } from '../helpers.ts'

const ONE_HOUR_MS = 3_600_000
const ONE_SECOND_MS = 1_000

beforeEach(() => resetDb(prisma))

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`)
  }

  return value
}

async function computeExpectedAggregates(kosId: string) {
  const rooms = await prisma.room.findMany({ where: { kosId }, include: { tenancies: true } })
  const reviews = await prisma.review.findMany({ where: { tenancy: { room: { kosId } } } })
  const nowMs = Date.now()
  const offers = await prisma.waitlistEntry.findMany({
    where: { kosId, status: 'OFFERED', offerExpiresAt: { gte: new Date(nowMs) } },
    select: { offeredRoomId: true },
  })
  const offeredRoomIds = new Set(offers.map((offer) => offer.offeredRoomId))
  const isLiveTenancy = (tenancy: { status: string; expiresAt: Date | null }) =>
    tenancy.status === 'ACTIVE' ||
    (tenancy.status === 'PENDING' &&
      tenancy.expiresAt !== null &&
      tenancy.expiresAt.getTime() > nowMs)

  const availableRooms = rooms.filter(
    (room) => !room.tenancies.some(isLiveTenancy) && !offeredRoomIds.has(room.id),
  )
  const roomPrices = rooms.map((room) => room.priceMonthly)
  const priceMonthlyStart = roomPrices.length > 0 ? Math.min(...roomPrices) : null
  const ratingSum = reviews.reduce((total, review) => total + review.rating, 0)
  const rating = reviews.length > 0 ? Math.round((ratingSum / reviews.length) * 10) / 10 : null

  return {
    totalRooms: rooms.length,
    availableRooms: availableRooms.length,
    priceMonthlyStart,
    reviewCount: reviews.length,
    rating,
  }
}

describe('kos.list', () => {
  it('returns every seeded kos with card fields', async () => {
    const list = await caller.kos.list()

    expect(list.map((kosCard) => kosCard.id)).toEqual(seedData.kos.map((kosItem) => kosItem.id))
    const first = list[0]
    expect(first.images.length).toBeGreaterThan(0)
    expect(first.images[0]).toMatch(/^https:\/\/images\.unsplash\.com\//)
    expect(first.nearestCampusId).toBeTruthy()
  })

  it('computes rating, reviewCount, price and room counts from the underlying rows', async () => {
    const list = await caller.kos.list()

    for (const card of list) {
      const expected = await computeExpectedAggregates(card.id)
      expect({
        totalRooms: card.totalRooms,
        availableRooms: card.availableRooms,
        priceMonthlyStart: card.priceMonthlyStart,
        reviewCount: card.reviewCount,
        rating: card.rating,
      }).toEqual(expected)
    }
  })

  it('seed filler makes computed numbers match the mock card numbers', async () => {
    const list = await caller.kos.list()

    for (const mock of seedData.kos) {
      const card = requireValue(
        list.find((kosCard) => kosCard.id === mock.id),
        `kos card ${mock.id}`,
      )
      const rating = requireValue(card.rating, `rating for ${mock.id}`)

      expect(card.totalRooms).toBe(mock.totalRooms)
      expect(card.availableRooms).toBe(mock.availableRooms)
      expect(card.reviewCount).toBe(mock.reviewCount)
      expect(Math.abs(rating - mock.rating)).toBeLessThanOrEqual(0.15)
    }
  })

  it('honours the limit input', async () => {
    expect(await caller.kos.list({ limit: 2 })).toHaveLength(2)
    await expect(caller.kos.list({ limit: 0 })).rejects.toThrow()
  })

  it('treats a PENDING hold as unavailable only until it expires', async () => {
    const initialList = await caller.kos.list()
    const target = requireValue(
      initialList.find((kosCard) => kosCard.availableRooms > 0),
      'kos with available rooms',
    )
    const room = await prisma.room.findFirstOrThrow({
      where: { kosId: target.id, tenancies: { none: { status: { in: ['PENDING', 'ACTIVE'] } } } },
    })
    const user = await prisma.user.findFirstOrThrow()

    const hold = await prisma.tenancy.create({
      data: {
        roomId: room.id,
        userId: user.id,
        status: 'PENDING',
        startDate: new Date(),
        durationMonths: 6,
        expiresAt: new Date(Date.now() + ONE_HOUR_MS),
      },
    })
    const heldList = await caller.kos.list()
    const heldCard = requireValue(
      heldList.find((kosCard) => kosCard.id === target.id),
      'held kos card',
    )

    expect(heldCard.availableRooms).toBe(target.availableRooms - 1)

    await prisma.tenancy.update({
      where: { id: hold.id },
      data: { expiresAt: new Date(Date.now() - ONE_SECOND_MS) },
    })
    const releasedList = await caller.kos.list()
    const releasedCard = requireValue(
      releasedList.find((kosCard) => kosCard.id === target.id),
      'released kos card',
    )

    expect(releasedCard.availableRooms).toBe(target.availableRooms)
  })

  it('treats a live waitlist offer as unavailable only until it expires', async () => {
    const initialList = await caller.kos.list()
    const target = requireValue(
      initialList.find((kosCard) => kosCard.availableRooms > 0),
      'kos with available rooms',
    )
    const detail = await caller.kos.detail({ id: target.id })
    const room = requireValue(
      detail.rooms.find(
        (candidate) => candidate.status === 'vacant' && !candidate.reservedForWaitlist,
      ),
      'unreserved vacant room',
    )
    const student = await newStudent()

    const offer = await prisma.waitlistEntry.create({
      data: {
        kosId: target.id,
        userId: student.id,
        status: 'OFFERED',
        offeredRoomId: room.id,
        offerExpiresAt: new Date(Date.now() + ONE_HOUR_MS),
      },
    })
    const offeredList = await caller.kos.list()
    const offeredCard = requireValue(
      offeredList.find((kosCard) => kosCard.id === target.id),
      'offered kos card',
    )

    expect(offeredCard.availableRooms).toBe(target.availableRooms - 1)
    expect((await computeExpectedAggregates(target.id)).availableRooms).toBe(
      target.availableRooms - 1,
    )

    await prisma.waitlistEntry.update({
      where: { id: offer.id },
      data: { offerExpiresAt: new Date(Date.now() - ONE_SECOND_MS) },
    })
    const expiredList = await caller.kos.list()
    const expiredCard = requireValue(
      expiredList.find((kosCard) => kosCard.id === target.id),
      'expired offer kos card',
    )

    expect(expiredCard.availableRooms).toBe(target.availableRooms)
  })
})
