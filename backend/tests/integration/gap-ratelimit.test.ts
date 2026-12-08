import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { DAY, HOUR, RateLimiter } from '../../src/rateLimit.ts'
import { callerFor, newStudent, prisma } from '../helpers.ts'
import { err as captureError, kosInput, newOwner, roomInput } from './gap-helpers.ts'

const INITIAL_CLOCK_MS = 1_800_000_000_000
const ONE_MINUTE_MS = 60_000

beforeEach(() => resetDb(prisma))

function createClockedLimiter() {
  const clock = { timeMs: INITIAL_CLOCK_MS }
  const limiter = new RateLimiter({ enabled: true, now: () => clock.timeMs })
  return { clock, limiter }
}

async function isRateLimited(promise: Promise<unknown>) {
  const error = await captureError(promise)
  return error?.code === 'TOO_MANY_REQUESTS'
}

async function expectRateLimited(
  action: () => Promise<unknown>,
  limit: number,
  message: string,
) {
  for (let i = 0; i < limit; i++) {
    expect(await isRateLimited(action()), `call ${i + 1} of ${limit}`).toBe(false)
  }

  const error = await captureError(action())

  expect(error?.code).toBe('TOO_MANY_REQUESTS')
  expect(error?.message).toBe(message)
}

function buildPlaceInput(kosId: string, index: number) {
  return {
    kosId,
    name: `Tempat ${index}`,
    category: 'food' as const,
    lat: -6.2005,
    lng: 106.7855,
  }
}

describe('owner-side limits', () => {
  it(
    'kos.create: 5 per day per owner, a second owner is unaffected, the window slides',
    async () => {
    const { limiter, clock } = createClockedLimiter()
    const firstOwner = await newOwner()
    const secondOwner = await newOwner()
    const firstOwnerCaller = callerFor(firstOwner.userId, { limiter })
    const secondOwnerCaller = callerFor(secondOwner.userId, { limiter })

    await expectRateLimited(
      () => firstOwnerCaller.owner.kos.create(kosInput() as never),
      5,
      'Terlalu banyak kos didaftarkan hari ini. Coba lagi besok.',
    )

    expect(
      await isRateLimited(secondOwnerCaller.owner.kos.create(kosInput() as never)),
    ).toBe(false)

    clock.timeMs += DAY + 1

    expect(
      await isRateLimited(firstOwnerCaller.owner.kos.create(kosInput() as never)),
    ).toBe(false)
  })

  it('kos.create: demo owners are exempt from the daily limit', async () => {
    const { limiter } = createClockedLimiter()
    const demoOwner = await newOwner()
    await prisma.user.update({ where: { id: demoOwner.userId }, data: { isDemo: true } })
    const demoCaller = callerFor(demoOwner.userId, { limiter, isDemo: true })

    for (let i = 0; i < 7; i++) {
      expect(await captureError(demoCaller.owner.kos.create(kosInput() as never))).toBeNull()
    }
  })

  it(
    'room.create: 60 per hour per owner, a second owner is unaffected, the window slides',
    async () => {
    const { limiter, clock } = createClockedLimiter()
    const firstOwner = await newOwner()
    const secondOwner = await newOwner()
    const firstKos = await firstOwner.c.owner.kos.create(kosInput() as never)
    const secondKos = await secondOwner.c.owner.kos.create(kosInput() as never)
    const firstOwnerCaller = callerFor(firstOwner.userId, { limiter })
    const secondOwnerCaller = callerFor(secondOwner.userId, { limiter })
    const createRandomRoom = () => {
      const roomNumber = `R${Math.random()}`.slice(0, 8)
      return firstOwnerCaller.owner.room.create({
        ...roomInput({ roomNumber }),
        kosId: firstKos.id,
      } as never)
    }

    await expectRateLimited(
      createRandomRoom,
      60,
      'Terlalu banyak kamar ditambahkan. Coba lagi dalam satu jam.',
    )

    expect(
      await isRateLimited(
        secondOwnerCaller.owner.room.create({
          ...roomInput({ roomNumber: 'B1' }),
          kosId: secondKos.id,
        } as never),
      ),
    ).toBe(false)

    clock.timeMs += HOUR + 1

    expect(
      await isRateLimited(
        firstOwnerCaller.owner.room.create({
          ...roomInput({ roomNumber: 'Z1' }),
          kosId: firstKos.id,
        } as never),
      ),
    ).toBe(false)
  })

  it('image presign: 60 per hour per owner', async () => {
    const { limiter, clock } = createClockedLimiter()
    const owner = await newOwner()
    const kos = await owner.c.owner.kos.create(kosInput() as never)
    const ownerCaller = callerFor(owner.userId, { limiter })
    const presignImage = () =>
      ownerCaller.owner.image.presign({
        kosId: kos.id,
        contentType: 'image/webp',
        contentLength: 1000,
        width: 800,
      })

    await expectRateLimited(
      presignImage,
      60,
      'Terlalu banyak unggahan foto. Coba lagi dalam satu jam.',
    )

    clock.timeMs += HOUR + 1

    expect(await isRateLimited(presignImage())).toBe(false)
  })

  it('owner place add: 30 per day per owner', async () => {
    const { limiter, clock } = createClockedLimiter()
    const owner = await newOwner()
    const kos = await owner.c.owner.kos.create(kosInput() as never)
    const ownerCaller = callerFor(owner.userId, { limiter })

    for (let i = 0; i < 30; i++) {
      expect(
        await captureError(ownerCaller.owner.places.add(buildPlaceInput(kos.id, i) as never)),
      ).toBeNull()
    }

    const conflictError = await captureError(
      ownerCaller.owner.places.add(buildPlaceInput(kos.id, 31) as never),
    )

    expect(conflictError?.code).toBe('CONFLICT')

    await prisma.ownerPlace.deleteMany({ where: { kosId: kos.id } })
    const limitError = await captureError(
      ownerCaller.owner.places.add(buildPlaceInput(kos.id, 32) as never),
    )

    expect(limitError?.message).toBe(
      'Terlalu banyak tempat ditambahkan hari ini. Coba lagi besok.',
    )

    clock.timeMs += DAY + 1

    expect(
      await captureError(ownerCaller.owner.places.add(buildPlaceInput(kos.id, 33) as never)),
    ).toBeNull()
  })

  it('places refresh: 5 per day per kos, another kos is unaffected', async () => {
    const { limiter, clock } = createClockedLimiter()
    const owner = await newOwner()
    const firstKos = await owner.c.owner.kos.create(kosInput() as never)
    const secondKos = await owner.c.owner.kos.create(kosInput({ name: 'Kos Dua' }) as never)
    const ownerCaller = callerFor(owner.userId, { limiter })

    await expectRateLimited(
      () => ownerCaller.owner.places.refresh({ kosId: firstKos.id }),
      5,
      'Pembaruan sekitar kos dibatasi 5 kali per hari.',
    )

    expect(
      await isRateLimited(ownerCaller.owner.places.refresh({ kosId: secondKos.id })),
    ).toBe(false)

    clock.timeMs += DAY + 1

    expect(
      await isRateLimited(ownerCaller.owner.places.refresh({ kosId: firstKos.id })),
    ).toBe(false)
  })
})

describe('signed-in limits', () => {
  it(
    'becomeOwner: 3 per hour (the bucket is only reached by a user who is not yet an owner)',
    async () => {
    const { limiter } = createClockedLimiter()
    const student = await newStudent()

    for (let i = 0; i < 3; i++) {
      limiter.check(`become-owner:${student.id}`, 3, HOUR)
    }

    const error = await captureError(
      callerFor(student.id, { limiter }).owner.becomeOwner({ phone: '0812 3456 7890' }),
    )

    expect(error?.code).toBe('TOO_MANY_REQUESTS')
    expect(error?.message).toBe(
      'Terlalu banyak percobaan mendaftar sebagai pemilik. Coba lagi dalam satu jam.',
    )
  })

  it(
    'address lookup: 20 per minute per user, another user is unaffected, the window slides',
    async () => {
    const { limiter, clock } = createClockedLimiter()
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    const lookupAddress = () =>
      callerFor(firstStudent.id, { limiter }).place.resolveAddress({ q: 'Jl. Uji No. 1 Jakarta' })

    await expectRateLimited(
      lookupAddress,
      20,
      'Terlalu banyak pencarian alamat. Tunggu sebentar lalu coba lagi.',
    )

    expect(
      await isRateLimited(
        callerFor(secondStudent.id, { limiter }).place.resolveAddress({
          q: 'Jl. Uji No. 1 Jakarta',
        }),
      ),
    ).toBe(false)

    clock.timeMs += ONE_MINUTE_MS + 1

    expect(await isRateLimited(lookupAddress())).toBe(false)
  })

  it('reverse lookup: 20 per minute per user', async () => {
    const { limiter } = createClockedLimiter()
    const student = await newStudent()
    const reverseLookup = () =>
      callerFor(student.id, { limiter }).place.reverse({ lat: -6.2, lng: 106.78 })

    await expectRateLimited(
      reverseLookup,
      20,
      'Terlalu banyak pencarian titik. Tunggu sebentar lalu coba lagi.',
    )
  })
})
