import { IMAGE_MAX_PER_KOS } from '@kobo/shared/schemas'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { GeocoderUnavailable, NominatimGeocoder } from '../../src/geocode.ts'
import { fingerprint } from '../../src/payment/webhook.ts'
import { RateLimiter } from '../../src/rateLimit.ts'
import { createFakeStorage } from '../../src/storage.ts'
import { appRouter } from '../../src/trpc/router.ts'
import { createCallerFactory } from '../../src/trpc/trpc.ts'
import { auth, callerFor, paymentService, prisma, storage } from '../helpers.ts'

const SEARCHES_PER_MINUTE = 30
const FLOOD_SIZE = 6
const MIN_FLOODED_OUT = 4
const FLOOD_SETTLE_DELAY_MS = 20
const FLOOD_RELEASE_ROUNDS = 20
const FLOOD_RELEASE_DELAY_MS = 5
const EXTRA_IMAGES_OVER_QUOTA = 4
const IMAGE_WIDTH = 800
const IMAGE_HEIGHT = 600
const WEBHOOK_TIMESTAMP = '2026-10-14T03:00:00.000Z'

beforeEach(() => resetDb(prisma))

const SERPONG = {
  lat: '-6.3',
  lon: '106.67',
  display_name: 'Serpong, Tangerang Selatan, Banten, Indonesia',
}

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds))

const findFirstOwnerWithKos = () =>
  prisma.ownerProfile.findFirstOrThrow({
    where: { kos: { some: {} } },
    include: { kos: { orderBy: { createdAt: 'asc' } } },
    orderBy: { id: 'asc' },
  })

describe('place.search per-IP limit', () => {
  const anonymousCaller = (ip: string, limiter: RateLimiter) =>
    createCallerFactory(appRouter)({
      prisma,
      auth,
      storage: createFakeStorage(),
      paymentService,
      geocoder: { search: async () => null, resolveAddress: async () => null },
      limiter,
      headers: new Headers({ 'cf-connecting-ip': ip }),
      resHeaders: new Headers(),
      getSession: async () => null,
    })

  it('refuses the 31st search in a minute from one IP with an Indonesian message, other IPs unaffected', async () => {
    const limiter = new RateLimiter({ enabled: true })
    const caller = anonymousCaller('203.0.113.7', limiter)
    for (let i = 0; i < SEARCHES_PER_MINUTE; i++) {
      await caller.place.search({ q: `serpong ${i}` })
    }

    await expect(caller.place.search({ q: 'serpong' })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      message: expect.stringContaining('Terlalu banyak pencarian lokasi'),
    } satisfies Partial<TRPCError>)
    await expect(
      anonymousCaller('203.0.113.8', limiter).place.search({ q: 'serpong' }),
    ).resolves.toBeNull()
  })

  it('public search floods fill only their own queue lane, so the owner address lookup still gets a slot', async () => {
    const releases: (() => void)[] = []
    const fetchImpl = (async () => {
      await new Promise<void>((resolve) => releases.push(resolve))
      return new Response(JSON.stringify([SERPONG]), { status: 200 })
    }) as unknown as typeof fetch
    const geocoder = new NominatimGeocoder({
      userAgent: 'KoBo/test',
      fetchImpl,
      minIntervalMs: 0,
      sleep: async () => undefined,
    })
    const runSearch = async (query: string) => {
      try {
        await geocoder.search(query)
        return 'ok'
      } catch (error) {
        return error instanceof GeocoderUnavailable ? 'full' : 'err'
      }
    }
    const runOwnerLookup = async () => {
      try {
        await geocoder.resolveAddress('Jl. Contoh No. 1 Serpong')
        return 'ok'
      } catch {
        return 'full'
      }
    }
    const flood = Array.from({ length: FLOOD_SIZE }, (_, index) => runSearch(`flood ${index}`))
    const ownerLookup = runOwnerLookup()
    await wait(FLOOD_SETTLE_DELAY_MS)
    for (let i = 0; i < FLOOD_RELEASE_ROUNDS; i++) {
      releases.splice(0).forEach((release) => release())
      await wait(FLOOD_RELEASE_DELAY_MS)
    }

    expect(await ownerLookup).toBe('ok')
    const outcomes = await Promise.all(flood)
    const flooded = outcomes.filter((outcome) => outcome === 'full')
    expect(flooded.length).toBeGreaterThanOrEqual(MIN_FLOODED_OUT)
  })
})

describe('webhook fingerprint', () => {
  it('differs when status, amount or payment ids differ for the same event, resource and timestamp', () => {
    const completed = {
      status: 'COMPLETED',
      amount: 1000,
      paymentRequestId: 'pr_1',
      paymentId: 'py_1',
    }
    const computeFingerprint = (details: typeof completed) =>
      fingerprint('payment_session.completed', 'ps_1', WEBHOOK_TIMESTAMP, details)
    const base = computeFingerprint(completed)

    expect(computeFingerprint({ ...completed })).toBe(base)
    expect(computeFingerprint({ ...completed, amount: 2000 })).not.toBe(base)
    expect(computeFingerprint({ ...completed, paymentId: 'py_2' })).not.toBe(base)
    expect(computeFingerprint({ ...completed, status: 'PENDING' })).not.toBe(base)
  })
})

describe('owner.image.confirm quota race', () => {
  it('parallel confirms never exceed IMAGE_MAX_PER_KOS', async () => {
    const owner = await findFirstOwnerWithKos()
    const firstKos = owner.kos[0]
    if (!firstKos) {
      throw new Error('Expected owner to have at least one kos')
    }
    const kosId = firstKos.id
    await prisma.kosImage.deleteMany({ where: { kosId } })
    const caller = callerFor(owner.userId)
    const bytes = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 5, 6, 7, 8,
    ])
    const total = IMAGE_MAX_PER_KOS + EXTRA_IMAGES_OVER_QUOTA
    const keys: string[] = []
    for (let i = 0; i < total; i++) {
      const presigned = await caller.owner.image.presign({
        kosId,
        contentType: 'image/webp',
        contentLength: bytes.byteLength,
        width: IMAGE_WIDTH,
      })
      storage.put(presigned.key, bytes, 'image/webp')
      keys.push(presigned.key)
    }

    const results = await Promise.allSettled(
      keys.map((key, order) =>
        caller.owner.image.confirm({
          kosId,
          key,
          order,
          width: IMAGE_WIDTH,
          height: IMAGE_HEIGHT,
        }),
      ),
    )

    expect(await prisma.kosImage.count({ where: { kosId } })).toBe(IMAGE_MAX_PER_KOS)
    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    expect(fulfilled).toHaveLength(IMAGE_MAX_PER_KOS)
  })

  it('reorder applies the whole order in one statement and ignores nothing', async () => {
    const owner = await findFirstOwnerWithKos()
    const firstKos = owner.kos[0]
    if (!firstKos) {
      throw new Error('Expected owner to have at least one kos')
    }
    const kosId = firstKos.id
    await prisma.kosImage.deleteMany({ where: { kosId } })
    const rows = await Promise.all(
      [0, 1, 2].map((order) =>
        prisma.kosImage.create({
          data: { kosId, url: `https://x.test/${order}.jpg`, order },
          select: { id: true },
        }),
      ),
    )
    const [firstRow, secondRow, thirdRow] = rows
    if (!firstRow || !secondRow || !thirdRow) {
      throw new Error('Expected three created kos images')
    }
    const wanted = [thirdRow.id, firstRow.id, secondRow.id]

    await callerFor(owner.userId).owner.image.reorder({ kosId, imageIds: wanted })

    const after = await prisma.kosImage.findMany({
      where: { kosId },
      orderBy: { order: 'asc' },
      select: { id: true },
    })
    expect(after.map((image) => image.id)).toEqual(wanted)
  })
})
