import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { app, caller, callerFor, DEMO_STUDENT_ID, prisma, storage } from '../helpers.ts'

const SAMPLE_WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 5, 6, 7, 8,
])
const TWO_MEGABYTES = 2 * 1024 * 1024
const THREE_MEGABYTES = 3 * 1024 * 1024

beforeEach(() => resetDb(prisma))

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`)
  }

  return value
}

async function captureError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error) {
    return error as TRPCError
  }
}

async function errorCode(promise: Promise<unknown>) {
  const error = await captureError(promise)
  return error?.code
}

async function findOwnerAndKos() {
  const owner = await prisma.ownerProfile.findFirstOrThrow({
    where: { kos: { some: {} } },
    include: { kos: { orderBy: { createdAt: 'asc' } } },
    orderBy: { id: 'asc' },
  })
  return { userId: owner.userId, kosId: owner.kos[0].id }
}

async function findOtherOwner(excludedUserId: string) {
  return prisma.ownerProfile.findFirstOrThrow({
    where: { userId: { not: excludedUserId }, kos: { some: {} } },
    include: { kos: true },
  })
}

async function uploadImage(userId: string, kosId: string) {
  const presigned = await callerFor(userId).owner.image.presign({
    kosId,
    contentType: 'image/webp',
    contentLength: SAMPLE_WEBP_BYTES.byteLength,
    width: 800,
  })
  storage.put(presigned.key, SAMPLE_WEBP_BYTES, 'image/webp')
  return presigned
}

describe('owner.image.presign', () => {
  it(
    'issues a key under kos/<kosId>/ ending in -<width>.webp, with a short-lived URL and signed headers',
    async () => {
    const { userId, kosId } = await findOwnerAndKos()

    const presigned = await callerFor(userId).owner.image.presign({
      kosId,
      contentType: 'image/webp',
      contentLength: 1000,
      width: 1600,
    })

    expect(presigned.key).toMatch(new RegExp(`^kos/${kosId}/[0-9a-f-]+-1600\\.webp$`))
    expect(presigned.url).toContain(presigned.key)
    expect(presigned.headers['Content-Type']).toBe('image/webp')
    expect(presigned.expiresInSeconds).toBeLessThanOrEqual(300)
  })

  it('rejects oversize files, unsupported types and zero length', async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const ownerCaller = callerFor(userId)
    const baseInput = {
      kosId,
      contentType: 'image/webp' as const,
      contentLength: 1000,
      width: 800,
    }

    expect(
      await errorCode(
        ownerCaller.owner.image.presign({ ...baseInput, contentLength: TWO_MEGABYTES + 1 }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await errorCode(ownerCaller.owner.image.presign({ ...baseInput, contentLength: 0 })),
    ).toBe('BAD_REQUEST')
    expect(
      await errorCode(
        ownerCaller.owner.image.presign({ ...baseInput, contentType: 'image/gif' as never }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await errorCode(
        ownerCaller.owner.image.presign({ ...baseInput, contentType: 'application/pdf' as never }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      (await ownerCaller.owner.image.presign({ ...baseInput, contentType: 'image/jpeg' })).key,
    ).toBeTruthy()
  })

  it('rejects another owner and a student', async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const otherOwner = await findOtherOwner(userId)
    const input = {
      kosId,
      contentType: 'image/webp' as const,
      contentLength: 1000,
      width: 800,
    }

    expect(await errorCode(callerFor(otherOwner.userId).owner.image.presign(input))).toBe(
      'FORBIDDEN',
    )
    expect(await errorCode(callerFor(DEMO_STUDENT_ID).owner.image.presign(input))).toBe(
      'FORBIDDEN',
    )
  })
})

describe('owner.image.confirm', () => {
  it(
    'writes a KosImage after the HEAD check, and the photo shows up in kos.list as a public URL',
    async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const initialCount = await prisma.kosImage.count({ where: { kosId } })
    const presigned = await uploadImage(userId, kosId)

    const confirmed = await callerFor(userId).owner.image.confirm({
      kosId,
      key: presigned.key,
      width: 800,
      height: 600,
      order: initialCount,
    })

    const savedImage = await prisma.kosImage.findUniqueOrThrow({ where: { id: confirmed.id } })
    expect(savedImage).toMatchObject({
      kosId,
      key: presigned.key,
      url: null,
      width: 800,
      height: 600,
      order: initialCount,
    })
    const kosCards = await caller.kos.list({ limit: 200 })
    const matchingCard = requireValue(
      kosCards.find((kosCard) => kosCard.id === kosId),
      'matching kos card',
    )
    expect(matchingCard.images).toContain(storage.publicUrl(presigned.key))
  })

  it('rejects an object that was never uploaded, a size mismatch and a type mismatch', async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const ownerCaller = callerFor(userId)
    const initialCount = await prisma.kosImage.count({ where: { kosId } })

    const missing = await ownerCaller.owner.image.presign({
      kosId,
      contentType: 'image/webp',
      contentLength: 8,
      width: 800,
    })
    expect(
      await errorCode(
        ownerCaller.owner.image.confirm({
          kosId,
          key: missing.key,
          width: 800,
          height: 600,
          order: 0,
        }),
      ),
    ).toBe('BAD_REQUEST')

    const oversized = await ownerCaller.owner.image.presign({
      kosId,
      contentType: 'image/webp',
      contentLength: 8,
      width: 800,
    })
    storage.put(oversized.key, new Uint8Array(THREE_MEGABYTES), 'image/webp')
    expect(
      await errorCode(
        ownerCaller.owner.image.confirm({
          kosId,
          key: oversized.key,
          width: 800,
          height: 600,
          order: 0,
        }),
      ),
    ).toBe('BAD_REQUEST')

    const wrongType = await ownerCaller.owner.image.presign({
      kosId,
      contentType: 'image/webp',
      contentLength: 8,
      width: 800,
    })
    storage.put(wrongType.key, SAMPLE_WEBP_BYTES, 'application/pdf')
    expect(
      await errorCode(
        ownerCaller.owner.image.confirm({
          kosId,
          key: wrongType.key,
          width: 800,
          height: 600,
          order: 0,
        }),
      ),
    ).toBe('BAD_REQUEST')
    expect(await prisma.kosImage.count({ where: { kosId } })).toBe(initialCount)
  })

  it('rejects keys outside this kos prefix, and another owner confirming', async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const otherOwner = await findOtherOwner(userId)
    const foreignUpload = await uploadImage(otherOwner.userId, otherOwner.kos[0].id)

    expect(
      await errorCode(
        callerFor(userId).owner.image.confirm({
          kosId,
          key: foreignUpload.key,
          width: 800,
          height: 600,
          order: 0,
        }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await errorCode(
        callerFor(userId).owner.image.confirm({
          kosId,
          key: `kos/${kosId}/../x.webp`,
          width: 800,
          height: 600,
          order: 0,
        }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await errorCode(
        callerFor(otherOwner.userId).owner.image.confirm({
          kosId,
          key: foreignUpload.key,
          width: 800,
          height: 600,
          order: 0,
        }),
      ),
    ).toBe('FORBIDDEN')
  })

  it('is idempotent for the same key', async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const presigned = await uploadImage(userId, kosId)
    const ownerCaller = callerFor(userId)

    const firstConfirm = await ownerCaller.owner.image.confirm({
      kosId,
      key: presigned.key,
      width: 800,
      height: 600,
      order: 9,
    })
    const secondConfirm = await ownerCaller.owner.image.confirm({
      kosId,
      key: presigned.key,
      width: 800,
      height: 600,
      order: 9,
    })

    expect(secondConfirm.id).toBe(firstConfirm.id)
    expect(await prisma.kosImage.count({ where: { key: presigned.key } })).toBe(1)
  })
})

describe('owner.image.delete and reorder', () => {
  it(
    'deletes the row and the stored object; a cross-owner delete is rejected and changes nothing',
    async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const presigned = await uploadImage(userId, kosId)
    const { id } = await callerFor(userId).owner.image.confirm({
      kosId,
      key: presigned.key,
      width: 800,
      height: 600,
      order: 5,
    })
    const otherOwner = await findOtherOwner(userId)

    expect(
      await errorCode(
        callerFor(otherOwner.userId).owner.image.delete({
          kosId: otherOwner.kos[0].id,
          imageId: id,
        }),
      ),
    ).toBe('NOT_FOUND')
    expect(
      await errorCode(callerFor(otherOwner.userId).owner.image.delete({ kosId, imageId: id })),
    ).toBe('FORBIDDEN')
    expect(storage.has(presigned.key)).toBe(true)

    await callerFor(userId).owner.image.delete({ kosId, imageId: id })

    expect(await prisma.kosImage.findUnique({ where: { id } })).toBeNull()
    expect(storage.has(presigned.key)).toBe(false)
  })

  it('removes the sibling 800 px variant that shares the photo uuid', async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const ownerCaller = callerFor(userId)
    const baseId = '3f2b8c1e-5d4a-4b7e-9a10-0123456789ab'
    const smallVariant = await ownerCaller.owner.image.presign({
      kosId,
      contentType: 'image/webp',
      contentLength: 8,
      width: 800,
      baseId,
    })
    const largeVariant = await ownerCaller.owner.image.presign({
      kosId,
      contentType: 'image/webp',
      contentLength: 8,
      width: 1600,
      baseId,
    })
    expect(smallVariant.key).toBe(`kos/${kosId}/${baseId}-800.webp`)
    storage.put(smallVariant.key, SAMPLE_WEBP_BYTES, 'image/webp')
    storage.put(largeVariant.key, SAMPLE_WEBP_BYTES, 'image/webp')
    const { id } = await ownerCaller.owner.image.confirm({
      kosId,
      key: largeVariant.key,
      width: 1600,
      height: 900,
      order: 7,
    })

    await ownerCaller.owner.image.delete({ kosId, imageId: id })

    expect(storage.has(largeVariant.key)).toBe(false)
    expect(storage.has(smallVariant.key)).toBe(false)
  })

  it('deletes a seeded external-URL photo without touching storage', async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const seededImage = await prisma.kosImage.findFirstOrThrow({
      where: { kosId, url: { not: null } },
    })

    await callerFor(userId).owner.image.delete({ kosId, imageId: seededImage.id })

    expect(await prisma.kosImage.findUnique({ where: { id: seededImage.id } })).toBeNull()
  })

  it('reorders by the given id list and rejects ids of another kos', async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const ownerCaller = callerFor(userId)
    const rows = await prisma.kosImage.findMany({ where: { kosId }, orderBy: { order: 'asc' } })
    expect(rows.length).toBeGreaterThan(1)
    const imageIds = rows.map((row) => row.id)
    const reversedIds = [...imageIds].reverse()

    await ownerCaller.owner.image.reorder({ kosId, imageIds: reversedIds })

    const reorderedRows = await prisma.kosImage.findMany({
      where: { kosId },
      orderBy: { order: 'asc' },
    })
    expect(reorderedRows.map((row) => row.id)).toEqual(reversedIds)

    const otherOwner = await findOtherOwner(userId)
    const foreignImage = await prisma.kosImage.findFirstOrThrow({
      where: { kosId: otherOwner.kos[0].id },
    })
    expect(
      await errorCode(
        ownerCaller.owner.image.reorder({ kosId, imageIds: [...reversedIds, foreignImage.id] }),
      ),
    ).toBe('BAD_REQUEST')
  })
})

describe('dev upload route (fake storage)', () => {
  it(
    'accepts a PUT matching the presigned type and length, serves it back, rejects mismatches',
    async () => {
    const { userId, kosId } = await findOwnerAndKos()
    const presigned = await callerFor(userId).owner.image.presign({
      kosId,
      contentType: 'image/webp',
      contentLength: SAMPLE_WEBP_BYTES.byteLength,
      width: 800,
    })
    const uploadViaPut = (body: Uint8Array, contentType: string) =>
      Promise.resolve(
        app.request(presigned.url, {
          method: 'PUT',
          headers: { 'content-type': contentType },
          body: body as never,
        }),
      )

    expect((await uploadViaPut(SAMPLE_WEBP_BYTES, 'image/jpeg')).status).toBe(403)
    expect((await uploadViaPut(new Uint8Array(3), 'image/webp')).status).toBe(403)
    expect((await uploadViaPut(SAMPLE_WEBP_BYTES, 'image/webp')).status).toBe(200)

    const fetched = await app.request(storage.publicUrl(presigned.key))

    expect(fetched.status).toBe(200)
    expect(fetched.headers.get('content-type')).toBe('image/webp')
    expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(SAMPLE_WEBP_BYTES)
  })
})
