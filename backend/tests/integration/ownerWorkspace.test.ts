import { addDays, haversineMeters, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import {
  approveApplication,
  callerFor,
  cash,
  createPendingMockPayment,
  DEMO_STUDENT_ID,
  newStudent,
  prisma,
  settleMock,
} from '../helpers.ts'

beforeEach(() => resetDb(prisma))

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

async function captureError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise

    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

const errorCode = async (promise: Promise<unknown>) => (await captureError(promise))?.code

async function findTwoOwners() {
  const owners = await prisma.ownerProfile.findMany({
    include: { kos: { orderBy: { createdAt: 'asc' } }, user: true },
    orderBy: { id: 'asc' },
  })
  const [firstOwner, secondOwner] = owners.filter((owner) => owner.kos.length > 0)

  return { firstOwner, secondOwner }
}

const buildKosInput = (overrides: Record<string, unknown> = {}) => ({
  name: 'Kost Uji Coba',
  gender: 'CAMPUR' as const,
  address: 'Jl. Uji No. 1',
  district: 'Kemanggisan',
  city: 'Jakarta Barat',
  lat: -6.2005,
  lng: 106.7855,
  electricityType: 'TOKEN' as const,
  privateAmenities: ['AC'],
  sharedAmenities: ['Wi-Fi'],
  studentDiscountAmount: 100000,
  ...overrides,
})

const buildRoomInput = (overrides: Record<string, unknown> = {}) => ({
  roomNumber: 'Z99',
  floor: 2,
  type: 'Standar',
  size: '3 x 3 m',
  bedType: 'Single',
  priceMonthly: 1_000_000,
  ...overrides,
})

describe('owner.myKos', () => {
  it("lists only the caller's kos with computed counts, and rejects non-owners", async () => {
    const { firstOwner, secondOwner } = await findTwoOwners()

    const mine = await callerFor(firstOwner.userId).owner.myKos()
    const mineIds = mine.map((property) => property.id)
    const ownerKosIds = firstOwner.kos.map((property) => property.id)
    const secondOwnerKosIds = new Set(secondOwner.kos.map((property) => property.id))
    const firstKos = mine[0]

    expect(mineIds.sort()).toEqual(ownerKosIds.sort())
    expect(mine.some((property) => secondOwnerKosIds.has(property.id))).toBe(false)
    expect(firstKos.totalRooms).toBe(await prisma.room.count({ where: { kosId: firstKos.id } }))
    expect(firstKos.occupiedRooms).toBeLessThanOrEqual(firstKos.totalRooms)
    expect(await errorCode(callerFor(DEMO_STUDENT_ID).owner.myKos())).toBe('FORBIDDEN')
  })
})

describe('owner.board', () => {
  it('derives each room status, tenant, oldest unpaid invoice and days overdue', async () => {
    const { firstOwner } = await findTwoOwners()
    const kosId = 'kos-1'
    expect(firstOwner.kos.some((property) => property.id === kosId)).toBe(true)

    const board = await callerFor(firstOwner.userId).owner.board({ kosId })
    const overdue = requireValue(
      board.rooms.find((room) => room.status === 'overdue'),
      'overdue room',
    )
    const vacant = requireValue(
      board.rooms.find((room) => room.status === 'vacant'),
      'vacant room',
    )
    const paid = requireValue(
      board.rooms.find((room) => room.status === 'paid'),
      'paid room',
    )
    const summary = board.summary
    const statusTotal =
      summary.counts.paid +
      summary.counts.due +
      summary.counts.overdue +
      summary.counts.vacant +
      summary.counts.booking

    expect(board.rooms).toHaveLength(await prisma.room.count({ where: { kosId } }))
    expect(overdue.tenant?.name).toBeTruthy()
    expect(overdue.invoice).toMatchObject({ amount: overdue.priceMonthly })
    expect(overdue.daysOverdue).toBeGreaterThan(0)
    expect(vacant.tenant).toBeNull()
    expect(vacant.invoice).toBeNull()
    expect(board.rooms.find((room) => room.status === 'booking')?.tenant).not.toBeNull()
    expect(paid.lastReceipt?.receiptNo).toMatch(/^KB\/\d{4}\/\d{2}\/\d{4}$/)
    expect(statusTotal).toBe(board.rooms.length)
    expect(summary.totalRooms).toBe(board.rooms.length)
    expect(summary.occupiedRooms).toBe(board.rooms.length - summary.counts.vacant)
  })

  it('reads an expired PENDING hold as vacant', async () => {
    const { firstOwner } = await findTwoOwners()
    const initialBoard = await callerFor(firstOwner.userId).owner.board({ kosId: 'kos-1' })
    const booking = requireValue(
      initialBoard.rooms.find((room) => room.status === 'booking'),
      'booking room',
    )
    const bookingTenancyId = requireValue(booking.tenancyId, 'booking tenancyId')

    await prisma.tenancy.update({
      where: { id: bookingTenancyId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    })

    const updatedBoard = await callerFor(firstOwner.userId).owner.board({ kosId: 'kos-1' })
    const after = requireValue(
      updatedBoard.rooms.find((room) => room.id === booking.id),
      'expired booking room',
    )

    expect(after.status).toBe('vacant')
    expect(after.tenant).toBeNull()
  })

  it('summarises expected versus collected rent for the current month', async () => {
    const { firstOwner } = await findTwoOwners()
    const today = todayWIB(new Date())
    const monthStart = new Date(`${today.slice(0, 7)}-01T00:00:00Z`)
    const nextMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1))
    const inMonth = await prisma.invoice.findMany({
      where: {
        dueDate: { gte: monthStart, lt: nextMonth },
        tenancy: { room: { kosId: 'kos-1' } },
        OR: [{ status: 'PAID' }, { tenancy: { status: 'ACTIVE' } }],
      },
    })

    const board = await callerFor(firstOwner.userId).owner.board({ kosId: 'kos-1' })
    const expectedTotal = inMonth.reduce((total, invoice) => total + invoice.amount, 0)
    const paidInMonth = inMonth.filter((invoice) => invoice.status === 'PAID')
    const paidTotal = paidInMonth.reduce((total, invoice) => total + invoice.amount, 0)
    const overdueRooms = board.rooms.filter((room) => room.status === 'overdue')
    const overdueSum = overdueRooms.reduce((total, room) => total + (room.invoice?.amount ?? 0), 0)

    expect(board.summary.expectedThisMonth).toBe(expectedTotal)
    expect(board.summary.collectedThisMonth).toBe(paidTotal)
    expect(board.summary.collectedThisMonth).toBeLessThanOrEqual(board.summary.expectedThisMonth)
    expect(board.summary.overdueAmount).toBeGreaterThanOrEqual(overdueSum)
  })

  it("rejects another owner's kos and non-owners", async () => {
    const { firstOwner, secondOwner } = await findTwoOwners()

    expect(
      await errorCode(callerFor(secondOwner.userId).owner.board({ kosId: firstOwner.kos[0].id })),
    ).toBe('FORBIDDEN')
    expect(
      await errorCode(callerFor(DEMO_STUDENT_ID).owner.board({ kosId: firstOwner.kos[0].id })),
    ).toBe('FORBIDDEN')
  })
})

describe('owner.kos.create / update / delete', () => {
  it('creates a kos with the nearest campus computed by haversine, a unique slug, an image and starter rooms', async () => {
    const { firstOwner } = await findTwoOwners()
    const owner = callerFor(firstOwner.userId)

    const created = await owner.owner.kos.create(
      buildKosInput({
        imageUrl: 'https://example.com/a.jpg',
        initialRooms: { count: 6, priceMonthly: 1_500_000 },
      }),
    )
    const row = await prisma.kos.findUniqueOrThrow({
      where: { id: created.id },
      include: { rooms: true, images: true },
    })
    const campuses = await prisma.campus.findMany({
      where: { OR: [{ kind: null }, { kind: { not: 'institution' } }] },
    })
    const campusDistances = campuses.map((campus) => ({
      campus,
      distanceMeters: haversineMeters(
        { lat: -6.2005, lng: 106.7855 },
        { lat: campus.lat, lng: campus.lng },
      ),
    }))
    const nearest = campusDistances.sort(
      (first, second) => first.distanceMeters - second.distanceMeters,
    )[0]
    const second = await owner.owner.kos.create(buildKosInput())
    const secondRow = await prisma.kos.findUniqueOrThrow({ where: { id: second.id } })
    const ownedKos = await owner.owner.myKos()

    expect(row.ownerId).toBe(firstOwner.id)
    expect(row.rooms).toHaveLength(6)
    expect(
      row.rooms.every((room) => room.priceMonthly === 1_500_000 && room.occupancy === 'VACANT'),
    ).toBe(true)
    expect(new Set(row.rooms.map((room) => room.roomNumber)).size).toBe(6)
    expect(row.images.map((image) => image.url)).toEqual(['https://example.com/a.jpg'])
    expect(row.applicationFee).toBe(25000)
    expect(row.nearestCampusId).toBe(nearest.campus.id)
    expect(row.nearestCampusMeters).toBe(nearest.distanceMeters)
    expect(secondRow.slug).not.toBe(row.slug)
    expect(ownedKos.some((property) => property.id === created.id)).toBe(true)
  })

  it('leaves the nearest campus empty when none is close', async () => {
    const { firstOwner } = await findTwoOwners()

    const created = await callerFor(firstOwner.userId).owner.kos.create(
      buildKosInput({ lat: -5.0, lng: 110.0 }),
    )
    const row = await prisma.kos.findUniqueOrThrow({ where: { id: created.id } })

    expect(row.nearestCampusId).toBeNull()
    expect(row.nearestCampusMeters).toBeNull()
  })

  it('validates input and refuses non-owners', async () => {
    const { firstOwner } = await findTwoOwners()

    expect(
      await errorCode(callerFor(firstOwner.userId).owner.kos.create(buildKosInput({ name: '' }))),
    ).toBe('BAD_REQUEST')
    expect(
      await errorCode(callerFor(firstOwner.userId).owner.kos.create(buildKosInput({ lat: 123 }))),
    ).toBe('BAD_REQUEST')
    expect(
      await errorCode(callerFor(DEMO_STUDENT_ID).owner.kos.create(buildKosInput())),
    ).toBe('FORBIDDEN')
  })

  it('updates a kos and recomputes the campus only when the location moves', async () => {
    const { firstOwner } = await findTwoOwners()
    const owner = callerFor(firstOwner.userId)
    const before = await prisma.kos.findUniqueOrThrow({ where: { id: 'kos-1' } })

    await owner.owner.kos.update({
      ...buildKosInput({ name: 'Nama Baru', lat: before.lat, lng: before.lng }),
      kosId: 'kos-1',
    })
    const unchangedLocation = await prisma.kos.findUniqueOrThrow({ where: { id: 'kos-1' } })

    expect(unchangedLocation.name).toBe('Nama Baru')
    expect(unchangedLocation.nearestCampusMeters).toBe(before.nearestCampusMeters)
    expect(unchangedLocation.slug).toBe(before.slug)

    await owner.owner.kos.update({
      ...buildKosInput({ lat: -6.8925, lng: 107.6115 }),
      kosId: 'kos-1',
    })
    const movedLocation = await prisma.kos.findUniqueOrThrow({ where: { id: 'kos-1' } })

    expect(movedLocation.nearestCampusId).toBe('itb-ganesha')
  })

  it("rejects updating or deleting another owner's kos (cross-owner)", async () => {
    const { firstOwner, secondOwner } = await findTwoOwners()
    const victim = secondOwner.kos[0]
    const before = await prisma.kos.findUniqueOrThrow({ where: { id: victim.id } })

    expect(
      await errorCode(
        callerFor(firstOwner.userId).owner.kos.update({
          ...buildKosInput({ name: 'Dibajak' }),
          kosId: victim.id,
        }),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await errorCode(callerFor(firstOwner.userId).owner.kos.delete({ kosId: victim.id })),
    ).toBe('FORBIDDEN')
    expect((await prisma.kos.findUniqueOrThrow({ where: { id: victim.id } })).name).toBe(
      before.name,
    )
  })

  it('deletes an empty kos, but refuses while a PENDING or ACTIVE tenancy exists', async () => {
    const { secondOwner } = await findTwoOwners()
    const owner = callerFor(secondOwner.userId)

    const deleteError = await captureError(
      owner.owner.kos.delete({ kosId: secondOwner.kos[0].id }),
    )
    expect(deleteError?.code).toBe('CONFLICT')
    expect(deleteError?.message).toMatch(/sewa/i)
    expect(await prisma.kos.count({ where: { id: secondOwner.kos[0].id } })).toBe(1)

    const emptyKos = await owner.owner.kos.create(
      buildKosInput({ initialRooms: { count: 2, priceMonthly: 1_000_000 } }),
    )
    await owner.owner.kos.delete({ kosId: emptyKos.id })

    expect(await prisma.kos.count({ where: { id: emptyKos.id } })).toBe(0)
    expect(await prisma.room.count({ where: { kosId: emptyKos.id } })).toBe(0)
  })

  it('a live PENDING hold blocks deletion, an expired hold no longer does', async () => {
    const { secondOwner } = await findTwoOwners()
    const owner = callerFor(secondOwner.userId)
    const created = await owner.owner.kos.create(
      buildKosInput({ initialRooms: { count: 1, priceMonthly: 1_000_000 } }),
    )
    const room = await prisma.room.findFirstOrThrow({ where: { kosId: created.id } })
    const approved = await approveApplication(DEMO_STUDENT_ID, room.id, {
      startDate: addDays(todayWIB(new Date()), 2),
      durationMonths: 3,
    })

    expect(await errorCode(owner.owner.kos.delete({ kosId: created.id }))).toBe('CONFLICT')

    await prisma.tenancy.update({
      where: { id: approved.tenancyId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })

    expect(await owner.owner.kos.delete({ kosId: created.id })).toEqual({
      id: created.id,
      archived: true,
    })
    const archivedKos = await prisma.kos.findUniqueOrThrow({ where: { id: created.id } })
    expect(archivedKos.archivedAt).not.toBeNull()
    expect(await prisma.tenancy.count({ where: { id: approved.tenancyId } })).toBe(1)
  })

  it('blocks demo users from deleting a kos', async () => {
    const demo = await prisma.user.findUniqueOrThrow({
      where: { email: 'ratna.hendrawan@kobo.test' },
    })
    const owner = callerFor(demo.id)
    const created = await owner.owner.kos.create(buildKosInput())

    expect(await errorCode(owner.owner.kos.delete({ kosId: created.id }))).toBe('FORBIDDEN')
    expect(await prisma.kos.count({ where: { id: created.id } })).toBe(1)
  })
})

describe('owner.room.create / update / delete', () => {
  it('creates, updates and deletes a room of the own kos', async () => {
    const { firstOwner } = await findTwoOwners()
    await prisma.user.update({ where: { id: firstOwner.userId }, data: { isDemo: false } })
    const owner = callerFor(firstOwner.userId)

    const room = await owner.owner.room.create({ ...buildRoomInput(), kosId: 'kos-1' })
    expect(await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).toMatchObject({
      kosId: 'kos-1',
      roomNumber: 'Z99',
      occupancy: 'VACANT',
    })

    await owner.owner.room.update({
      ...buildRoomInput({ priceMonthly: 2_000_000, roomNumber: 'Z98' }),
      kosId: 'kos-1',
      roomId: room.id,
    })
    expect(await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).toMatchObject({
      priceMonthly: 2_000_000,
      roomNumber: 'Z98',
    })

    await owner.owner.room.delete({ kosId: 'kos-1', roomId: room.id })
    expect(await prisma.room.count({ where: { id: room.id } })).toBe(0)
  })

  it('rejects a duplicate room number with CONFLICT and a bad price with BAD_REQUEST', async () => {
    const { firstOwner } = await findTwoOwners()
    const owner = callerFor(firstOwner.userId)
    const existing = await prisma.room.findFirstOrThrow({ where: { kosId: 'kos-1' } })

    expect(
      await errorCode(
        owner.owner.room.create({
          ...buildRoomInput({ roomNumber: existing.roomNumber }),
          kosId: 'kos-1',
        }),
      ),
    ).toBe('CONFLICT')
    expect(
      await errorCode(
        owner.owner.room.create({
          ...buildRoomInput({ priceMonthly: -1 }),
          kosId: 'kos-1',
        }),
      ),
    ).toBe('BAD_REQUEST')
  })

  it("rejects another owner's kos and a room that belongs to a different kos (cross-owner)", async () => {
    const { firstOwner, secondOwner } = await findTwoOwners()
    await prisma.user.update({ where: { id: firstOwner.userId }, data: { isDemo: false } })
    const victimRoom = await prisma.room.findFirstOrThrow({
      where: { kosId: secondOwner.kos[0].id },
    })

    expect(
      await errorCode(
        callerFor(firstOwner.userId).owner.room.create({
          ...buildRoomInput(),
          kosId: secondOwner.kos[0].id,
        }),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await errorCode(
        callerFor(firstOwner.userId).owner.room.update({
          ...buildRoomInput({ priceMonthly: 1 }),
          kosId: secondOwner.kos[0].id,
          roomId: victimRoom.id,
        }),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await errorCode(
        callerFor(firstOwner.userId).owner.room.delete({
          kosId: secondOwner.kos[0].id,
          roomId: victimRoom.id,
        }),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await errorCode(
        callerFor(firstOwner.userId).owner.room.update({
          ...buildRoomInput(),
          kosId: 'kos-1',
          roomId: victimRoom.id,
        }),
      ),
    ).toBe('NOT_FOUND')
    expect(
      await errorCode(
        callerFor(firstOwner.userId).owner.room.delete({
          kosId: 'kos-1',
          roomId: victimRoom.id,
        }),
      ),
    ).toBe('NOT_FOUND')
    expect(await prisma.room.count({ where: { id: victimRoom.id } })).toBe(1)
  })

  it('refuses to delete a room with an ACTIVE or live PENDING tenancy', async () => {
    const { firstOwner } = await findTwoOwners()
    await prisma.user.update({ where: { id: firstOwner.userId }, data: { isDemo: false } })
    const owner = callerFor(firstOwner.userId)
    const board = await owner.owner.board({ kosId: 'kos-1' })

    for (const status of ['paid', 'booking'] as const) {
      const room = requireValue(
        board.rooms.find((boardRoom) => boardRoom.status === status),
        `${status} room`,
      )
      const deleteError = await captureError(
        owner.owner.room.delete({ kosId: 'kos-1', roomId: room.id }),
      )

      expect(deleteError?.code).toBe('CONFLICT')
      expect(await prisma.room.count({ where: { id: room.id } })).toBe(1)
    }
  })
})

describe('owner.tenancy.end', () => {
  it('ends an ACTIVE tenancy: the room becomes vacant and bookable again', async () => {
    const { firstOwner } = await findTwoOwners()
    const owner = callerFor(firstOwner.userId)
    const initialBoard = await owner.owner.board({ kosId: 'kos-1' })
    const room = requireValue(
      initialBoard.rooms.find((boardRoom) => boardRoom.status === 'paid'),
      'paid room',
    )
    const tenancyId = requireValue(room.tenancyId, 'paid room tenancyId')

    await owner.owner.tenancy.end({ kosId: 'kos-1', tenancyId })

    const endedTenancy = await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })
    const updatedBoard = await owner.owner.board({ kosId: 'kos-1' })
    const updatedRoom = requireValue(
      updatedBoard.rooms.find((boardRoom) => boardRoom.id === room.id),
      'ended room on board',
    )

    expect(endedTenancy.status).toBe('ENDED')
    expect(endedTenancy.endedAt).not.toBeNull()
    expect((await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).occupancy).toBe(
      'VACANT',
    )
    expect(updatedRoom.status).toBe('vacant')
    expect(await errorCode(owner.owner.tenancy.end({ kosId: 'kos-1', tenancyId }))).toBe('CONFLICT')

    const student = await newStudent()
    await approveApplication(student.id, room.id, {
      startDate: addDays(todayWIB(new Date()), 2),
      durationMonths: 2,
    })
  })

  it('cancels a booking hold and neutralises its pending payment', async () => {
    const { firstOwner } = await findTwoOwners()
    const owner = callerFor(firstOwner.userId)
    const board = await owner.owner.board({ kosId: 'kos-1' })
    const room = requireValue(
      board.rooms.find((boardRoom) => boardRoom.status === 'booking'),
      'booking room',
    )
    const tenancyId = requireValue(room.tenancyId, 'booking tenancyId')
    const invoice = await prisma.invoice.findFirstOrThrow({ where: { tenancyId } })
    const payment = await createPendingMockPayment(invoice.id)

    await owner.owner.tenancy.end({ kosId: 'kos-1', tenancyId })

    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe(
      'FAILED',
    )
    expect((await settleMock(payment.id)).outcome).toBe('REFUND_QUEUED')
    expect(await prisma.paymentRefund.count({ where: { paymentId: payment.id } })).toBe(1)
    expect((await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })).status).toBe(
      'ENDED',
    )
    expect((await prisma.invoice.findFirstOrThrow({ where: { tenancyId } })).status).toBe('UNPAID')
  })

  it("rejects another owner's tenancy (cross-owner)", async () => {
    const { firstOwner, secondOwner } = await findTwoOwners()
    const board = await callerFor(firstOwner.userId).owner.board({ kosId: 'kos-1' })
    const room = requireValue(
      board.rooms.find((boardRoom) => boardRoom.status === 'paid'),
      'paid room',
    )
    const tenancyId = requireValue(room.tenancyId, 'paid room tenancyId')

    expect(
      await errorCode(
        callerFor(secondOwner.userId).owner.tenancy.end({ kosId: 'kos-1', tenancyId }),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await errorCode(
        callerFor(secondOwner.userId).owner.tenancy.end({
          kosId: secondOwner.kos[0].id,
          tenancyId,
        }),
      ),
    ).toBe('NOT_FOUND')
    expect((await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } })).status).toBe(
      'ACTIVE',
    )
  })
})

describe('Tandai Lunas through the board', () => {
  it('payment.recordManual turns an overdue room into paid and exposes the receipt', async () => {
    const { firstOwner } = await findTwoOwners()
    const owner = callerFor(firstOwner.userId)
    const initialBoard = await owner.owner.board({ kosId: 'kos-1' })
    const room = requireValue(
      initialBoard.rooms.find((boardRoom) => boardRoom.status === 'overdue'),
      'overdue room',
    )
    const invoice = requireValue(room.invoice, 'overdue room invoice')

    const manualPayment = await owner.payment.recordManual(await cash('kos-1', invoice.id))
    const updatedBoard = await owner.owner.board({ kosId: 'kos-1' })
    const after = requireValue(
      updatedBoard.rooms.find((boardRoom) => boardRoom.id === room.id),
      'paid room after manual payment',
    )

    expect(after.status).toBe('paid')
    expect(after.lastReceipt).toEqual({
      receiptNumber: manualPayment.receiptNumber,
      receiptNo: manualPayment.receiptNo,
    })
  })
})
