import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { caller, prisma } from '../helpers.ts'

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

async function findFirstKosId() {
  const kos = await prisma.kos.findFirstOrThrow({ orderBy: { createdAt: 'asc' } })
  return kos.id
}

function averageRating(values: (number | null)[]) {
  const definedValues = values.filter((value): value is number => value !== null)

  if (definedValues.length === 0) {
    return null
  }

  const total = definedValues.reduce((sum, current) => sum + current, 0)
  return Math.round((total / definedValues.length) * 10) / 10
}

describe('kos.detail', () => {
  it('returns NOT_FOUND for an unknown id', async () => {
    expect(await errorCode(caller.kos.detail({ id: 'nope' }))).toBe('NOT_FOUND')
  })

  it('returns everything the Detail page renders', async () => {
    const kosId = await findFirstKosId()

    const detail = await caller.kos.detail({ id: kosId })
    const [kos, roomCount, ruleCount, poiCount, images] = await Promise.all([
      prisma.kos.findUniqueOrThrow({
        where: { id: kosId },
        include: { owner: { include: { user: true } }, nearestCampus: true },
      }),
      prisma.room.count({ where: { kosId } }),
      prisma.houseRule.count({ where: { kosId } }),
      prisma.poi.count({ where: { kosId } }),
      prisma.kosImage.findMany({ where: { kosId }, orderBy: { order: 'asc' } }),
    ])
    const nearestCampus = requireValue(kos.nearestCampus, 'nearestCampus')

    expect(detail).toMatchObject({
      id: kosId,
      name: kos.name,
      address: kos.address,
      gender: kos.gender,
      studentDiscountAmount: kos.studentDiscountAmount,
      applicationFee: kos.applicationFee,
      electricityType: kos.electricityType,
      privateAmenities: kos.privateAmenities,
      sharedAmenities: kos.sharedAmenities,
      images: images.map((image) => image.url),
    })
    expect(detail.nearestCampus).toEqual({
      id: kos.nearestCampusId,
      shortName: nearestCampus.shortName,
    })
    expect(detail.rooms).toHaveLength(roomCount)
    expect(detail.rules).toHaveLength(ruleCount)
    expect(detail.pois).toHaveLength(poiCount)
    expect(detail.totalRooms).toBe(roomCount)
    expect(detail.owner).toMatchObject({
      id: kos.ownerId,
      name: kos.owner.user.name,
      avatar: kos.owner.user.image,
      phone: kos.owner.user.phone,
      responseRate: kos.owner.responseRate,
      verified: kos.owner.verified,
    })
    expect(detail.owner.totalProperties).toBe(
      await prisma.kos.count({ where: { ownerId: kos.ownerId } }),
    )
    expect(new Date(detail.owner.memberSince).toString()).not.toBe('Invalid Date')
  })

  it(
    'computes rating, review count and sub-ratings from reviews, with reviewer details',
    async () => {
    const kosId = await findFirstKosId()

    const detail = await caller.kos.detail({ id: kosId })
    const reviewRows = await prisma.review.findMany({
      where: { tenancy: { room: { kosId } } },
      include: { tenancy: { include: { user: true } } },
    })

    expect(detail.reviewCount).toBe(reviewRows.length)
    expect(detail.rating).toBe(averageRating(reviewRows.map((review) => review.rating)))
    expect(detail.subRatings).toEqual({
      cleanliness: averageRating(reviewRows.map((review) => review.cleanliness)),
      wifi: averageRating(reviewRows.map((review) => review.wifi)),
      owner: averageRating(reviewRows.map((review) => review.ownerRating)),
      quietness: averageRating(reviewRows.map((review) => review.quietness)),
    })
    expect(detail.reviews.length).toBe(Math.min(reviewRows.length, 50))
    const timestamps = detail.reviews.map((review) => review.createdAt)
    const sortedTimestamps = [...timestamps].sort()
    const descendingTimestamps = [...sortedTimestamps].reverse()
    expect(timestamps).toEqual(descendingTimestamps)
    const firstReview = detail.reviews[0]
    const matchingRow = requireValue(
      reviewRows.find((review) => review.id === firstReview.id),
      'matching review row',
    )
    expect(firstReview).toMatchObject({
      rating: matchingRow.rating,
      comment: matchingRow.comment,
      authorName: matchingRow.tenancy.user.name,
      authorCampus: matchingRow.tenancy.user.campus,
      verified: true,
    })
  })

  it('has null sub-ratings and rating for a kos without reviews', async () => {
    const kosId = await findFirstKosId()
    await prisma.review.deleteMany({ where: { tenancy: { room: { kosId } } } })

    const detail = await caller.kos.detail({ id: kosId })

    expect(detail.rating).toBeNull()
    expect(detail.reviews).toEqual([])
    expect(detail.subRatings).toEqual({
      cleanliness: null,
      wifi: null,
      owner: null,
      quietness: null,
    })
  })

  it('derives room status via deriveRoomStatus and never exposes tenants', async () => {
    const kosId = await findFirstKosId()

    const detail = await caller.kos.detail({ id: kosId })

    expect(detail.rooms.filter((room) => room.status === 'vacant')).toHaveLength(
      detail.availableRooms,
    )

    for (const room of detail.rooms) {
      expect(Object.keys(room).sort()).toEqual([
        'bedType',
        'floor',
        'id',
        'maxOccupants',
        'offeredToMe',
        'priceMonthly',
        'pricePerPersonMonthly',
        'reservedForWaitlist',
        'roomNumber',
        'size',
        'status',
        'type',
      ])
    }

    const roomOrder = detail.rooms.map(
      (room) => `${String(room.floor).padStart(3, '0')}|${room.roomNumber}`,
    )
    expect(roomOrder).toEqual([...roomOrder].sort())
  })

  it(
    'reads an unpaid invoice past its due date as overdue, and an expired hold as vacant',
    async () => {
    const kosId = await findFirstKosId()
    const vacantRooms = await prisma.room.findMany({
      where: { kosId, tenancies: { none: { status: { in: ['ACTIVE', 'PENDING'] } } } },
      take: 2,
    })
    const user = await prisma.user.findFirstOrThrow()
    const today = todayWIB(new Date())
    const tenancy = await prisma.tenancy.create({
      data: {
        roomId: vacantRooms[0].id,
        userId: user.id,
        status: 'ACTIVE',
        startDate: new Date(),
        durationMonths: 6,
      },
    })
    await prisma.invoice.create({
      data: {
        tenancyId: tenancy.id,
        periodStart: new Date(`${addDays(today, -40)}T00:00:00Z`),
        dueDate: new Date(`${addDays(today, -10)}T00:00:00Z`),
        amount: 1,
        rentAmount: 1,
        discountAmount: 0,
        applicationFeeAmount: 0,
        ownerReceivableAmount: 1,
        gatewayFeeBearer: 'PLATFORM',
        status: 'UNPAID',
      },
    })
    await prisma.tenancy.create({
      data: {
        roomId: vacantRooms[1].id,
        userId: user.id,
        status: 'PENDING',
        startDate: new Date(),
        durationMonths: 6,
        expiresAt: new Date(Date.now() - ONE_MINUTE_MS),
      },
    })

    const detail = await caller.kos.detail({ id: kosId })
    const overdueRoom = requireValue(
      detail.rooms.find((room) => room.id === vacantRooms[0].id),
      'overdue room',
    )
    const expiredHoldRoom = requireValue(
      detail.rooms.find((room) => room.id === vacantRooms[1].id),
      'expired hold room',
    )

    expect(overdueRoom.status).toBe('overdue')
    expect(expiredHoldRoom.status).toBe('vacant')
  })
})
