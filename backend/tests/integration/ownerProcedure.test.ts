import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { resetDb } from '../../src/db/seed.ts'
import { NoGeocoder } from '../../src/geocode.ts'
import { createFakeStorage } from '../../src/storage.ts'
import {
  authedProcedure,
  createCallerFactory,
  ownerProcedure,
  publicProcedure,
  router,
} from '../../src/trpc/trpc.ts'
import { auth, caller, callerFor, paymentService, prisma } from '../helpers.ts'

beforeEach(() => resetDb(prisma))

const probeRouter = router({
  open: publicProcedure.query(() => 'ok'),
  mine: authedProcedure.query(({ ctx }) => ctx.user.id),
  renameKos: ownerProcedure
    .input(z.object({ kosId: z.string(), name: z.string() }))
    .mutation(({ ctx, input }) =>
      ctx.prisma.kos.update({
        where: { id: input.kosId },
        data: { name: input.name },
      }),
    ),
})

const createProbeCaller = (userId: string | null) =>
  createCallerFactory(probeRouter)({
    prisma,
    auth,
    storage: createFakeStorage(),
    paymentService,
    geocoder: new NoGeocoder(),
    headers: new Headers(),
    resHeaders: new Headers(),
    getSession: async () => (userId ? ({ user: { id: userId } } as never) : null),
  })

async function findTwoOwners() {
  const owners = await prisma.ownerProfile.findMany({
    include: { kos: { orderBy: { createdAt: 'asc' } } },
    orderBy: { id: 'asc' },
  })
  const [firstOwner, secondOwner] = owners.filter((owner) => owner.kos.length > 0)

  return { firstOwner, secondOwner }
}

async function errorCode(promise: Promise<unknown>) {
  try {
    await promise

    return undefined
  } catch (error: unknown) {
    return (error as TRPCError).code
  }
}

describe('procedure guards', () => {
  it('publicProcedure needs no session', async () => {
    expect(await createProbeCaller(null).open()).toBe('ok')
  })

  it('authedProcedure rejects anonymous callers and exposes the user', async () => {
    expect(await errorCode(createProbeCaller(null).mine())).toBe('UNAUTHORIZED')
    expect(await createProbeCaller('user-x').mine()).toBe('user-x')
  })

  it('ownerProcedure lets an owner write to their own kos', async () => {
    const { firstOwner } = await findTwoOwners()

    const updated = await createProbeCaller(firstOwner.userId).renameKos({
      kosId: firstOwner.kos[0].id,
      name: 'Nama Baru',
    })

    expect(updated.name).toBe('Nama Baru')
  })

  it("rejects an owner writing to another owner's kos and leaves the row untouched", async () => {
    const { firstOwner, secondOwner } = await findTwoOwners()
    const before = await prisma.kos.findUniqueOrThrow({ where: { id: secondOwner.kos[0].id } })

    const renameCode = await errorCode(
      createProbeCaller(firstOwner.userId).renameKos({
        kosId: secondOwner.kos[0].id,
        name: 'Dibajak',
      }),
    )
    const after = await prisma.kos.findUniqueOrThrow({ where: { id: secondOwner.kos[0].id } })

    expect(renameCode).toBe('FORBIDDEN')
    expect(after.name).toBe(before.name)
  })

  it('rejects a user with no owner profile, anonymous callers and unknown kos ids', async () => {
    const { firstOwner } = await findTwoOwners()
    const student = await prisma.user.findUniqueOrThrow({
      where: { email: 'dimas.pratama@kobo.test' },
    })
    const kosId = firstOwner.kos[0].id

    expect(
      await errorCode(createProbeCaller(student.id).renameKos({ kosId, name: 'x' })),
    ).toBe('FORBIDDEN')
    expect(await errorCode(createProbeCaller(null).renameKos({ kosId, name: 'x' }))).toBe(
      'UNAUTHORIZED',
    )
    expect(
      await errorCode(
        createProbeCaller(firstOwner.userId).renameKos({ kosId: 'no-such-kos', name: 'x' }),
      ),
    ).toBe('FORBIDDEN')
  })
})

describe('auth.me over tRPC', () => {
  it('is null for the anonymous caller', async () => {
    expect(await caller.auth.me()).toBeNull()
  })

  it('describes an owner', async () => {
    const { firstOwner } = await findTwoOwners()

    const me = await callerFor(firstOwner.userId).auth.me()

    expect(me).toMatchObject({
      isOwner: true,
      ownerProfileId: firstOwner.id,
      campusVerified: false,
    })
    expect(me?.user.id).toBe(firstOwner.userId)
  })

  it('describes a campus-verified student', async () => {
    const student = await prisma.user.findUniqueOrThrow({
      where: { email: 'dimas.pratama@kobo.test' },
    })

    const me = await callerFor(student.id).auth.me()

    expect(me).toMatchObject({
      isOwner: false,
      ownerProfileId: null,
      campusVerified: true,
    })
  })
})
