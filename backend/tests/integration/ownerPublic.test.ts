import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { caller, prisma } from '../helpers.ts'

beforeEach(() => resetDb(prisma))

async function captureTrpcError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise

    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

describe('owner.publicProfile', () => {
  it('returns NOT_FOUND for an unknown owner', async () => {
    const caughtError = await captureTrpcError(caller.owner.publicProfile({ id: 'nope' }))

    expect(caughtError?.code).toBe('NOT_FOUND')
  })

  it('returns the owner and only their kos as cards', async () => {
    const owner = await prisma.ownerProfile.findFirstOrThrow({
      where: { kos: { some: {} } },
      include: { user: true, kos: { orderBy: { createdAt: 'asc' } } },
    })

    const profile = await caller.owner.publicProfile({ id: owner.id })
    const allListed = await caller.kos.list()
    const listed = allListed.find((property) => property.id === owner.kos[0].id)

    expect(profile.owner).toMatchObject({
      id: owner.id,
      name: owner.user.name,
      avatar: owner.user.image,
      phone: owner.user.phone,
      bio: owner.bio,
      responseRate: owner.responseRate,
      verified: owner.verified,
    })
    expect(profile.kos.map((property) => property.id)).toEqual(
      owner.kos.map((property) => property.id),
    )
    expect(profile.kos[0].images.length).toBeGreaterThan(0)
    expect(profile.owner.totalProperties).toBe(owner.kos.length)
    expect(profile.kos[0]).toEqual(listed)
  })

  it('works for an owner with no kos', async () => {
    const user = await prisma.user.findFirstOrThrow({ where: { ownerProfile: null } })
    const owner = await prisma.ownerProfile.create({
      data: { userId: user.id, approvedAt: new Date(), verificationStatus: 'DISETUJUI' },
    })

    const profile = await caller.owner.publicProfile({ id: owner.id })

    expect(profile.kos).toEqual([])
    expect(profile.owner.totalProperties).toBe(0)
  })
})
