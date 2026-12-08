import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { advanceAllWaitlists } from '../../src/waitlist.ts'
import { newStudent, prisma } from '../helpers.ts'

const ROOM_PRICE = 1_500_000
const WAITING_ENTRIES = 5

beforeEach(() => resetDb(prisma))

describe('advanceAllWaitlists race', () => {
  it('two parallel runs produce exactly one offer per room and one per entry', async () => {
    const owner = await prisma.ownerProfile.findFirstOrThrow({
      where: { user: { isDemo: false } },
      orderBy: { id: 'asc' },
    })
    const roomNumbers = ['101', '102', '103']
    const roomsToCreate = roomNumbers.map((roomNumber) => ({
      roomNumber,
      floor: 1,
      type: 'Standar',
      size: '3 x 3 m',
      bedType: 'Single Bed',
      priceMonthly: ROOM_PRICE,
    }))
    const kos = await prisma.kos.create({
      data: {
        slug: 'antre-balapan',
        name: 'Kos Antre Balapan',
        gender: 'CAMPUR',
        address: 'Jl. Antre',
        district: 'Kebayoran',
        city: 'Jakarta',
        lat: -6.2,
        lng: 106.8,
        electricityType: 'INCLUDED',
        ownerId: owner.id,
        rooms: { create: roomsToCreate },
      },
      include: { rooms: true },
    })
    const tenant = await newStudent()
    const tenancies = await Promise.all(
      kos.rooms.map((room) =>
        prisma.tenancy.create({
          data: {
            roomId: room.id,
            userId: tenant.id,
            status: 'ACTIVE',
            startDate: new Date(),
            durationMonths: 6,
          },
        }),
      ),
    )
    for (let i = 0; i < WAITING_ENTRIES; i++) {
      const student = await newStudent()
      await prisma.waitlistEntry.create({
        data: { kosId: kos.id, userId: student.id, createdAt: new Date(Date.now() + i) },
      })
    }
    await prisma.tenancy.updateMany({
      where: { id: { in: tenancies.map((tenancy) => tenancy.id) } },
      data: { status: 'ENDED', endedAt: new Date() },
    })

    const results = await Promise.allSettled([
      advanceAllWaitlists(prisma),
      advanceAllWaitlists(prisma),
      advanceAllWaitlists(prisma),
    ])

    expect(results.filter((result) => result.status === 'rejected')).toEqual([])
    const offered = await prisma.waitlistEntry.findMany({
      where: { kosId: kos.id, status: 'OFFERED' },
      orderBy: { createdAt: 'asc' },
    })
    expect(offered).toHaveLength(3)
    expect(new Set(offered.map((entry) => entry.offeredRoomId)).size).toBe(3)
    expect(new Set(offered.map((entry) => entry.userId)).size).toBe(3)
    const waiting = await prisma.waitlistEntry.findMany({
      where: { kosId: kos.id, status: 'WAITING' },
    })
    expect(waiting).toHaveLength(2)
    const earliestWaiting = Math.min(...waiting.map((entry) => entry.createdAt.getTime()))
    const latestOffered = Math.max(...offered.map((entry) => entry.createdAt.getTime()))
    expect(earliestWaiting).toBeGreaterThan(latestOffered)
    const offerEmails = await prisma.emailOutbox.count({ where: { template: 'waitlist-offer' } })
    expect(offerEmails).toBe(3)
  })
})
