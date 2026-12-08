import { addDays, todayWIB } from '@kobo/shared/domain'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { loadFixtureCatalog, removeFixtureCatalog } from '../fixtures/catalog.ts'
import {
  approveApplication,
  caller,
  callerFor,
  cash,
  demoCookie,
  newStudent,
  prisma,
  request,
  vacantRoom,
} from '../helpers.ts'
import {
  err,
  GENERIC_VALIDATION,
  kosInput,
  newOwner,
  paidTenancy,
  roomInput,
  startIn,
  twoOwners,
} from './gap-helpers.ts'

beforeEach(() => resetDb(prisma))

async function expectBadRequest(promise: Promise<unknown>) {
  const error = await err(promise)
  expect(error?.code).toBe('BAD_REQUEST')
}

async function expectLabeledBadRequest(label: string, promise: Promise<unknown>) {
  try {
    await expectBadRequest(promise)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${label}: ${message}`)
  }
}

describe('kos.create and kos.update bounds', () => {
  const oversizedCases: [string, Record<string, unknown>][] = [
    ['name 101 chars', { name: 'n'.repeat(101) }],
    ['address 201 chars', { address: 'a'.repeat(201) }],
    ['lat 90.1', { lat: 90.1 }],
    ['lng 180.1', { lng: 180.1 }],
    ['discount 5,000,001', { studentDiscountAmount: 5_000_001 }],
    ['application fee 1,000,001', { applicationFee: 1_000_001 }],
    ['31 amenities', { privateAmenities: Array.from({ length: 31 }, (_, i) => `a${i}`) }],
    ['floors 61', { floors: 61 }],
    ['yearBuilt 1899', { yearBuilt: 1899 }],
    ['yearBuilt 2101', { yearBuilt: 2101 }],
    [
      '61 facilities',
      {
        facilities: Array.from({ length: 61 }, (_, i) => ({
          label: `f${i}`,
          scope: 'KAMAR',
          group: 'KAMAR',
          status: 'INCLUDED',
        })),
      },
    ],
    ['0 initial rooms', { initialRooms: { count: 0, priceMonthly: 1_000_000 } }],
    ['41 initial rooms', { initialRooms: { count: 41, priceMonthly: 1_000_000 } }],
    ['initial room price 50,000,001', { initialRooms: { count: 1, priceMonthly: 50_000_001 } }],
    ['initial room price 1000.5', { initialRooms: { count: 1, priceMonthly: 1000.5 } }],
  ]

  it('kos.create refuses each violated bound and persists nothing', async () => {
    const owner = await newOwner()

    for (const [label, override] of oversizedCases) {
      await expectLabeledBadRequest(label, owner.c.owner.kos.create(kosInput(override) as never))
    }

    expect(await prisma.kos.count({ where: { ownerId: owner.ownerId } })).toBe(0)
  })

  it('kos.update refuses the same violations and keeps the stored row', async () => {
    const { a: firstOwner } = await twoOwners()
    const firstKos = firstOwner.kos[0]
    if (!firstKos) {
      throw new Error('Expected first owner to have a kos')
    }
    const kosId = firstKos.id
    const before = await prisma.kos.findUniqueOrThrow({ where: { id: kosId } })
    const updateCases = oversizedCases.filter(([, override]) => !('initialRooms' in override))

    for (const [label, override] of updateCases) {
      await expectLabeledBadRequest(
        label,
        callerFor(firstOwner.userId).owner.kos.update({ ...kosInput(override), kosId } as never),
      )
    }

    expect(await prisma.kos.findUniqueOrThrow({ where: { id: kosId } })).toEqual(before)
  })

  it('accepts the exact maxima that are not coordinates', async () => {
    const owner = await newOwner()

    const created = await owner.c.owner.kos.create(
      kosInput({
        name: 'n'.repeat(100),
        address: 'a'.repeat(200),
        studentDiscountAmount: 5_000_000,
        applicationFee: 1_000_000,
        privateAmenities: Array.from({ length: 30 }, (_, i) => `a${i}`.padEnd(60, 'x')),
        floors: 60,
        yearBuilt: 2100,
        initialRooms: { count: 40, priceMonthly: 50_000_000 },
      }) as never,
    )

    expect(await prisma.room.count({ where: { kosId: created.id } })).toBe(40)
    expect(
      (await prisma.kos.findUniqueOrThrow({ where: { id: created.id } })).applicationFee,
    ).toBe(1_000_000)
  })
})

describe('room.create and room.update bounds', () => {
  const invalidRoomCases: [string, Record<string, unknown>][] = [
    ['roomNumber 21 chars', { roomNumber: 'r'.repeat(21) }],
    ['floor 0', { floor: 0 }],
    ['floor 61', { floor: 61 }],
    ['price -1', { priceMonthly: -1 }],
    ['price 0', { priceMonthly: 0 }],
    ['price 50,000,001', { priceMonthly: 50_000_001 }],
    ['price 1000.5', { priceMonthly: 1000.5 }],
    ['empty type', { type: '' }],
  ]

  it('refuses each violation on create and on update, and accepts the exact maxima', async () => {
    const owner = await newOwner()
    const kos = await owner.c.owner.kos.create(
      kosInput({ initialRooms: { count: 1, priceMonthly: 1_000_000 } }) as never,
    )
    const room = await prisma.room.findFirstOrThrow({ where: { kosId: kos.id } })
    const initialRoomCount = await prisma.room.count({ where: { kosId: kos.id } })

    for (const [label, override] of invalidRoomCases) {
      await expectLabeledBadRequest(
        `create ${label}`,
        owner.c.owner.room.create({ ...roomInput(override), kosId: kos.id } as never),
      )
      await expectLabeledBadRequest(
        `update ${label}`,
        owner.c.owner.room.update({
          ...roomInput(override),
          kosId: kos.id,
          roomId: room.id,
        } as never),
      )
    }

    expect(await prisma.room.count({ where: { kosId: kos.id } })).toBe(initialRoomCount)

    const maxRoom = await owner.c.owner.room.create({
      ...roomInput({ roomNumber: 'r'.repeat(20), floor: 60, priceMonthly: 50_000_000 }),
      kosId: kos.id,
    } as never)
    expect(await prisma.room.findUniqueOrThrow({ where: { id: maxRoom.id } })).toMatchObject({
      floor: 60,
      priceMonthly: 50_000_000,
    })
  })
})

describe('rules.set bounds', () => {
  it('refuses oversize rule sets and keeps the stored rules', async () => {
    const owner = await newOwner()
    const kos = await owner.c.owner.kos.create(kosInput() as never)
    const validRuleGroup = {
      categoryTitle: 'Umum',
      rules: ['Jaga kebersihan.'],
      penaltyAmount: 10_000_000,
      penaltyClause: 'c'.repeat(300),
    }
    await owner.c.owner.rules.set({ kosId: kos.id, groups: [validRuleGroup] })
    const stored = await prisma.houseRule.findMany({ where: { kosId: kos.id } })
    expect(stored).toHaveLength(1)

    const invalidAttempts: Record<string, unknown>[] = [
      { groups: Array.from({ length: 11 }, () => validRuleGroup) },
      { groups: [{ ...validRuleGroup, rules: Array.from({ length: 16 }, () => 'a') }] },
      { groups: [{ ...validRuleGroup, rules: ['r'.repeat(141)] }] },
      { groups: [{ ...validRuleGroup, penaltyAmount: 10_000_001 }] },
      { groups: [{ ...validRuleGroup, penaltyClause: 'c'.repeat(301) }] },
      { groups: [{ ...validRuleGroup, rules: [] }] },
      { groups: [{ ...validRuleGroup, categoryTitle: 't'.repeat(61) }] },
    ]
    for (const attempt of invalidAttempts) {
      await expectBadRequest(owner.c.owner.rules.set({ kosId: kos.id, ...attempt } as never))
    }
    expect(await prisma.houseRule.findMany({ where: { kosId: kos.id } })).toEqual(stored)

    await owner.c.owner.rules.set({
      kosId: kos.id,
      groups: Array.from({ length: 10 }, () => ({
        categoryTitle: 't'.repeat(60),
        rules: Array.from({ length: 15 }, () => 'r'.repeat(140)),
      })),
    })
    expect(await prisma.houseRule.count({ where: { kosId: kos.id } })).toBe(10)
  })
})

describe('review text limits', () => {
  it('refuses a 1501-character comment and a 1001-character reply; accepts 1500 and 1000', async () => {
    const student = await newStudent()
    const { tenancy, room } = await paidTenancy(student.id)
    const studentCaller = callerFor(student.id)

    await expectBadRequest(
      studentCaller.review.create({
        tenancyId: tenancy.id,
        rating: 4,
        subRatings: {},
        comment: 'k'.repeat(1501),
      }),
    )
    expect(await prisma.review.count({ where: { tenancyId: tenancy.id } })).toBe(0)

    const created = await studentCaller.review.create({
      tenancyId: tenancy.id,
      rating: 4,
      subRatings: {},
      comment: 'k'.repeat(1500),
    })
    await expectBadRequest(
      studentCaller.review.update({
        reviewId: created.id,
        rating: 4,
        subRatings: {},
        comment: 'k'.repeat(1501),
      }),
    )
    expect(
      (await prisma.review.findUniqueOrThrow({ where: { id: created.id } })).comment,
    ).toHaveLength(1500)

    const kos = await prisma.kos.findUniqueOrThrow({ where: { id: room.kosId } })
    const owner = await prisma.ownerProfile.findUniqueOrThrow({ where: { id: kos.ownerId } })
    await expectBadRequest(
      callerFor(owner.userId).review.reply({
        kosId: room.kosId,
        reviewId: created.id,
        text: 'r'.repeat(1001),
      }),
    )
    await callerFor(owner.userId).review.reply({
      kosId: room.kosId,
      reviewId: created.id,
      text: 'r'.repeat(1000),
    })
    expect(
      (await prisma.review.findUniqueOrThrow({ where: { id: created.id } })).ownerReply,
    ).toHaveLength(1000)
  })
})

describe('application.create bounds', () => {
  it('refuses each violation and creates no application; accepts the exact limits', async () => {
    const room = await vacantRoom()
    const base = { roomId: room.id, startDate: startIn(5), durationMonths: 3 }
    const invalidCases: [string, Record<string, unknown>][] = [
      ['program 81 chars', { program: 'a'.repeat(81) }],
      ['semester 0', { semester: 0 }],
      ['semester 15', { semester: 15 }],
      ['semester 1.5', { semester: 1.5 }],
      ['note 501 chars', { note: 'n'.repeat(501) }],
      ['0 months', { durationMonths: 0 }],
      ['13 months', { durationMonths: 13 }],
      ['1.5 months', { durationMonths: 1.5 }],
      ['startDate abc', { startDate: 'abc' }],
    ]

    for (const [label, override] of invalidCases) {
      const studentCaller = callerFor((await newStudent()).id)
      await expectLabeledBadRequest(
        label,
        studentCaller.application.create({ ...base, ...override }),
      )
    }

    const impossibleDateError = await err(
      callerFor((await newStudent()).id).application.create({ ...base, startDate: '2026-02-30' }),
    )
    expect(impossibleDateError?.code).toBe('BAD_REQUEST')

    const farDateError = await err(
      callerFor((await newStudent()).id).application.create({
        ...base,
        startDate: addDays(todayWIB(new Date()), 400),
      }),
    )
    expect([farDateError?.code, farDateError?.message]).toEqual([
      'BAD_REQUEST',
      'Tanggal mulai terlalu jauh dari hari ini.',
    ])
    expect(await prisma.rentalApplication.count({ where: { roomId: room.id } })).toBe(0)

    const firstApplication = await callerFor((await newStudent()).id).application.create({
      ...base,
      program: 'ab',
      semester: 14,
      durationMonths: 12,
      note: 'n'.repeat(500),
    })
    expect(firstApplication.status).toBe('PENDING')

    const secondApplication = await callerFor((await newStudent()).id).application.create({
      ...base,
      program: 'o'.repeat(80),
      semester: 1,
      durationMonths: 1,
    })
    expect(secondApplication.status).toBe('PENDING')
  })
})

describe('visit.create bounds', () => {
  it('refuses a 301-character note, an unknown slot and a malformed date; accepts 300 characters', async () => {
    const { a: firstOwner } = await twoOwners()
    const firstKos = firstOwner.kos[0]
    if (!firstKos) {
      throw new Error('Expected first owner to have a kos')
    }
    const kosId = firstKos.id
    const studentCaller = callerFor((await newStudent()).id)
    const base = { kosId, date: startIn(2), timeSlot: 'PAGI' as const }

    await expectBadRequest(studentCaller.visit.create({ ...base, notes: 'n'.repeat(301) }))
    await expectBadRequest(studentCaller.visit.create({ ...base, timeSlot: 'MALAM' } as never))
    await expectBadRequest(studentCaller.visit.create({ ...base, date: '2026-1-1' }))
    expect(await prisma.visit.count({ where: { kosId } })).toBe(
      await prisma.visit.count({
        where: { kosId, status: { in: ['SCHEDULED', 'COMPLETED', 'CANCELLED'] } },
      }),
    )

    const createdVisit = await studentCaller.visit.create({ ...base, notes: 'n'.repeat(300) })
    expect(createdVisit.id).toBeTruthy()
  })
})

describe('profile and emergency-contact bounds', () => {
  it('refuses each violation and stores nothing', async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)
    const before = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    const contact = {
      name: 'Bu Sari',
      relation: 'Ibu',
      phone: '081200000009',
      consent: true as const,
    }

    await expectBadRequest(studentCaller.auth.updateEmergencyContact({ ...contact, name: 'S' }))
    await expectBadRequest(
      studentCaller.auth.updateEmergencyContact({ ...contact, name: 'n'.repeat(81) }),
    )
    await expectBadRequest(
      studentCaller.auth.updateEmergencyContact({ ...contact, relation: 'r'.repeat(41) }),
    )
    await expectBadRequest(studentCaller.auth.updateEmergencyContact({ ...contact, phone: 'abc' }))
    await expectBadRequest(
      studentCaller.auth.updateEmergencyContact({ ...contact, consent: false } as never),
    )
    await expectBadRequest(
      studentCaller.auth.updateProfile({ name: 'n'.repeat(81), phone: null, campus: null }),
    )
    expect(await prisma.user.findUniqueOrThrow({ where: { id: student.id } })).toEqual(before)

    await studentCaller.auth.updateEmergencyContact({
      ...contact,
      name: 'n'.repeat(80),
      relation: 'r'.repeat(40),
    })
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: student.id } })).emergencyContactName,
    ).toHaveLength(80)
  })
})

describe('public search, detail and list bounds', () => {
  it('refuses out-of-range filters, ids and limits', async () => {
    const { a: firstOwner } = await twoOwners()
    const firstKos = firstOwner.kos[0]
    if (!firstKos) {
      throw new Error('Expected first owner to have a kos')
    }
    const id = firstKos.id

    await expectBadRequest(caller.kos.search({ lat: -6.2 } as never))
    await expectBadRequest(caller.kos.search({ lat: 91, lng: 106.8 }))
    await expectBadRequest(caller.kos.search({ lat: -6.2, lng: 106.8, radius: 100 }))
    await expectBadRequest(caller.kos.search({ regionCode: '1.2' }))
    await expectBadRequest(caller.kos.search({ maxPrice: -1 }))
    await expectBadRequest(caller.kos.search({ q: 'q'.repeat(101) }))
    await expectBadRequest(caller.kos.detail({ id: '' }))
    await expectBadRequest(caller.kos.detail({ id: 'i'.repeat(65) }))
    await expectBadRequest(caller.kos.list({ limit: 0 }))
    await expectBadRequest(caller.kos.list({ limit: 201 }))

    expect((await caller.kos.detail({ id })).id).toBe(id)
    expect((await caller.kos.search({ q: 'q'.repeat(100) })).length).toBeGreaterThanOrEqual(0)
    expect((await caller.kos.list({ limit: 200 })).length).toBeGreaterThan(0)
  })
})

describe('photo bounds and the 12-photo cap', () => {
  it('refuses bad presign/confirm/reorder inputs and the 13th photo', async () => {
    const owner = await newOwner()
    const kos = await owner.c.owner.kos.create(kosInput() as never)
    const base = {
      kosId: kos.id,
      contentType: 'image/webp' as const,
      contentLength: 1000,
      width: 800,
    }

    await expectBadRequest(owner.c.owner.image.presign({ ...base, width: 99 }))
    await expectBadRequest(owner.c.owner.image.presign({ ...base, width: 4001 }))
    await expectBadRequest(owner.c.owner.image.presign({ ...base, contentLength: 0 }))
    await expectBadRequest(
      owner.c.owner.image.presign({ ...base, contentLength: 2 * 1024 * 1024 + 1 }),
    )
    await expectBadRequest(
      owner.c.owner.image.confirm({
        kosId: kos.id,
        key: `kos/${kos.id}/x.webp`,
        width: 800,
        height: 600,
        order: 101,
      }),
    )
    await expectBadRequest(
      owner.c.owner.image.reorder({
        kosId: kos.id,
        imageIds: Array.from({ length: 25 }, (_, i) => `i${i}`),
      }),
    )

    for (let i = 0; i < 12; i++) {
      await prisma.kosImage.create({
        data: {
          kosId: kos.id,
          key: `kos/${kos.id}/00000000-0000-4000-8000-${String(i).padStart(12, '0')}-800.webp`,
          order: i,
          width: 800,
          height: 600,
        },
      })
    }

    const presignError = await err(owner.c.owner.image.presign(base))
    if (presignError === null) {
      const presigned = await owner.c.owner.image.presign(base)
      const confirmError = await err(
        owner.c.owner.image.confirm({
          kosId: kos.id,
          key: presigned.key,
          width: 800,
          height: 600,
          order: 12,
        }),
      )
      expect(confirmError).not.toBeNull()
    }
    expect(await prisma.kosImage.count({ where: { kosId: kos.id } })).toBeLessThanOrEqual(12)
  })
})

describe('recordManual bounds', () => {
  it('refuses amounts, references, notes and methods outside the schema and records no payment', async () => {
    const room = await vacantRoom()
    const booking = await approveApplication((await newStudent()).id, room.id)
    const owner = await prisma.ownerProfile.findUniqueOrThrow({
      where: { id: booking.room.kos.ownerId },
    })
    const ownerCaller = callerFor(owner.userId)
    const base = await cash(booking.room.kosId, booking.invoiceId)
    const transfer = { ...base, method: 'BANK_TRANSFER' as const, reference: 'TRF-001' }
    const invalidOverrides: Record<string, unknown>[] = [
      { confirmedAmount: 0 },
      { confirmedAmount: 1.5 },
      { ...transfer, reference: 'ab' },
      { ...transfer, reference: 'r'.repeat(65) },
      { ...transfer, reference: 'TRF<>1' },
      { note: 'n'.repeat(501) },
      { method: 'CARD' },
    ]

    for (const override of invalidOverrides) {
      await expectBadRequest(ownerCaller.payment.recordManual({ ...base, ...override } as never))
    }

    expect(
      await prisma.payment.count({ where: { invoiceId: booking.invoiceId, provider: 'MANUAL' } }),
    ).toBe(0)
  })
})

describe('location inputs', () => {
  it('refuses coordinates outside Indonesia, malformed codes and too-short queries', async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    await expectBadRequest(studentCaller.place.reverse({ lat: 6.01, lng: 106.8 }))
    await expectBadRequest(studentCaller.place.reverse({ lat: -6.2, lng: 94.9 }))

    for (const code of ['1', '99.1', 'abc', '99.01.01.12']) {
      await expectBadRequest(caller.region.get({ code }))
      await expectBadRequest(caller.region.outline({ code }))
    }

    await expectBadRequest(caller.region.children({ parentCode: '99.1' }))
    await expectBadRequest(caller.region.search({ q: 'a' }))
    await expectBadRequest(caller.region.search({ q: 'ab', level: 5 }))
    await expectBadRequest(caller.region.search({ q: 'ab', limit: 21 }))
    await expectBadRequest(caller.campus.search({ q: 'a' }))
    await expectBadRequest(studentCaller.place.resolveAddress({ q: 'abcd' }))
    await expectBadRequest(caller.waitlist.status({ kosId: '' }))
    await expectBadRequest(studentCaller.waitlist.join({ kosId: 'x', roomType: '' }))
    await expectBadRequest(studentCaller.waitlist.join({ kosId: 'x', roomType: 't'.repeat(61) }))
  })

  it('refuses owner place inputs outside the schema', async () => {
    const { a: firstOwner } = await twoOwners()
    const firstKos = firstOwner.kos[0]
    if (!firstKos) {
      throw new Error('Expected first owner to have a kos')
    }
    const kosId = firstKos.id
    const ownerCaller = callerFor(firstOwner.userId)
    const base = { kosId, name: 'Warung Bu Sri', category: 'food' as const, lat: -6.2, lng: 106.8 }

    await expectBadRequest(ownerCaller.owner.places.add({ ...base, name: 'W' }))
    await expectBadRequest(ownerCaller.owner.places.add({ ...base, note: 'n'.repeat(141) }))
    await expectBadRequest(
      ownerCaller.owner.places.add({ ...base, category: 'casino' } as never),
    )
    await expectBadRequest(ownerCaller.owner.places.add({ ...base, lat: -11.1 }))
  })
})

describe('over HTTP every bound collapses to the one generic Indonesian message', () => {
  it('answers a public query and an owner mutation with the generic text and no schema detail', async () => {
    const encodedInput = encodeURIComponent(JSON.stringify({ lat: 91, lng: 106.8 }))
    const queryResponse = await request(`/api/trpc/kos.search?input=${encodedInput}`)
    expect(queryResponse.status).toBe(400)
    expect(((await queryResponse.json()) as { error: { message: string } }).error.message).toBe(
      GENERIC_VALIDATION,
    )

    const cookie = await demoCookie('owner')
    const kos = await prisma.kos.findFirstOrThrow({ where: { owner: { user: { isDemo: true } } } })
    const mutationResponse = await request('/api/trpc/owner.room.create', {
      cookie,
      body: { ...roomInput({ floor: 61 }), kosId: kos.id },
    })
    expect(mutationResponse.status).toBe(400)
    const text = await mutationResponse.text()
    expect((JSON.parse(text) as { error: { message: string } }).error.message).toBe(
      GENERIC_VALIDATION,
    )
    expect(text).not.toMatch(/too_big|invalid_type|floor/)
  })
})

describe('region.get and owner.places.preview succeed', () => {
  it('returns a known region from the fixture catalogue, nothing for an unknown code, and the nearby view of an own kos', async () => {
    await loadFixtureCatalog(prisma)

    try {
      const known = await caller.region.get({ code: '99.01.01' })
      expect(known?.region).toMatchObject({ code: '99.01.01', name: 'Satu' })
      expect(known?.ancestors.map((region) => region.code)).toEqual(['99', '99.01'])
      expect(await caller.region.get({ code: '98' })).toBeNull()

      const { a: firstOwner } = await twoOwners()
      const firstKos = firstOwner.kos[0]
      if (!firstKos) {
        throw new Error('Expected first owner to have a kos')
      }
      const ownerCaller = callerFor(firstOwner.userId)
      const kosId = firstKos.id
      expect(await ownerCaller.owner.places.preview({ kosId })).toBeNull()

      const place = await prisma.placeCatalog.findFirstOrThrow({
        where: { category: 'food', name: 'Warung Bu Sri' },
      })
      await prisma.kosPlace.create({
        data: {
          kosId,
          placeId: place.id,
          category: 'food',
          distanceM: 100,
          mode: 'walk',
          rank: 1,
          catalogVersion: 'fixture',
          sourceLabel: 'OpenStreetMap',
        },
      })

      const view = await ownerCaller.owner.places.preview({ kosId })
      expect(view?.groups.map((group) => group.category)).toEqual(['food'])
      expect(view?.groups[0]?.items).toMatchObject([
        { id: place.id, name: 'Warung Bu Sri', distanceM: 100 },
      ])
      expect(view?.attributions.length).toBeGreaterThan(0)
    } finally {
      await removeFixtureCatalog(prisma)
    }
  })
})
