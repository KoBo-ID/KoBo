import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { OWNER_UNVERIFIED_MESSAGE } from '../../src/trpc/trpc.ts'
import { callerFor, prisma } from '../helpers.ts'
import { err, kosInput, newOwner } from './gap-helpers.ts'

beforeEach(() => resetDb(prisma))

const MESSAGE =
  'Akun pemilik belum terverifikasi. Unggah KTP dan dokumen tanah, lalu tunggu persetujuan tim KoBo sebelum mendaftarkan kos.'

const setVerificationStatus = (
  userId: string,
  verificationStatus: 'BELUM_KIRIM' | 'MENUNGGU' | 'DISETUJUI' | 'DITOLAK',
) =>
  prisma.ownerProfile.update({
    where: { userId },
    data: {
      verificationStatus,
      approvedAt: verificationStatus === 'DISETUJUI' ? new Date() : null,
    },
  })

describe('owner.kos.create is gated on verificationStatus', () => {
  it('exposes the exact message the UI detects', () => {
    expect(OWNER_UNVERIFIED_MESSAGE).toBe(MESSAGE)
  })

  for (const status of ['BELUM_KIRIM', 'MENUNGGU', 'DITOLAK'] as const) {
    it(`refuses ${status} with FORBIDDEN and the exact message, creating nothing`, async () => {
      const owner = await newOwner()
      await setVerificationStatus(owner.userId, status)

      const createError = await err(owner.c.owner.kos.create(kosInput() as never))

      expect([createError?.code, createError?.message]).toEqual(['FORBIDDEN', MESSAGE])
      expect(await prisma.kos.count({ where: { ownerId: owner.ownerId } })).toBe(0)
    })
  }

  it('lets a DISETUJUI owner create', async () => {
    const owner = await newOwner()

    const created = await owner.c.owner.kos.create(kosInput() as never)

    expect(await prisma.kos.count({ where: { id: created.id, ownerId: owner.ownerId } })).toBe(1)
  })

  it('still lets an owner whose approval was withdrawn edit an existing kos', async () => {
    const owner = await newOwner()
    const created = await owner.c.owner.kos.create(kosInput() as never)
    await setVerificationStatus(owner.userId, 'MENUNGGU')

    await owner.c.owner.kos.update({
      ...(kosInput({ name: 'Nama Baru Uji' }) as object),
      kosId: created.id,
    } as never)

    const updated = await prisma.kos.findUniqueOrThrow({ where: { id: created.id } })
    const ownedKos = await owner.c.owner.myKos()

    expect(updated.name).toBe('Nama Baru Uji')
    expect(ownedKos.map((property) => property.id)).toContain(created.id)
  })

  it('the demo owner (seeded DISETUJUI) passes the gate', async () => {
    const demo = await prisma.ownerProfile.findFirstOrThrow({ where: { user: { isDemo: true } } })

    const createError = await err(
      callerFor(demo.userId, { isDemo: true }).owner.kos.create(kosInput() as never),
    )

    expect(demo.verificationStatus).toBe('DISETUJUI')
    expect(createError).toBeNull()
  })
})

describe('seed owners and auth.me', () => {
  it('seeds every kos owner DISETUJUI plus one MENUNGGU and one DITOLAK owner with documents but no kos', async () => {
    expect(
      await prisma.ownerProfile.count({
        where: { kos: { some: {} }, verificationStatus: { not: 'DISETUJUI' } },
      }),
    ).toBe(0)

    for (const status of ['MENUNGGU', 'DITOLAK'] as const) {
      const profile = await prisma.ownerProfile.findFirstOrThrow({
        where: { verificationStatus: status },
        include: { _count: { select: { kos: true } } },
      })

      expect(profile._count.kos).toBe(0)
      expect(
        await prisma.ownerDocument.count({ where: { userId: profile.userId } }),
      ).toBeGreaterThan(0)
    }

    const rejected = await prisma.ownerProfile.findFirstOrThrow({
      where: { verificationStatus: 'DITOLAK' },
    })

    expect(rejected.verificationReason).toBeTruthy()
  })

  it('auth.me reports ownerStatus and keeps ownerApproved = (status === DISETUJUI)', async () => {
    const owner = await newOwner()

    expect(await owner.c.auth.me()).toMatchObject({
      ownerStatus: 'DISETUJUI',
      ownerApproved: true,
    })

    await setVerificationStatus(owner.userId, 'DITOLAK')
    expect(await owner.c.auth.me()).toMatchObject({
      ownerStatus: 'DITOLAK',
      ownerApproved: false,
    })

    const student = await prisma.user.create({
      data: {
        id: 'gate-student',
        name: 'Mhs',
        email: 'gate-student@kobo.test',
        emailVerified: true,
      },
    })

    expect(await callerFor(student.id).auth.me()).toMatchObject({
      ownerStatus: null,
      ownerApproved: null,
    })
  })

  it('hides a non-DISETUJUI owner profile from the public but not from themselves', async () => {
    const owner = await newOwner()
    await setVerificationStatus(owner.userId, 'MENUNGGU')
    const stranger = await prisma.user.create({
      data: {
        id: 'gate-stranger',
        name: 'Orang',
        email: 'gate-stranger@kobo.test',
        emailVerified: true,
      },
    })

    const strangerError = await err(
      callerFor(stranger.id).owner.publicProfile({ id: owner.ownerId }),
    )
    const ownProfile = await owner.c.owner.publicProfile({ id: owner.ownerId })

    expect(strangerError?.code).toBe('NOT_FOUND')
    expect(ownProfile.owner.verified).toBe(false)
  })
})
