import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { caller, callerFor, DEMO_STUDENT_ID, newStudent, prisma } from '../helpers.ts'
import { newOwner, startIn, verifyAtCampus } from './gap-helpers.ts'

beforeEach(() => resetDb(prisma))
afterEach(() => {
  delete process.env.DEMO_ISOLATION
})

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }
  return value
}

describe('demo listings flag and DEMO_ISOLATION filtering', () => {
  it('flags isDemoListing on list, search, and detail; hides demo listings from anonymous and real viewers when DEMO_ISOLATION=1; keeps them for demo viewers and direct kos.detail', async () => {
    const demoKos = await prisma.kos.findFirstOrThrow({
      where: { owner: { user: { isDemo: true } } },
      select: { id: true },
    })
    const realKos = await prisma.kos.findFirstOrThrow({
      where: { owner: { user: { isDemo: false } }, archivedAt: null },
      select: { id: true },
    })
    const realStudent = await newStudent()

    const unfiltered = await caller.kos.list()
    expect(unfiltered.find((listing) => listing.id === demoKos.id)?.isDemoListing).toBe(true)
    expect(unfiltered.find((listing) => listing.id === realKos.id)?.isDemoListing).toBe(false)

    process.env.DEMO_ISOLATION = '1'

    const anonList = await caller.kos.list()
    expect(anonList.some((listing) => listing.isDemoListing)).toBe(false)
    expect(anonList.some((listing) => listing.id === demoKos.id)).toBe(false)
    expect(anonList.some((listing) => listing.id === realKos.id)).toBe(true)

    const anonSearch = await caller.kos.search({})
    expect(anonSearch.some((listing) => listing.isDemoListing)).toBe(false)
    expect(anonSearch.some((listing) => listing.id === demoKos.id)).toBe(false)

    const realList = await callerFor(realStudent.id).kos.list()
    expect(realList.some((listing) => listing.isDemoListing)).toBe(false)
    expect(realList.some((listing) => listing.id === demoKos.id)).toBe(false)

    const realSearch = await callerFor(realStudent.id).kos.search({})
    expect(realSearch.some((listing) => listing.isDemoListing)).toBe(false)

    const demoList = await callerFor(DEMO_STUDENT_ID).kos.list()
    expect(demoList.find((listing) => listing.id === demoKos.id)?.isDemoListing).toBe(true)
    expect(demoList.find((listing) => listing.id === realKos.id)?.isDemoListing).toBe(false)

    const demoSearch = await callerFor(DEMO_STUDENT_ID).kos.search({})
    expect(demoSearch.find((listing) => listing.id === demoKos.id)?.isDemoListing).toBe(true)
    expect(demoSearch.find((listing) => listing.id === realKos.id)?.isDemoListing).toBe(false)

    const anonDetail = await caller.kos.detail({ id: demoKos.id })
    expect(anonDetail.id).toBe(demoKos.id)
    expect(anonDetail.isDemoListing).toBe(true)

    const realDetail = await callerFor(realStudent.id).kos.detail({ id: demoKos.id })
    expect(realDetail.isDemoListing).toBe(true)

    const realKosDetail = await caller.kos.detail({ id: realKos.id })
    expect(realKosDetail.isDemoListing).toBe(false)
  })
})

describe('roommate shortlist shareable room', () => {
  const CAMPUS_LAT = -6.2017
  const CAMPUS_LNG = 106.7819
  let profileSequence = 0

  async function makePair() {
    const makePerson = async () => {
      const student = await newStudent()
      await verifyAtCampus(student.id)
      const matchingCaller = callerFor(student.id).matching

      await matchingCaller.profile.upsert({
        displayName: `ShortlistTester ${++profileSequence}`,
        gender: 'PEREMPUAN',
        birthYear: 2004,
        budgetMin: 1_000_000,
        budgetMax: 2_500_000,
        anchorLat: CAMPUS_LAT,
        anchorLng: CAMPUS_LNG,
        anchorLabel: 'BINUS Anggrek',
        moveInDate: startIn(30),
        smoking: 'TIDAK_MEROKOK_TOLERAN',
      })

      return { id: student.id, matchingCaller }
    }

    const firstPerson = await makePerson()
    const secondPerson = await makePerson()
    const partnerRequest = await prisma.partnerRequest.create({
      data: {
        fromUserId: firstPerson.id,
        toUserId: secondPerson.id,
        status: 'ACCEPTED',
        expiresAt: new Date(Date.now() + 14 * 86_400_000),
      },
    })
    const [firstUserId, secondUserId] = [firstPerson.id, secondPerson.id].sort() as [string, string]
    const connection = await prisma.partnerConnection.create({
      data: { userAId: firstUserId, userBId: secondUserId, requestId: partnerRequest.id },
    })

    return { firstPerson, secondPerson, connection }
  }

  it('returns shareable: null for a single-room kos and picks the cheapest vacant maxOccupants >= 2 room for a mixed kos', async () => {
    const { firstPerson, connection } = await makePair()
    const owner = await newOwner()

    const singleOnly = await prisma.kos.create({
      data: {
        slug: `shortlist-single-${Date.now()}`,
        name: 'Kos Single Only',
        gender: 'CAMPUR',
        address: 'Jl. Single',
        district: 'Kemanggisan',
        city: 'Jakarta',
        lat: CAMPUS_LAT,
        lng: CAMPUS_LNG,
        electricityType: 'INCLUDED',
        ownerId: owner.ownerId,
        rooms: {
          create: [
            {
              roomNumber: 'S1',
              floor: 1,
              type: 'Standar',
              size: '3x3',
              bedType: 'Single',
              priceMonthly: 1_500_000,
              maxOccupants: 1,
              occupancy: 'VACANT',
            },
            {
              roomNumber: 'S2',
              floor: 1,
              type: 'Berdua',
              size: '4x4',
              bedType: 'Twin',
              priceMonthly: 2_400_000,
              maxOccupants: 2,
              occupancy: 'OCCUPIED',
            },
          ],
        },
      },
    })

    const mixed = await prisma.kos.create({
      data: {
        slug: `shortlist-mixed-${Date.now()}`,
        name: 'Kos Mixed',
        gender: 'CAMPUR',
        address: 'Jl. Mixed',
        district: 'Kemanggisan',
        city: 'Jakarta',
        lat: CAMPUS_LAT,
        lng: CAMPUS_LNG,
        electricityType: 'INCLUDED',
        ownerId: owner.ownerId,
        rooms: {
          create: [
            {
              roomNumber: 'M1',
              floor: 1,
              type: 'Standar',
              size: '3x3',
              bedType: 'Single',
              priceMonthly: 1_800_000,
              maxOccupants: 1,
              occupancy: 'VACANT',
            },
            {
              roomNumber: 'M2',
              floor: 1,
              type: 'Deluxe Berdua',
              size: '4x4',
              bedType: 'Twin',
              priceMonthly: 3_000_000,
              maxOccupants: 2,
              pricePerPersonMonthly: null,
              occupancy: 'VACANT',
            },
            {
              roomNumber: 'M3',
              floor: 2,
              type: 'Twin Hemat',
              size: '4x4',
              bedType: 'Twin',
              priceMonthly: 2_800_000,
              maxOccupants: 2,
              pricePerPersonMonthly: 1_300_000,
              occupancy: 'VACANT',
            },
          ],
        },
      },
      include: { rooms: true },
    })
    const twinRoom = requireValue(
      mixed.rooms.find((room) => room.roomNumber === 'M3'),
      'M3 room',
    )

    await firstPerson.matchingCaller.shortlist.add({
      connectionId: connection.id,
      kosId: singleOnly.id,
    })
    await firstPerson.matchingCaller.shortlist.add({
      connectionId: connection.id,
      kosId: mixed.id,
    })

    const entries = await firstPerson.matchingCaller.shortlist.list({
      connectionId: connection.id,
    })
    const singleEntry = requireValue(
      entries.find((entry) => entry.kosId === singleOnly.id),
      'single kos shortlist entry',
    )
    const mixedEntry = requireValue(
      entries.find((entry) => entry.kosId === mixed.id),
      'mixed kos shortlist entry',
    )

    expect(singleEntry.priceFrom).toBe(1_500_000)
    expect(singleEntry.shareable).toBeNull()
    expect(mixedEntry.priceFrom).toBe(1_800_000)
    expect(mixedEntry.shareable).toEqual({
      roomId: twinRoom.id,
      type: 'Twin Hemat',
      pricePerPerson: 1_300_000,
      priceMonthly: 2_800_000,
      maxOccupants: 2,
    })
  })
})
