import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { DEMO_EMAILS } from '../../src/demo.ts'
import { resetDemo } from '../../src/demoReset.ts'
import { renderEmail } from '../../src/emailTemplates.ts'
import { advanceAllWaitlists } from '../../src/waitlist.ts'
import { approveApplication, callerFor, newStudent, prisma } from '../helpers.ts'

const HOUR_MS = 3_600_000

beforeEach(() => resetDb(prisma))

async function catchTrpcError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

async function getErrorCode(promise: Promise<unknown>) {
  const error = await catchTrpcError(promise)
  return error?.code
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be defined`)
  }
  return value
}

function getStartDate() {
  return addDays(todayWIB(new Date()), 3)
}

let kosSequence = 0

async function createTestKos(rooms: { n: string; type: string }[]) {
  const owner = await prisma.ownerProfile.findFirstOrThrow(
    { where: { user: { isDemo: false } }, orderBy: { id: 'asc' } },
  )
  kosSequence += 1
  const sequence = kosSequence

  const kos = await prisma.kos.create({
    data: {
      slug: `antre-${sequence}`,
      name: `Kos Antre ${sequence}`,
      gender: 'CAMPUR',
      address: 'Jl. Antre',
      district: 'Kebayoran',
      city: 'Jakarta',
      lat: -6.2,
      lng: 106.8,
      electricityType: 'INCLUDED',
      ownerId: owner.id,
      rooms: {
        create: rooms.map(
          (roomSpec) => ({
            roomNumber: roomSpec.n,
            floor: 1,
            type: roomSpec.type,
            size: '3 x 3 m',
            bedType: 'Single Bed',
            priceMonthly: 1_500_000,
          }),
        ),
      },
    },
    include: { rooms: true },
  })
  const byNumber = Object.fromEntries(kos.rooms.map((room) => [room.roomNumber, room]))

  return {
    kos,
    owner: callerFor(owner.userId).owner,
    ownerUserId: owner.userId,
    room: (roomNumber: string) => byNumber[roomNumber],
  }
}

async function occupyRoom(roomId: string) {
  const tenant = await newStudent()
  const tenancy = await prisma.tenancy.create(
    {
      data: {
        roomId,
        userId: tenant.id,
        status: 'ACTIVE',
        startDate: new Date(),
        durationMonths: 6,
      },
    },
  )
  await prisma.room.update({ where: { id: roomId }, data: { occupancy: 'OCCUPIED' } })

  return tenancy.id
}

async function createFullKos(
  rooms = [{ n: 'S1', type: 'Standar' }, { n: 'D1', type: 'Deluxe' }],
) {
  const kosFixture = await createTestKos(rooms)
  const tenancies: Record<string, string> = {}

  for (const room of kosFixture.kos.rooms) {
    tenancies[room.roomNumber] = await occupyRoom(room.id)
  }

  return { ...kosFixture, tenancies }
}

async function joinWaitlist(kosId: string, roomType: string | null = null) {
  const student = await newStudent()
  const entry = await callerFor(student.id).waitlist.join({ kosId, roomType })
  return { student, caller: callerFor(student.id), entry }
}

function findEntryRow(id: string) {
  return prisma.waitlistEntry.findUniqueOrThrow({ where: { id } })
}

describe('waitlist.join', () => {
  it('is refused while a matching bookable room exists', async () => {
    const kosFixture = await createTestKos([{ n: 'S1', type: 'Standar' }])
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    const error = await catchTrpcError(
      studentCaller.waitlist.join({ kosId: kosFixture.kos.id, roomType: null }),
    )

    expect(error?.code).toBe('BAD_REQUEST')
    expect(error?.message).toBe('Masih ada kamar kosong, silakan langsung pesan.')
    expect(
      await getErrorCode(
        studentCaller.waitlist.join({ kosId: kosFixture.kos.id, roomType: 'Standar' }),
      ),
    ).toBe('BAD_REQUEST')
  })

  it('succeeds when the kos is full, and when only other types are free', async () => {
    const fullFixture = await createFullKos()
    const firstWaiter = await joinWaitlist(fullFixture.kos.id)

    expect(firstWaiter.entry).toMatchObject(
      {
        status: 'WAITING',
        position: 1,
        roomType: null,
        kos: { id: fullFixture.kos.id },
        offer: null,
      },
    )

    const mixedFixture = await createTestKos(
      [{ n: 'S1', type: 'Standar' }, { n: 'D1', type: 'Deluxe' }],
    )
    await occupyRoom(mixedFixture.room('D1').id)
    const deluxeWaiter = await joinWaitlist(mixedFixture.kos.id, 'Deluxe')
    expect(deluxeWaiter.entry.status).toBe('WAITING')

    const student = await newStudent()
    expect(
      await getErrorCode(
        callerFor(student.id).waitlist.join({ kosId: mixedFixture.kos.id, roomType: 'Standar' }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(
        callerFor(student.id).waitlist.join({ kosId: mixedFixture.kos.id, roomType: null }),
      ),
    ).toBe('BAD_REQUEST')
  })

  it('requires a signed-in user', async () => {
    const fullFixture = await createFullKos()
    const { caller } = await import('../helpers.ts')
    expect(
      await getErrorCode(caller.waitlist.join({ kosId: fullFixture.kos.id, roomType: null })),
    ).toBe('UNAUTHORIZED')
  })

  it('rejects a duplicate live entry for the same kos with CONFLICT', async () => {
    const fullFixture = await createFullKos()
    const waiter = await joinWaitlist(fullFixture.kos.id)

    const error = await catchTrpcError(
      waiter.caller.waitlist.join({ kosId: fullFixture.kos.id, roomType: 'Deluxe' }),
    )

    expect(error?.code).toBe('CONFLICT')
    expect(error?.message).toBe('Anda sudah ada di daftar tunggu kos ini.')
  })

  it('rejects a sixth live entry across kos', async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    for (let i = 0; i < 5; i++) {
      const kosFixture = await createFullKos([{ n: 'S1', type: 'Standar' }])
      await studentCaller.waitlist.join({ kosId: kosFixture.kos.id, roomType: null })
    }

    const sixthKos = await createFullKos([{ n: 'S1', type: 'Standar' }])
    expect(
      await getErrorCode(
        studentCaller.waitlist.join({ kosId: sixthKos.kos.id, roomType: null }),
      ),
    ).toBe('BAD_REQUEST')
  })

  it("forbids the kos's own owner", async () => {
    const fullFixture = await createFullKos()
    expect(
      await getErrorCode(
        callerFor(fullFixture.ownerUserId).waitlist.join(
          { kosId: fullFixture.kos.id, roomType: null },
        ),
      ),
    ).toBe('FORBIDDEN')
  })

  it('rejects a room type the kos does not have, and an unknown kos', async () => {
    const fullFixture = await createFullKos()
    const student = await newStudent()

    expect(
      await getErrorCode(
        callerFor(student.id).waitlist.join({ kosId: fullFixture.kos.id, roomType: 'Suite' }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(
        callerFor(student.id).waitlist.join({ kosId: 'kos-tidak-ada', roomType: null }),
      ),
    ).toBe('NOT_FOUND')
  })

  it('lets a student with an ACTIVE tenancy elsewhere join', async () => {
    const fullFixture = await createFullKos()
    const tenancy = await prisma.tenancy.findUniqueOrThrow(
      { where: { id: fullFixture.tenancies.S1 } },
    )
    const otherKos = await createFullKos()

    const entry = await callerFor(tenancy.userId).waitlist.join(
      { kosId: otherKos.kos.id, roomType: null },
    )

    expect(entry.status).toBe('WAITING')
  })
})

describe('queue positions', () => {
  it('counts only earlier competing entries (mixed any / typed queue)', async () => {
    const fullFixture = await createFullKos()
    const firstWaiter = await joinWaitlist(fullFixture.kos.id, 'Deluxe')
    const secondWaiter = await joinWaitlist(fullFixture.kos.id, 'Standar')
    const thirdWaiter = await joinWaitlist(fullFixture.kos.id, null)
    const fourthWaiter = await joinWaitlist(fullFixture.kos.id, 'Deluxe')

    const waiters = [firstWaiter, secondWaiter, thirdWaiter, fourthWaiter]
    expect(waiters.map((waiter) => waiter.entry.position)).toEqual([1, 1, 3, 3])

    const status = await callerFor(fourthWaiter.student.id).waitlist.status(
      { kosId: fullFixture.kos.id },
    )
    expect(status.mine).toMatchObject({ id: fourthWaiter.entry.id, position: 3 })
    expect(status.full).toBe(true)
    expect(status.types).toEqual([
      { roomType: 'Deluxe', waiting: 3 },
      { roomType: 'Standar', waiting: 2 },
    ])
  })

  it('goes down after a leave, an offer and an owner removal', async () => {
    const fullFixture = await createFullKos([{ n: 'S1', type: 'Standar' }])
    const firstWaiter = await joinWaitlist(fullFixture.kos.id)
    const secondWaiter = await joinWaitlist(fullFixture.kos.id)
    const thirdWaiter = await joinWaitlist(fullFixture.kos.id)
    const fourthWaiter = await joinWaitlist(fullFixture.kos.id)

    async function getPosition(waiter: typeof firstWaiter) {
      return (await waiter.caller.waitlist.mine())[0].position
    }

    expect(await getPosition(fourthWaiter)).toBe(4)

    await firstWaiter.caller.waitlist.leave({ entryId: firstWaiter.entry.id })
    expect(await getPosition(fourthWaiter)).toBe(3)

    await fullFixture.owner.waitlist.remove(
      { kosId: fullFixture.kos.id, entryId: secondWaiter.entry.id },
    )
    expect(await getPosition(fourthWaiter)).toBe(2)

    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )
    expect((await thirdWaiter.caller.waitlist.mine())[0]).toMatchObject(
      { status: 'OFFERED', position: null },
    )
    expect(await getPosition(fourthWaiter)).toBe(1)
  })

  it('a signed-out visitor sees the queue without a personal entry', async () => {
    const fullFixture = await createFullKos()
    await joinWaitlist(fullFixture.kos.id)
    const { caller } = await import('../helpers.ts')

    const status = await caller.waitlist.status({ kosId: fullFixture.kos.id })

    expect(status.mine).toBeNull()
    expect(status.types.every((roomTypeSummary) => roomTypeSummary.waiting === 1)).toBe(true)
  })
})

describe('releasing a room', () => {
  it('ending a tenancy offers the room to #1, queues the email and leaves #2 waiting', async () => {
    const fullFixture = await createFullKos([{ n: 'S1', type: 'Standar' }])
    const firstWaiter = await joinWaitlist(fullFixture.kos.id)
    const secondWaiter = await joinWaitlist(fullFixture.kos.id)

    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )

    const firstRow = await findEntryRow(firstWaiter.entry.id)
    expect(firstRow).toMatchObject(
      { status: 'OFFERED', offeredRoomId: fullFixture.room('S1').id },
    )
    const offerExpiresAt = requireValue(firstRow.offerExpiresAt, 'offerExpiresAt')
    expect(offerExpiresAt.getTime() - Date.now()).toBeGreaterThan(23 * HOUR_MS)
    expect((await findEntryRow(secondWaiter.entry.id)).status).toBe('WAITING')

    const mails = await prisma.emailOutbox.findMany({ where: { template: 'waitlist-offer' } })
    expect(mails).toHaveLength(1)
    expect(mails[0].to).toBe(firstWaiter.student.email)
    expect(mails[0].payload).toMatchObject(
      {
        kosName: fullFixture.kos.name,
        roomNumber: 'S1',
        url: expect.stringContaining(`/kos/${fullFixture.kos.id}`),
      },
    )
    const rendered = renderEmail('waitlist-offer', mails[0].payload)
    expect(rendered?.subject).toBe(`Kamar di ${fullFixture.kos.name} tersedia untuk Anda`)
    expect(rendered?.text).toContain('untuk Anda')
    expect(rendered?.text).not.toContain('untukmu')
    expect(rendered?.text).toContain('WIB')
    expect(rendered?.text).toContain('S1')
  })

  it('the offered student sees the offer in waitlist.mine and kos.detail marks the room', async () => {
    const fullFixture = await createFullKos([{ n: 'S1', type: 'Standar' }])
    const firstWaiter = await joinWaitlist(fullFixture.kos.id)
    const secondWaiter = await joinWaitlist(fullFixture.kos.id)

    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )

    const myEntry = (await firstWaiter.caller.waitlist.mine())[0]
    expect(myEntry.offer).toMatchObject(
      { roomId: fullFixture.room('S1').id, roomNumber: 'S1', priceMonthly: 1_500_000 },
    )
    const firstDetail = await firstWaiter.caller.kos.detail({ id: fullFixture.kos.id })
    expect(firstDetail.rooms[0]).toMatchObject({ reservedForWaitlist: false, offeredToMe: true })
    const kosList = await firstWaiter.caller.kos.list()
    const listedKos = requireValue(
      kosList.find((item) => item.id === fullFixture.kos.id),
      'listed kos',
    )
    const vacantCount = firstDetail.rooms.filter((room) => room.status === 'vacant').length
    expect(listedKos.availableRooms).toBe(vacantCount - 1)

    const secondDetail = await secondWaiter.caller.kos.detail({ id: fullFixture.kos.id })
    expect(secondDetail.rooms[0]).toMatchObject({ reservedForWaitlist: true, offeredToMe: false })
    const { caller } = await import('../helpers.ts')
    expect(
      (await caller.kos.detail({ id: fullFixture.kos.id })).rooms[0],
    ).toMatchObject({ reservedForWaitlist: true, offeredToMe: false })
  })

  it('respects room type: a freed Standar room skips a Deluxe entry', async () => {
    const fullFixture = await createFullKos()
    const deluxeWaiter = await joinWaitlist(fullFixture.kos.id, 'Deluxe')
    const standarWaiter = await joinWaitlist(fullFixture.kos.id, 'Standar')
    const anyWaiter = await joinWaitlist(fullFixture.kos.id, null)

    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )

    expect((await findEntryRow(deluxeWaiter.entry.id)).status).toBe('WAITING')
    expect(await findEntryRow(standarWaiter.entry.id)).toMatchObject(
      { status: 'OFFERED', offeredRoomId: fullFixture.room('S1').id },
    )
    expect((await findEntryRow(anyWaiter.entry.id)).status).toBe('WAITING')

    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.D1 },
    )
    expect(await findEntryRow(deluxeWaiter.entry.id)).toMatchObject(
      { status: 'OFFERED', offeredRoomId: fullFixture.room('D1').id },
    )
    expect((await findEntryRow(anyWaiter.entry.id)).status).toBe('WAITING')
  })

  it('gives a free room that only an any-type entry fits to that entry', async () => {
    const fullFixture = await createFullKos()
    await joinWaitlist(fullFixture.kos.id, 'Deluxe')
    const anyWaiter = await joinWaitlist(fullFixture.kos.id, null)

    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )

    expect(await findEntryRow(anyWaiter.entry.id)).toMatchObject(
      { status: 'OFFERED', offeredRoomId: fullFixture.room('S1').id },
    )
  })

  it('a free room that matches nobody stays open to normal booking', async () => {
    const fullFixture = await createFullKos()
    const deluxeWaiter = await joinWaitlist(fullFixture.kos.id, 'Deluxe')
    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )
    expect((await findEntryRow(deluxeWaiter.entry.id)).status).toBe('WAITING')

    const stranger = await newStudent()
    const approval = await approveApplication(
      stranger.id,
      fullFixture.room('S1').id,
      { startDate: getStartDate(), durationMonths: 3 },
    )

    expect(approval.room.id).toBe(fullFixture.room('S1').id)
    expect((await findEntryRow(deluxeWaiter.entry.id)).status).toBe('WAITING')
  })

  it('a new room or a type change can be offered too', async () => {
    const firstFixture = await createFullKos()
    const deluxeWaiter = await joinWaitlist(firstFixture.kos.id, 'Deluxe')

    await firstFixture.owner.room.create(
      {
        kosId: firstFixture.kos.id,
        roomNumber: 'D9',
        floor: 2,
        type: 'Deluxe',
        size: '4 x 4 m',
        bedType: 'Queen Bed',
        priceMonthly: 2_000_000,
      },
    )
    expect((await findEntryRow(deluxeWaiter.entry.id)).status).toBe('OFFERED')

    const secondFixture = await createFullKos(
      [{ n: 'S1', type: 'Standar' }, { n: 'S2', type: 'Standar' }, { n: 'D1', type: 'Deluxe' }],
    )
    const wantsDeluxe = await joinWaitlist(secondFixture.kos.id, 'Deluxe')
    await secondFixture.owner.tenancy.end(
      { kosId: secondFixture.kos.id, tenancyId: secondFixture.tenancies.S2 },
    )
    expect((await findEntryRow(wantsDeluxe.entry.id)).status).toBe('WAITING')

    await secondFixture.owner.room.update(
      {
        kosId: secondFixture.kos.id,
        roomId: secondFixture.room('S2').id,
        roomNumber: 'S2',
        floor: 1,
        type: 'Deluxe',
        size: '3 x 3 m',
        bedType: 'Single Bed',
        priceMonthly: 1_500_000,
      },
    )
    expect(await findEntryRow(wantsDeluxe.entry.id)).toMatchObject(
      { status: 'OFFERED', offeredRoomId: secondFixture.room('S2').id },
    )
  })
})

describe('booking guard', () => {
  async function createOfferedFixture() {
    const fullFixture = await createFullKos([{ n: 'S1', type: 'Standar' }])
    const firstWaiter = await joinWaitlist(fullFixture.kos.id)
    const secondWaiter = await joinWaitlist(fullFixture.kos.id)
    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )

    return {
      fullFixture,
      firstWaiter,
      secondWaiter,
      roomId: fullFixture.room('S1').id,
    }
  }

  it("refuses another student's booking of the offered room, including the next in line", async () => {
    const { firstWaiter, secondWaiter, roomId } = await createOfferedFixture()
    const strangerCaller = callerFor((await newStudent()).id)

    for (const otherCaller of [secondWaiter.caller, strangerCaller]) {
      const error = await catchTrpcError(
        otherCaller.application.create(
          { roomId, startDate: getStartDate(), durationMonths: 3 },
        ),
      )
      expect(error?.code).toBe('CONFLICT')
      expect(error?.message).toBe('Kamar ini sedang ditawarkan ke pengantre lain.')
    }

    expect((await findEntryRow(firstWaiter.entry.id)).status).toBe('OFFERED')
    expect(await prisma.tenancy.count({ where: { roomId, status: 'PENDING' } })).toBe(0)
  })

  it('lets the offeree book it and marks the entry FULFILLED', async () => {
    const { firstWaiter, secondWaiter, roomId } = await createOfferedFixture()

    const approval = await approveApplication(
      firstWaiter.student.id,
      roomId,
      { startDate: getStartDate(), durationMonths: 3 },
    )

    expect(approval.room.id).toBe(roomId)
    expect(await findEntryRow(firstWaiter.entry.id)).toMatchObject({ status: 'FULFILLED' })
    expect((await findEntryRow(firstWaiter.entry.id)).resolvedAt).not.toBeNull()
    expect((await findEntryRow(secondWaiter.entry.id)).status).toBe('WAITING')
  })

  it('queue-jump: a hold lapses with no tick, and a stranger booking the room gets CONFLICT because #1 holds the offer', async () => {
    const fullFixture = await createFullKos([{ n: 'S1', type: 'Standar' }])
    await prisma.tenancy.update(
      {
        where: { id: fullFixture.tenancies.S1 },
        data: { status: 'PENDING', expiresAt: new Date(Date.now() + HOUR_MS) },
      },
    )
    const firstWaiter = await joinWaitlist(fullFixture.kos.id)
    await prisma.tenancy.update(
      { where: { id: fullFixture.tenancies.S1 }, data: { expiresAt: new Date(Date.now() - 1000) } },
    )
    expect((await findEntryRow(firstWaiter.entry.id)).status).toBe('WAITING')

    const stranger = await newStudent()
    const error = await catchTrpcError(
      callerFor(stranger.id).application.create(
        { roomId: fullFixture.room('S1').id, startDate: getStartDate(), durationMonths: 3 },
      ),
    )

    expect(error?.code).toBe('CONFLICT')
    expect(error?.message).toBe('Kamar ini sedang ditawarkan ke pengantre lain.')
    expect(await findEntryRow(firstWaiter.entry.id)).toMatchObject(
      { status: 'OFFERED', offeredRoomId: fullFixture.room('S1').id },
    )
    expect(
      await prisma.emailOutbox.count(
        { where: { template: 'waitlist-offer', to: firstWaiter.student.email } },
      ),
    ).toBe(1)
  })

  it("booking another open room closes the student's waiting entry, and releases an offer they did not use", async () => {
    const firstFixture = await createFullKos(
      [{ n: 'S1', type: 'Standar' }, { n: 'D1', type: 'Deluxe' }],
    )
    const deluxeWaiter = await joinWaitlist(firstFixture.kos.id, 'Deluxe')
    const standarWaiter = await joinWaitlist(firstFixture.kos.id, 'Standar')
    await firstFixture.owner.tenancy.end(
      { kosId: firstFixture.kos.id, tenancyId: firstFixture.tenancies.S1 },
    )
    expect((await findEntryRow(standarWaiter.entry.id)).status).toBe('OFFERED')
    expect(
      await getErrorCode(
        deluxeWaiter.caller.application.create(
          { roomId: firstFixture.room('S1').id, startDate: getStartDate(), durationMonths: 3 },
        ),
      ),
    ).toBe('CONFLICT')

    const secondFixture = await createFullKos(
      [{ n: 'S1', type: 'Standar' }, { n: 'D1', type: 'Deluxe' }],
    )
    const wantsDeluxe = await joinWaitlist(secondFixture.kos.id, 'Deluxe')
    await secondFixture.owner.tenancy.end(
      { kosId: secondFixture.kos.id, tenancyId: secondFixture.tenancies.S1 },
    )

    await approveApplication(
      wantsDeluxe.student.id,
      secondFixture.room('S1').id,
      { startDate: getStartDate(), durationMonths: 3 },
    )

    expect((await findEntryRow(wantsDeluxe.entry.id)).status).toBe('FULFILLED')
  })
})

describe('lapse, decline and leave', () => {
  async function createOfferedFixture() {
    const fullFixture = await createFullKos([{ n: 'S1', type: 'Standar' }])
    const firstWaiter = await joinWaitlist(fullFixture.kos.id)
    const secondWaiter = await joinWaitlist(fullFixture.kos.id)
    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )

    return { fullFixture, firstWaiter, secondWaiter }
  }

  it('an offer past its deadline becomes EXPIRED and the next entry is offered', async () => {
    const { firstWaiter, secondWaiter } = await createOfferedFixture()

    await advanceAllWaitlists(prisma, new Date(Date.now() + 25 * HOUR_MS))

    expect(await findEntryRow(firstWaiter.entry.id)).toMatchObject({ status: 'EXPIRED' })
    expect((await findEntryRow(firstWaiter.entry.id)).resolvedAt).not.toBeNull()
    expect((await findEntryRow(secondWaiter.entry.id)).status).toBe('OFFERED')
    expect(
      await prisma.emailOutbox.count(
        { where: { template: 'waitlist-offer', to: secondWaiter.student.email } },
      ),
    ).toBe(1)
    expect((await firstWaiter.caller.waitlist.mine())[0]).toMatchObject(
      { status: 'EXPIRED', position: null },
    )
  })

  it('an offer that is past its deadline but not yet advanced reads as EXPIRED to the student', async () => {
    const { firstWaiter } = await createOfferedFixture()
    await prisma.waitlistEntry.update(
      {
        where: { id: firstWaiter.entry.id },
        data: { offerExpiresAt: new Date(Date.now() - 1000) },
      },
    )

    const myEntry = (await firstWaiter.caller.waitlist.mine())[0]

    expect(myEntry).toMatchObject({ status: 'EXPIRED', offer: null })
  })

  it('decline marks DECLINED and passes the room on', async () => {
    const { firstWaiter, secondWaiter } = await createOfferedFixture()

    await firstWaiter.caller.waitlist.decline({ entryId: firstWaiter.entry.id })

    expect((await findEntryRow(firstWaiter.entry.id)).status).toBe('DECLINED')
    expect(await findEntryRow(secondWaiter.entry.id)).toMatchObject({ status: 'OFFERED' })
    expect(
      await getErrorCode(firstWaiter.caller.waitlist.decline({ entryId: firstWaiter.entry.id })),
    ).toBe('CONFLICT')
    const strangerCaller = callerFor((await newStudent()).id)
    expect(
      await getErrorCode(strangerCaller.waitlist.decline({ entryId: secondWaiter.entry.id })),
    ).toBe('FORBIDDEN')
  })

  it('leaving while OFFERED passes the room on; leaving while WAITING does not', async () => {
    const { firstWaiter, secondWaiter } = await createOfferedFixture()

    await firstWaiter.caller.waitlist.leave({ entryId: firstWaiter.entry.id })
    expect((await findEntryRow(firstWaiter.entry.id)).status).toBe('LEFT')
    expect((await findEntryRow(secondWaiter.entry.id)).status).toBe('OFFERED')

    const fullFixture = await createFullKos([{ n: 'S1', type: 'Standar' }])
    const waiter = await joinWaitlist(fullFixture.kos.id)
    await waiter.caller.waitlist.leave({ entryId: waiter.entry.id })
    expect((await findEntryRow(waiter.entry.id)).status).toBe('LEFT')
    expect(
      await getErrorCode(waiter.caller.waitlist.leave({ entryId: waiter.entry.id })),
    ).toBe('CONFLICT')
    expect(
      (await waiter.caller.waitlist.join({ kosId: fullFixture.kos.id, roomType: null })).status,
    ).toBe('WAITING')
  })

  it("cannot touch somebody else's entry", async () => {
    const { firstWaiter } = await createOfferedFixture()
    const otherCaller = callerFor((await newStudent()).id)
    expect(
      await getErrorCode(otherCaller.waitlist.leave({ entryId: firstWaiter.entry.id })),
    ).toBe('FORBIDDEN')
  })

  it('an unpaid hold from a waitlist booking lapses and the next tick offers the room to the next entry', async () => {
    const { fullFixture, firstWaiter, secondWaiter } = await createOfferedFixture()
    const roomId = fullFixture.room('S1').id
    const booked = await approveApplication(
      firstWaiter.student.id,
      roomId,
      { startDate: getStartDate(), durationMonths: 3 },
    )
    expect((await findEntryRow(firstWaiter.entry.id)).status).toBe('FULFILLED')
    expect((await findEntryRow(secondWaiter.entry.id)).status).toBe('WAITING')

    await prisma.tenancy.update(
      { where: { id: booked.tenancyId }, data: { expiresAt: new Date(Date.now() - 1000) } },
    )
    await advanceAllWaitlists(prisma, new Date())

    expect(await findEntryRow(secondWaiter.entry.id)).toMatchObject(
      { status: 'OFFERED', offeredRoomId: roomId },
    )
    expect((await findEntryRow(firstWaiter.entry.id)).status).toBe('FULFILLED')
  })
})

describe('owner waitlist', () => {
  it('lists the queue in order with positions, offers first', async () => {
    const fullFixture = await createFullKos(
      [{ n: 'S1', type: 'Standar' }, { n: 'D1', type: 'Deluxe' }],
    )
    const firstWaiter = await joinWaitlist(fullFixture.kos.id, 'Deluxe')
    const secondWaiter = await joinWaitlist(fullFixture.kos.id, 'Standar')
    const thirdWaiter = await joinWaitlist(fullFixture.kos.id, null)

    const initialEntries = await fullFixture.owner.waitlistEntries({ kosId: fullFixture.kos.id })
    expect(
      initialEntries.map((entry) => [entry.id, entry.position, entry.status]),
    ).toEqual([
      [firstWaiter.entry.id, 1, 'WAITING'],
      [secondWaiter.entry.id, 1, 'WAITING'],
      [thirdWaiter.entry.id, 3, 'WAITING'],
    ])
    expect(initialEntries[0].user).toMatchObject(
      { name: firstWaiter.student.name, campusVerified: false },
    )

    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )
    const updatedEntries = await fullFixture.owner.waitlistEntries({ kosId: fullFixture.kos.id })
    const waitingEntries = updatedEntries.slice(1)
    expect(updatedEntries[0]).toMatchObject(
      {
        id: secondWaiter.entry.id,
        status: 'OFFERED',
        position: null,
        offer: { roomNumber: 'S1' },
      },
    )
    expect(waitingEntries.map((entry) => [entry.id, entry.position])).toEqual([
      [firstWaiter.entry.id, 1],
      [thirdWaiter.entry.id, 2],
    ])
    const summary = (await fullFixture.owner.board({ kosId: fullFixture.kos.id })).summary
    expect(summary.waitlistCount).toBe(3)
  })

  it('remove is scoped to the kos: a foreign entry id is NOT_FOUND, a foreign kos is FORBIDDEN', async () => {
    const firstFixture = await createFullKos()
    const secondFixture = await createFullKos()
    const ownWaiter = await joinWaitlist(firstFixture.kos.id)
    const foreignWaiter = await joinWaitlist(secondFixture.kos.id)

    expect(
      await getErrorCode(
        firstFixture.owner.waitlist.remove(
          { kosId: firstFixture.kos.id, entryId: foreignWaiter.entry.id },
        ),
      ),
    ).toBe('NOT_FOUND')
    expect((await findEntryRow(foreignWaiter.entry.id)).status).toBe('WAITING')

    const otherCaller = callerFor((await newStudent()).id)
    expect(
      await getErrorCode(
        otherCaller.owner.waitlist.remove(
          { kosId: firstFixture.kos.id, entryId: ownWaiter.entry.id },
        ),
      ),
    ).toBe('FORBIDDEN')

    await firstFixture.owner.waitlist.remove(
      { kosId: firstFixture.kos.id, entryId: ownWaiter.entry.id },
    )
    expect((await findEntryRow(ownWaiter.entry.id)).status).toBe('REMOVED')
    expect(
      await getErrorCode(
        firstFixture.owner.waitlist.remove(
          { kosId: firstFixture.kos.id, entryId: ownWaiter.entry.id },
        ),
      ),
    ).toBe('CONFLICT')
  })

  it('removing an OFFERED entry passes the room on', async () => {
    const fullFixture = await createFullKos([{ n: 'S1', type: 'Standar' }])
    const firstWaiter = await joinWaitlist(fullFixture.kos.id)
    const secondWaiter = await joinWaitlist(fullFixture.kos.id)
    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )

    await fullFixture.owner.waitlist.remove(
      { kosId: fullFixture.kos.id, entryId: firstWaiter.entry.id },
    )

    expect((await findEntryRow(secondWaiter.entry.id)).status).toBe('OFFERED')
  })
})

describe('deleting with a live offer', () => {
  it('refuses kos.delete and room.delete until the offer is gone', async () => {
    const fullFixture = await createFullKos([{ n: 'S1', type: 'Standar' }])
    const waiter = await joinWaitlist(fullFixture.kos.id)
    await fullFixture.owner.tenancy.end(
      { kosId: fullFixture.kos.id, tenancyId: fullFixture.tenancies.S1 },
    )
    const roomId = fullFixture.room('S1').id

    const attempts = [
      () => fullFixture.owner.room.delete({ kosId: fullFixture.kos.id, roomId }),
      () => fullFixture.owner.kos.delete({ kosId: fullFixture.kos.id }),
    ]
    for (const attempt of attempts) {
      const error = await catchTrpcError(attempt())
      expect(error?.code).toBe('CONFLICT')
      expect(error?.message).toBe('Masih ada penawaran daftar tunggu aktif.')
    }

    await waiter.caller.waitlist.decline({ entryId: waiter.entry.id })
    expect(
      await fullFixture.owner.room.delete({ kosId: fullFixture.kos.id, roomId }),
    ).toEqual({ id: roomId, archived: true })
    const archivedRoom = await prisma.room.findUniqueOrThrow({ where: { id: roomId } })
    expect(archivedRoom.archivedAt).not.toBeNull()
  })

  it('cascades waiting entries when a kos with no live offer is deleted', async () => {
    const kosFixture = await createTestKos([{ n: 'S1', type: 'Standar' }])
    const entry = await prisma.waitlistEntry.create(
      { data: { kosId: kosFixture.kos.id, userId: (await newStudent()).id } },
    )

    await kosFixture.owner.kos.delete({ kosId: kosFixture.kos.id })

    expect(await prisma.waitlistEntry.count({ where: { id: entry.id } })).toBe(0)
  })
})

describe('resetDemo', () => {
  it("removes the demo student's entries and demo-owned queues but keeps real users' entries elsewhere", async () => {
    const demoStudent = await prisma.user.findUniqueOrThrow(
      { where: { email: DEMO_EMAILS.student } },
    )
    const firstKos = await createFullKos()
    const secondKos = await createFullKos()
    const realStudent = await newStudent()
    const demoEntry = await callerFor(demoStudent.id).waitlist.join(
      { kosId: firstKos.kos.id, roomType: null },
    )
    const realEntry = await callerFor(realStudent.id).waitlist.join(
      { kosId: secondKos.kos.id, roomType: null },
    )

    await resetDemo(prisma, new Date())

    expect(await prisma.waitlistEntry.count({ where: { id: demoEntry.id } })).toBe(0)
    expect((await findEntryRow(realEntry.id)).status).toBe('WAITING')
  })

  it("drops the queue of a kos the demo owner added, and leaves queues on other owners' kos", async () => {
    const demoOwner = await prisma.ownerProfile.findFirstOrThrow(
      { where: { user: { email: DEMO_EMAILS.owner } } },
    )
    const addedKos = await prisma.kos.create({
      data: {
        slug: 'demo-tambahan',
        name: 'Demo Tambahan',
        gender: 'CAMPUR',
        address: 'x',
        district: 'x',
        city: 'x',
        lat: 0,
        lng: 0,
        electricityType: 'INCLUDED',
        ownerId: demoOwner.id,
      },
    })
    const realStudent = await newStudent()
    const entry = await prisma.waitlistEntry.create(
      { data: { kosId: addedKos.id, userId: realStudent.id } },
    )

    await resetDemo(prisma, new Date())

    expect(await prisma.waitlistEntry.count({ where: { id: entry.id } })).toBe(0)
  })
})
