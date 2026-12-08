import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { advanceAllWaitlists } from '../../src/waitlist.ts'
import { caller, callerFor, DEMO_STUDENT_ID, newStudent, prisma } from '../helpers.ts'
import { verifyAtCampus } from './gap-helpers.ts'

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

describe('kos.detail demoBlocked', () => {
  async function findKosIds() {
    const demoKos = await prisma.kos.findFirstOrThrow({
      where: { owner: { user: { isDemo: true } } },
      select: { id: true },
    })
    const realKos = await prisma.kos.findFirstOrThrow({
      where: { owner: { user: { isDemo: false } }, archivedAt: null },
      select: { id: true },
    })
    return { demoKos: demoKos.id, realKos: realKos.id }
  }

  it('is true across the demo split when isolation is on', async () => {
    const { demoKos, realKos } = await findKosIds()
    const realStudent = await newStudent()
    process.env.DEMO_ISOLATION = '1'

    expect((await caller.kos.detail({ id: demoKos })).demoBlocked).toBe(true)
    expect((await callerFor(realStudent.id).kos.detail({ id: demoKos })).demoBlocked).toBe(true)
    expect((await caller.kos.detail({ id: realKos })).demoBlocked).toBe(false)
    expect((await callerFor(realStudent.id).kos.detail({ id: realKos })).demoBlocked).toBe(false)
    expect((await callerFor(DEMO_STUDENT_ID).kos.detail({ id: demoKos })).demoBlocked).toBe(false)
    expect((await callerFor(DEMO_STUDENT_ID).kos.detail({ id: realKos })).demoBlocked).toBe(true)
  })

  it('is false everywhere when isolation is off', async () => {
    const { demoKos, realKos } = await findKosIds()
    const realStudent = await newStudent()
    const viewers = [caller, callerFor(realStudent.id), callerFor(DEMO_STUDENT_ID)]

    for (const viewerCaller of viewers) {
      expect((await viewerCaller.kos.detail({ id: demoKos })).demoBlocked).toBe(false)
      expect((await viewerCaller.kos.detail({ id: realKos })).demoBlocked).toBe(false)
    }
  })
})

describe('student verification status extras', () => {
  const fetchStatus = (userId: string) => callerFor(userId).studentVerification.status()

  it('accountCampusEmail: set for an unverified campus-domain account, null for gmail and for verified', async () => {
    const binusStudent = await newStudent()
    await prisma.user.update({
      where: { id: binusStudent.id },
      data: { email: 'Budi@Binus.ac.id' },
    })
    expect((await fetchStatus(binusStudent.id)).accountCampusEmail).toBe('budi@binus.ac.id')

    const gmailStudent = await newStudent()
    await prisma.user.update({
      where: { id: gmailStudent.id },
      data: { email: 'budi@gmail.com' },
    })
    expect((await fetchStatus(gmailStudent.id)).accountCampusEmail).toBeNull()

    await verifyAtCampus(binusStudent.id)
    expect((await fetchStatus(binusStudent.id)).accountCampusEmail).toBeNull()
  })

  it('campusId and campusName follow User.verifiedCampusId', async () => {
    const student = await newStudent()
    expect(await fetchStatus(student.id)).toMatchObject({ campusId: null, campusName: null })

    await verifyAtCampus(student.id, 'binus-syahdan')
    const campus = await prisma.campus.findUniqueOrThrow({
      where: { id: 'binus-syahdan' },
      select: { name: true },
    })

    expect(await fetchStatus(student.id)).toMatchObject({
      state: 'VERIFIED',
      campusId: 'binus-syahdan',
      campusName: campus.name,
    })
  })

  it('lastRejectedDraft is filled only in REJECTED', async () => {
    const student = await newStudent()
    expect((await fetchStatus(student.id)).lastRejectedDraft).toBeNull()

    const createdAt = new Date()
    const document = await prisma.studentDocument.create({
      data: {
        userId: student.id,
        key: `private/ktm/${student.id}/1`,
        contentType: 'image/jpeg',
        status: 'PENDING',
        consentAt: createdAt,
        createdAt,
        campusId: 'binus-syahdan',
        nameOnCard: 'Budi Santoso',
        nim: '2501234567',
        program: 'Ilmu Komputer',
      },
    })
    expect(await fetchStatus(student.id)).toMatchObject({
      state: 'PENDING',
      lastRejectedDraft: null,
    })

    await prisma.studentDocument.update({
      where: { id: document.id },
      data: { status: 'REJECTED', reason: 'Foto buram', reviewer: 'staff' },
    })
    const campus = await prisma.campus.findUniqueOrThrow({
      where: { id: 'binus-syahdan' },
      select: { name: true },
    })
    expect(await fetchStatus(student.id)).toMatchObject({
      state: 'REJECTED',
      lastRejectedDraft: {
        campusId: 'binus-syahdan',
        campusName: campus.name,
        nameOnCard: 'Budi Santoso',
        nim: '2501234567',
        program: 'Ilmu Komputer',
      },
    })

    await prisma.studentDocument.update({
      where: { id: document.id },
      data: { deletedAt: new Date() },
    })
    expect(await fetchStatus(student.id)).toMatchObject({ state: 'NONE', lastRejectedDraft: null })
  })
})

describe('waitlist aheadOffer', () => {
  async function createWaitlistQueue() {
    const owner = await prisma.ownerProfile.findFirstOrThrow({
      where: { user: { isDemo: false } },
      orderBy: { id: 'asc' },
    })
    const kos = await prisma.kos.create({
      data: {
        slug: 'antre-ahead',
        name: 'Kos Antre Ahead',
        gender: 'CAMPUR',
        address: 'Jl. Antre',
        district: 'Kebayoran',
        city: 'Jakarta',
        lat: -6.2,
        lng: 106.8,
        electricityType: 'INCLUDED',
        ownerId: owner.id,
        rooms: {
          create: [
            {
              roomNumber: 'S1',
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
    const tenant = await newStudent()
    const tenancy = await prisma.tenancy.create({
      data: {
        roomId: kos.rooms[0].id,
        userId: tenant.id,
        status: 'ACTIVE',
        startDate: new Date(),
        durationMonths: 6,
      },
    })
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    const firstEntry = await callerFor(firstStudent.id).waitlist.join({
      kosId: kos.id,
      roomType: null,
    })
    const secondEntry = await callerFor(secondStudent.id).waitlist.join({
      kosId: kos.id,
      roomType: null,
    })

    await prisma.tenancy.update({ where: { id: tenancy.id }, data: { status: 'ENDED' } })
    await advanceAllWaitlists(prisma, new Date())

    return {
      kosId: kos.id,
      firstCaller: callerFor(firstStudent.id),
      secondCaller: callerFor(secondStudent.id),
      firstEntry,
      secondEntry,
    }
  }

  it('is set for the student behind a live offer, never exposes who holds it, and clears on expiry', async () => {
    const waitlist = await createWaitlistQueue()
    const offered = await prisma.waitlistEntry.findUniqueOrThrow({
      where: { id: waitlist.firstEntry.id },
    })
    const offerExpiresAt = requireValue(offered.offerExpiresAt, 'offerExpiresAt')
    expect(offered.status).toBe('OFFERED')

    const waitlistStatus = await waitlist.secondCaller.waitlist.status({ kosId: waitlist.kosId })
    const secondMine = requireValue(waitlistStatus.mine, 'second student waitlist status')
    const aheadOffer = requireValue(secondMine.aheadOffer, 'aheadOffer')
    expect(secondMine).toMatchObject({
      status: 'WAITING',
      position: 1,
      aheadOffer: { expiresAt: offerExpiresAt.toISOString() },
    })
    expect(Object.keys(aheadOffer)).toEqual(['expiresAt'])

    const secondMineList = await waitlist.secondCaller.waitlist.mine()
    expect(
      secondMineList.find((entry) => entry.id === waitlist.secondEntry.id)?.aheadOffer?.expiresAt,
    ).toBe(offerExpiresAt.toISOString())
    const firstMineList = await waitlist.firstCaller.waitlist.mine()
    expect(
      firstMineList.find((entry) => entry.id === waitlist.firstEntry.id)?.aheadOffer,
    ).toBeNull()

    await prisma.waitlistEntry.update({
      where: { id: waitlist.firstEntry.id },
      data: { offerExpiresAt: new Date(Date.now() - 60_000) },
    })
    const expiredStatus = await waitlist.secondCaller.waitlist.status({ kosId: waitlist.kosId })
    expect(expiredStatus.mine?.aheadOffer).toBeNull()
    const expiredMineList = await waitlist.secondCaller.waitlist.mine()
    expect(
      expiredMineList.find((entry) => entry.id === waitlist.secondEntry.id)?.aheadOffer,
    ).toBeNull()
  })

  it('is null after the offer is declined', async () => {
    const waitlist = await createWaitlistQueue()
    const before = await waitlist.secondCaller.waitlist.status({ kosId: waitlist.kosId })
    expect(before.mine?.aheadOffer).not.toBeNull()

    await waitlist.firstCaller.waitlist.decline({ entryId: waitlist.firstEntry.id })
    const after = await waitlist.secondCaller.waitlist.status({ kosId: waitlist.kosId })

    expect(after.mine?.aheadOffer).toBeNull()
  })
})
