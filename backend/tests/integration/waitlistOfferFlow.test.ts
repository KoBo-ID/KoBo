import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { renderEmail } from '../../src/emailTemplates.ts'
import { advanceAllWaitlists, roomClaims } from '../../src/waitlist.ts'
import { callerFor, newStudent, prisma } from '../helpers.ts'

const HOUR_MS = 3_600_000

beforeEach(() => resetDb(prisma))

function getStartDate() {
  return addDays(todayWIB(new Date()), 3)
}

async function catchTrpcError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

async function createOfferedFlow() {
  const owner = await prisma.ownerProfile.findFirstOrThrow(
    { where: { user: { isDemo: false } }, orderBy: { id: 'asc' } },
  )
  const kos = await prisma.kos.create({
    data: {
      slug: 'offer-flow',
      name: 'Kos Offer Flow',
      gender: 'CAMPUR',
      address: 'Jl. Offer',
      district: 'Kebayoran',
      city: 'Jakarta',
      lat: -6.2,
      lng: 106.8,
      electricityType: 'INCLUDED',
      ownerId: owner.id,
      rooms: {
        create: [
          {
            roomNumber: 'O1',
            floor: 1,
            type: 'Standar',
            size: '3 x 3 m',
            bedType: 'Single Bed',
            priceMonthly: 1_500_000,
          },
        ],
      },
    },
    include: { rooms: true },
  })
  const room = kos.rooms[0]
  const tenant = await newStudent()
  const tenancy = await prisma.tenancy.create(
    {
      data: {
        roomId: room.id,
        userId: tenant.id,
        status: 'ACTIVE',
        startDate: new Date(),
        durationMonths: 6,
      },
    },
  )
  await prisma.room.update({ where: { id: room.id }, data: { occupancy: 'OCCUPIED' } })

  const firstStudent = await newStudent()
  const secondStudent = await newStudent()
  const firstEntry = await callerFor(firstStudent.id).waitlist.join(
    { kosId: kos.id, roomType: null },
  )
  const secondEntry = await callerFor(secondStudent.id).waitlist.join(
    { kosId: kos.id, roomType: null },
  )
  const ownerCaller = callerFor(owner.userId)
  await ownerCaller.owner.tenancy.end({ kosId: kos.id, tenancyId: tenancy.id })
  expect(
    (await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: firstEntry.id } })).status,
  ).toBe('OFFERED')

  function expireOffer() {
    return prisma.waitlistEntry.update(
      { where: { id: firstEntry.id }, data: { offerExpiresAt: new Date(Date.now() - 1000) } },
    )
  }

  function applyAsOfferee() {
    return callerFor(firstStudent.id).application.create(
      { roomId: room.id, startDate: getStartDate(), durationMonths: 3 },
    )
  }

  return {
    kos,
    room,
    firstStudent,
    secondStudent,
    firstEntry,
    secondEntry,
    owner: ownerCaller,
    expireOffer,
    applyAsOfferee,
  }
}

function findEntryRow(id: string) {
  return prisma.waitlistEntry.findUniqueOrThrow({ where: { id } })
}

describe('an offer is held while the owner reviews the offeree application', () => {
  it('links the application to the offer and keeps the room past the deadline', async () => {
    const flow = await createOfferedFlow()
    const application = await flow.applyAsOfferee()
    expect((await findEntryRow(flow.firstEntry.id)).applicationId).toBe(application.id)

    await flow.expireOffer()
    await advanceAllWaitlists(prisma)

    expect((await findEntryRow(flow.firstEntry.id)).status).toBe('OFFERED')
    expect((await findEntryRow(flow.secondEntry.id)).status).toBe('WAITING')
    expect((await roomClaims(prisma, flow.kos.id, new Date())).get(flow.room.id)).toBe(
      flow.firstStudent.id,
    )

    const stranger = await newStudent()
    const error = await catchTrpcError(
      callerFor(stranger.id).application.create(
        { roomId: flow.room.id, startDate: getStartDate(), durationMonths: 3 },
      ),
    )
    expect(error?.code).toBe('CONFLICT')
    expect(error?.message).toBe('Kamar ini sedang ditawarkan ke pengantre lain.')
    const myEntries = await callerFor(flow.firstStudent.id).waitlist.mine()
    expect(myEntries.find((item) => item.id === flow.firstEntry.id)?.status).toBe('OFFERED')
  })

  it('without an application the offer still lapses and the queue advances', async () => {
    const flow = await createOfferedFlow()

    await flow.expireOffer()
    await advanceAllWaitlists(prisma)

    expect((await findEntryRow(flow.firstEntry.id)).status).toBe('EXPIRED')
    expect((await findEntryRow(flow.secondEntry.id)).status).toBe('OFFERED')
  })

  it('approval resolves the entry as FULFILLED, even after the deadline', async () => {
    const flow = await createOfferedFlow()
    const application = await flow.applyAsOfferee()
    await flow.expireOffer()

    const decision = await flow.owner.application.decide(
      { kosId: flow.kos.id, applicationId: application.id, decision: 'APPROVE' },
    )

    expect(decision.status).toBe('APPROVED')
    expect((await findEntryRow(flow.firstEntry.id)).status).toBe('FULFILLED')
    expect((await findEntryRow(flow.secondEntry.id)).status).toBe('WAITING')
  })

  it('rejection ends the offer at once, deadline or not, and the next waiter gets the room', async () => {
    const flow = await createOfferedFlow()
    const application = await flow.applyAsOfferee()

    await flow.owner.application.decide(
      { kosId: flow.kos.id, applicationId: application.id, decision: 'REJECT' },
    )
    expect((await roomClaims(prisma, flow.kos.id, new Date())).get(flow.room.id)).not.toBe(
      flow.firstStudent.id,
    )

    await advanceAllWaitlists(prisma)
    expect((await findEntryRow(flow.firstEntry.id)).status).toBe('EXPIRED')
    expect((await findEntryRow(flow.secondEntry.id)).status).toBe('OFFERED')
  })

  it('the offer email asks the student to apply and says it is held during review', () => {
    const renderedEmail = renderEmail(
      'waitlist-offer',
      {
        name: 'Ayu',
        kosName: 'Kos X',
        roomNumber: '1',
        expiresAt: new Date(Date.now() + HOUR_MS).toISOString(),
        url: 'http://x/kos/1',
      },
    )

    expect(renderedEmail?.text).toContain('Ajukan sewa sebelum')
    expect(renderedEmail?.text).toContain('ditahan selama pemilik meninjau')
    expect(renderedEmail?.text).not.toContain('Pesan sebelum')
  })
})

describe('archived kos never hand out offers', () => {
  it('a WAITING entry of an archived kos gets no offer and the room is not claimed', async () => {
    const flow = await createOfferedFlow()
    await prisma.waitlistEntry.updateMany(
      {
        where: { kosId: flow.kos.id },
        data: { status: 'WAITING', offeredRoomId: null, offerExpiresAt: null },
      },
    )
    await prisma.kos.update({ where: { id: flow.kos.id }, data: { archivedAt: new Date() } })

    await advanceAllWaitlists(prisma)

    expect(
      await prisma.waitlistEntry.count({ where: { kosId: flow.kos.id, status: 'OFFERED' } }),
    ).toBe(0)
    const firstUser = await prisma.user.findUniqueOrThrow({ where: { id: flow.firstStudent.id } })
    expect(
      await prisma.emailOutbox.count(
        { where: { template: 'waitlist-offer', to: firstUser.email } },
      ),
    ).toBe(1)
    expect((await roomClaims(prisma, flow.kos.id, new Date())).size).toBe(0)
  })

  it('an archived room is never offered', async () => {
    const flow = await createOfferedFlow()
    await prisma.waitlistEntry.updateMany(
      {
        where: { kosId: flow.kos.id },
        data: { status: 'WAITING', offeredRoomId: null, offerExpiresAt: null },
      },
    )
    await prisma.room.update({ where: { id: flow.room.id }, data: { archivedAt: new Date() } })

    await advanceAllWaitlists(prisma)

    expect(
      await prisma.waitlistEntry.count({ where: { kosId: flow.kos.id, status: 'OFFERED' } }),
    ).toBe(0)
  })
})
