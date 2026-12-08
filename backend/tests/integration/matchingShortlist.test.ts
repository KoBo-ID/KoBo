import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { callerFor, newStudent, prisma } from '../helpers.ts'
import { err, newOwner, startIn, verifyAtCampus } from './gap-helpers.ts'

const DAY_MS = 86_400_000
const ANCHOR_LAT = -6.2017
const ANCHOR_LNG = 106.7819

beforeEach(async () => {
  await resetDb(prisma)
  await prisma.partnerMessage.deleteMany()
  await prisma.connectionReadState.deleteMany()
  await prisma.sharedShortlistItem.deleteMany()
  await prisma.userReport.deleteMany()
  await prisma.userBlock.deleteMany()
  await prisma.partnerConnection.deleteMany()
  await prisma.partnerRequest.deleteMany()
  await prisma.matchingProfile.deleteMany()
})

let personSequence = 0

async function createPerson(overrides: Record<string, unknown> = {}) {
  const student = await newStudent()
  await verifyAtCampus(student.id)
  const matching = callerFor(student.id).matching
  const profile = await matching.profile.upsert({
    displayName: `Teman ${++personSequence}`,
    gender: 'PEREMPUAN',
    birthYear: 2004,
    budgetMin: 1_000_000,
    budgetMax: 2_000_000,
    anchorLat: ANCHOR_LAT,
    anchorLng: ANCHOR_LNG,
    anchorLabel: 'BINUS Anggrek',
    moveInDate: startIn(30),
    smoking: 'TIDAK_MEROKOK_TOLERAN',
    ...overrides,
  })

  return { id: student.id, profileId: profile.id, matching }
}

async function createConnectedPair(overrides: Record<string, unknown> = {}) {
  const first = await createPerson(overrides)
  const second = await createPerson(overrides)
  const request = await prisma.partnerRequest.create({
    data: {
      fromUserId: first.id,
      toUserId: second.id,
      status: 'ACCEPTED',
      expiresAt: new Date(Date.now() + 14 * DAY_MS),
    },
  })
  const [lowerUserId, higherUserId] = [first.id, second.id].sort() as [string, string]
  const connection = await prisma.partnerConnection.create({
    data: { userAId: lowerUserId, userBId: higherUserId, requestId: request.id },
  })

  return { first, second, connection }
}

interface RoomSpec {
  price: number
  max?: number
  perPerson?: number
  occupancy?: 'VACANT' | 'OCCUPIED'
}

let kosSequence = 0

async function createKos(
  ownerId: string,
  rooms: RoomSpec[],
  overrides: Record<string, unknown> = {},
) {
  const sequenceNumber = ++kosSequence

  return prisma.kos.create({
    data: {
      slug: `sl-${Date.now()}-${sequenceNumber}`,
      name: `Kos Sl ${sequenceNumber}`,
      gender: 'CAMPUR',
      address: 'Jl. Sl',
      district: 'Kebayoran',
      city: 'Jakarta',
      lat: ANCHOR_LAT + 0.002,
      lng: ANCHOR_LNG,
      electricityType: 'INCLUDED',
      ownerId,
      ...overrides,
      rooms: {
        create: rooms.map((room, index) => ({
          roomNumber: `R${index}`,
          floor: 1,
          type: 'Standar',
          size: '3 x 3 m',
          bedType: 'Double',
          priceMonthly: room.price,
          maxOccupants: room.max ?? 1,
          pricePerPersonMonthly: room.perPerson ?? null,
          occupancy: room.occupancy ?? 'VACANT',
        })),
      },
    },
  })
}

describe('shortlist: access and freeze', () => {
  it('a non-participant gets NOT_FOUND', async () => {
    const { connection } = await createConnectedPair()
    const owner = await newOwner()
    const property = await createKos(owner.ownerId, [{ price: 1_000_000 }])
    const outsider = await createPerson()

    const blockedCalls = [
      () => outsider.matching.shortlist.list({ connectionId: connection.id }),
      () => outsider.matching.shortlist.add({ connectionId: connection.id, kosId: property.id }),
      () => outsider.matching.shortlist.remove({ connectionId: connection.id, kosId: property.id }),
      () => outsider.matching.shortlist.kosCandidates({ connectionId: connection.id }),
      () => outsider.matching.shortlist.applicationNoteFor({ connectionId: connection.id }),
    ]

    for (const callProcedure of blockedCalls) {
      expect((await err(callProcedure()))?.code).toBe('NOT_FOUND')
    }

    expect(await prisma.sharedShortlistItem.count()).toBe(0)
  })

  it('adds once, labels who added, removes, and freezes after the connection ends', async () => {
    const { first, second, connection } = await createConnectedPair()
    const owner = await newOwner()
    const property = await createKos(owner.ownerId, [{ price: 1_200_000 }, { price: 900_000 }])

    await first.matching.shortlist.add({ connectionId: connection.id, kosId: property.id })
    expect(
      (
        await err(
          second.matching.shortlist.add({ connectionId: connection.id, kosId: property.id }),
        )
      )?.code,
    ).toBe('CONFLICT')

    const firstShortlist = await first.matching.shortlist.list({ connectionId: connection.id })
    const secondShortlist = await second.matching.shortlist.list({ connectionId: connection.id })
    const firstProfile = await prisma.matchingProfile.findUniqueOrThrow({
      where: { id: first.profileId },
    })
    const applicationNote = await second.matching.shortlist.applicationNoteFor({
      connectionId: connection.id,
    })

    expect(firstShortlist).toHaveLength(1)
    expect(firstShortlist[0]).toMatchObject({
      kosId: property.id,
      addedByMe: true,
      addedBy: 'Kamu',
      priceFrom: 900_000,
    })
    expect(secondShortlist[0]).toMatchObject({
      addedByMe: false,
      addedBy: firstProfile.displayName,
    })
    expect(JSON.stringify([firstShortlist, secondShortlist])).not.toContain(first.id)
    expect(applicationNote.note).toBe(`Calon teman sekamar: ${firstProfile.displayName}`)

    await prisma.partnerConnection.update({
      where: { id: connection.id },
      data: { endedAt: new Date(), endReason: 'SELESAI' },
    })
    const secondProperty = await createKos(owner.ownerId, [{ price: 1_000_000 }])

    expect(
      (
        await err(
          first.matching.shortlist.remove({ connectionId: connection.id, kosId: property.id }),
        )
      )?.code,
    ).toBe('FORBIDDEN')
    expect(
      (
        await err(
          first.matching.shortlist.add({ connectionId: connection.id, kosId: secondProperty.id }),
        )
      )?.code,
    ).toBe('FORBIDDEN')
    expect(await first.matching.shortlist.list({ connectionId: connection.id })).toHaveLength(1)
  })

  it('removes on a live connection and says NOT_FOUND for a kos not in the list', async () => {
    const { first, connection } = await createConnectedPair()
    const owner = await newOwner()
    const property = await createKos(owner.ownerId, [{ price: 1_000_000 }])

    expect(
      (
        await err(
          first.matching.shortlist.remove({ connectionId: connection.id, kosId: property.id }),
        )
      )?.code,
    ).toBe('NOT_FOUND')

    await first.matching.shortlist.add({ connectionId: connection.id, kosId: property.id })
    await first.matching.shortlist.remove({ connectionId: connection.id, kosId: property.id })

    expect(await first.matching.shortlist.list({ connectionId: connection.id })).toHaveLength(0)
  })

  it('accepts only public kos: unapproved owner or archived kos is NOT_FOUND', async () => {
    const { first, connection } = await createConnectedPair()
    const approvedOwner = await newOwner()
    const unapprovedOwner = await newOwner()
    await prisma.ownerProfile.update({
      where: { id: unapprovedOwner.ownerId },
      data: { verificationStatus: 'BELUM_KIRIM' },
    })
    const hidden = await createKos(unapprovedOwner.ownerId, [{ price: 1_000_000 }])
    const archived = await createKos(approvedOwner.ownerId, [{ price: 1_000_000 }], {
      archivedAt: new Date(),
    })
    const publicKos = await createKos(approvedOwner.ownerId, [{ price: 1_000_000 }])

    expect(
      (await err(first.matching.shortlist.add({ connectionId: connection.id, kosId: hidden.id })))
        ?.code,
    ).toBe('NOT_FOUND')
    expect(
      (
        await err(
          first.matching.shortlist.add({ connectionId: connection.id, kosId: archived.id }),
        )
      )?.code,
    ).toBe('NOT_FOUND')

    await first.matching.shortlist.add({ connectionId: connection.id, kosId: publicKos.id })
  })
})

describe('shortlist: kosCandidates', () => {
  it('labels capacity honestly, compares per person x2, and respects budget, gender and distance', async () => {
    const { first, connection } = await createConnectedPair()
    const owner = await newOwner()
    const shareRoom = await createKos(owner.ownerId, [{ price: 3_500_000, max: 2 }])
    const perPerson = await createKos(owner.ownerId, [
      { price: 9_000_000, max: 2, perPerson: 1_800_000 },
    ])
    const perPersonTooMuch = await createKos(owner.ownerId, [
      { price: 2_000_000, max: 2, perPerson: 2_500_000 },
    ])
    const unknown = await createKos(owner.ownerId, [{ price: 1_500_000 }])
    const tooPricey = await createKos(owner.ownerId, [{ price: 4_500_000, max: 2 }])
    const male = await createKos(owner.ownerId, [{ price: 1_000_000, max: 2 }], { gender: 'PUTRA' })
    const female = await createKos(owner.ownerId, [{ price: 1_000_000, max: 2 }], {
      gender: 'PUTRI',
    })
    const far = await createKos(owner.ownerId, [{ price: 1_000_000, max: 2 }], {
      lat: ANCHOR_LAT + 0.5,
    })
    const occupied = await createKos(owner.ownerId, [
      { price: 1_000_000, max: 2, occupancy: 'OCCUPIED' },
    ])
    const archived = await createKos(owner.ownerId, [{ price: 1_000_000, max: 2 }], {
      archivedAt: new Date(),
    })

    const candidates = await first.matching.shortlist.kosCandidates({
      connectionId: connection.id,
    })
    const candidatesById = new Map(candidates.map((candidate) => [candidate.kosId, candidate]))

    expect(candidatesById.get(shareRoom.id)).toMatchObject({
      status: 'SHAREABLE',
      price: 3_500_000,
      priceUnit: 'PER_KAMAR',
      roomsFitting: 1,
      inShortlist: false,
    })
    expect(candidatesById.get(perPerson.id)).toMatchObject({
      status: 'SHAREABLE',
      price: 1_800_000,
      priceUnit: 'PER_ORANG',
    })
    expect(candidatesById.get(unknown.id)).toMatchObject({
      status: 'ASK_OWNER',
      price: 1_500_000,
      priceUnit: 'PER_KAMAR',
    })
    expect(candidatesById.get(female.id)?.status).toBe('SHAREABLE')

    for (const excluded of [perPersonTooMuch, tooPricey, male, far, occupied, archived]) {
      expect(candidatesById.has(excluded.id)).toBe(false)
    }

    const firstAskIndex = candidates.findIndex((candidate) => candidate.status === 'ASK_OWNER')
    const askCandidates = candidates.slice(firstAskIndex)
    const areAllAskOwner = askCandidates.every((candidate) => candidate.status === 'ASK_OWNER')

    expect(areAllAskOwner).toBe(true)

    await first.matching.shortlist.add({ connectionId: connection.id, kosId: shareRoom.id })
    const updatedCandidates = await first.matching.shortlist.kosCandidates({
      connectionId: connection.id,
    })

    expect(
      updatedCandidates.find((candidate) => candidate.kosId === shareRoom.id)?.inShortlist,
    ).toBe(true)
  })

  it('a male pair sees PUTRA and CAMPUR but not PUTRI, and results are capped at 30', async () => {
    const { first, connection } = await createConnectedPair({ gender: 'LAKI_LAKI' })
    const owner = await newOwner()
    const putra = await createKos(owner.ownerId, [{ price: 1_000_000, max: 2 }], {
      gender: 'PUTRA',
    })
    const putri = await createKos(owner.ownerId, [{ price: 1_000_000, max: 2 }], {
      gender: 'PUTRI',
    })

    const initialCandidates = await first.matching.shortlist.kosCandidates({
      connectionId: connection.id,
    })
    const candidateIds = initialCandidates.map((candidate) => candidate.kosId)

    expect(candidateIds).toContain(putra.id)
    expect(candidateIds).not.toContain(putri.id)

    for (let i = 0; i < 32; i++) {
      await createKos(owner.ownerId, [{ price: 1_000_000, max: 2 }])
    }

    expect(
      await first.matching.shortlist.kosCandidates({ connectionId: connection.id }),
    ).toHaveLength(30)
  })
})
