import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { DEMO_EMAILS } from '../../src/demo.ts'
import { assertDemoIsolation } from '../../src/demoIsolation.ts'
import { resetDemo } from '../../src/demoReset.ts'
import { drainOutbox, enqueueEmail, type EmailMessage } from '../../src/outbox.ts'
import {
  app,
  approveApplication,
  callerFor,
  DEMO_STUDENT_ID,
  newStudent,
  prisma,
  request,
  storage,
  vacantRoom,
} from '../helpers.ts'

beforeEach(() => resetDb(prisma))

async function catchTrpcError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

async function getErrorCode(promise: Promise<unknown>) {
  const error = await catchTrpcError(promise)
  return error?.code
}

const getStartDate = () => addDays(todayWIB(new Date()), 5)
const buildApplicationInput = (roomId: string) => ({
  roomId,
  startDate: getStartDate(),
  durationMonths: 3,
})

const buildKosInput = (overrides: Record<string, unknown> = {}) => ({
  name: 'Kost Regresi',
  gender: 'CAMPUR' as const,
  address: 'Jl. Uji No. 1',
  district: 'Kemanggisan',
  city: 'Jakarta Barat',
  lat: -6.2005,
  lng: 106.7855,
  electricityType: 'TOKEN' as const,
  privateAmenities: ['AC'],
  sharedAmenities: ['Wi-Fi'],
  studentDiscountAmount: 0,
  ...overrides,
})

async function getRealOwner() {
  const owners = await prisma.ownerProfile.findMany({
    where: { user: { isDemo: false }, kos: { some: {} } },
    orderBy: { id: 'asc' },
  })
  return { userId: owners[0].userId, profileId: owners[0].id }
}

async function getDemoOwnerUserId() {
  return (await prisma.user.findUniqueOrThrow({ where: { email: DEMO_EMAILS.owner } })).id
}

async function getOwnerOfRoom(roomId: string) {
  const room = await prisma.room.findUniqueOrThrow({
    where: { id: roomId },
    include: { kos: { include: { owner: true } } },
  })
  return { userId: room.kos.owner.userId, kosId: room.kosId }
}

describe('application.decide is a compare-and-set', () => {
  it('lets exactly one of two concurrent decisions win and leaves a consistent state', async () => {
    for (let i = 0; i < 3; i++) {
      const room = await vacantRoom(i)
      const renter = await newStudent()
      const created = await callerFor(renter.id).application.create(buildApplicationInput(room.id))
      const { userId, kosId } = await getOwnerOfRoom(room.id)
      const owner = callerFor(userId)

      const settled = await Promise.allSettled([
        owner.application.decide({ kosId, applicationId: created.id, decision: 'APPROVE' }),
        owner.application.decide({ kosId, applicationId: created.id, decision: 'REJECT' }),
      ])

      expect(settled.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
      const loser = settled.find(
        (outcome) => outcome.status === 'rejected',
      ) as PromiseRejectedResult
      expect((loser.reason as TRPCError).code).toBe('CONFLICT')
      const row = await prisma.rentalApplication.findUniqueOrThrow({ where: { id: created.id } })
      const tenancies = await prisma.tenancy.count({
        where: { roomId: room.id, userId: renter.id },
      })
      const isConsistent = row.status === 'APPROVED'
        ? tenancies === 1 && row.tenancyId !== null
        : tenancies === 0 && row.tenancyId === null
      expect(isConsistent).toBe(true)
    }
  })
})

describe('discount never exceeds the rent', () => {
  it('approves a student whose kos discount is larger than the room rent, discounting the rent only', async () => {
    const room = await vacantRoom()
    await prisma.kos.update({
      where: { id: room.kosId },
      data: { studentDiscountAmount: room.priceMonthly + 50_000 },
    })
    const renter = await newStudent()
    await prisma.user.update({
      where: { id: renter.id },
      data: {
        campusEmailVerifiedAt: new Date(),
        campusEmail: 'x@binus.ac.id',
        verifiedCampusId: 'binus-syahdan',
      },
    })

    const approved = await approveApplication(renter.id, room.id, { startDate: getStartDate() })

    expect(approved.invoice.discountAmount).toBe(room.priceMonthly)
    expect(approved.invoice.ownerReceivableAmount).toBe(0)
    expect(approved.invoice.amount).toBe(room.kos.applicationFee)
  })
})

describe('archive instead of delete', () => {
  it('archives a kos and a room with tenancy history, keeps every row, and hides them', async () => {
    const { userId } = await getRealOwner()
    const owner = callerFor(userId)
    const kos = await owner.owner.kos.create(
      buildKosInput({ initialRooms: { count: 2, priceMonthly: 1_000_000 } }),
    )
    const rooms = await prisma.room.findMany({
      where: { kosId: kos.id },
      orderBy: { roomNumber: 'asc' },
    })
    const approved = await approveApplication(DEMO_STUDENT_ID, rooms[0].id, {
      startDate: getStartDate(),
    })
    await prisma.tenancy.update({
      where: { id: approved.tenancyId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })

    expect(
      await owner.owner.room.delete({ kosId: kos.id, roomId: rooms[0].id }),
    ).toEqual({ id: rooms[0].id, archived: true })
    expect(
      await owner.owner.room.delete({ kosId: kos.id, roomId: rooms[1].id }),
    ).toEqual({ id: rooms[1].id, archived: false })
    expect(
      (await prisma.room.findUniqueOrThrow({ where: { id: rooms[0].id } })).archivedAt,
    ).not.toBeNull()
    expect(await prisma.room.count({ where: { id: rooms[1].id } })).toBe(0)

    expect(await owner.owner.kos.delete({ kosId: kos.id })).toEqual({ id: kos.id, archived: true })
    expect(await prisma.tenancy.count({ where: { id: approved.tenancyId } })).toBe(1)
    expect(await prisma.invoice.count({ where: { id: approved.invoiceId } })).toBe(1)
    const publicList = await callerFor(DEMO_STUDENT_ID).kos.list()
    expect(publicList.some((item) => item.id === kos.id)).toBe(false)
    expect(
      await getErrorCode(callerFor(DEMO_STUDENT_ID).kos.detail({ id: kos.id })),
    ).toBe('NOT_FOUND')
    const ownerList = await owner.owner.myKos()
    expect(ownerList.some((item) => item.id === kos.id)).toBe(false)
    expect(
      await getErrorCode(
        callerFor((await newStudent()).id).application.create(buildApplicationInput(rooms[0].id)),
      ),
    ).toBe('NOT_FOUND')
  })

  it('deletes a kos that never had a tenancy, and the database itself refuses to cascade over tenancy history', async () => {
    const { userId } = await getRealOwner()
    const owner = callerFor(userId)
    const empty = await owner.owner.kos.create(
      buildKosInput({ initialRooms: { count: 1, priceMonthly: 900_000 } }),
    )

    expect(
      await owner.owner.kos.delete({ kosId: empty.id }),
    ).toEqual({ id: empty.id, archived: false })
    expect(await prisma.kos.count({ where: { id: empty.id } })).toBe(0)

    const used = await owner.owner.kos.create(
      buildKosInput({ initialRooms: { count: 1, priceMonthly: 900_000 } }),
    )
    const room = await prisma.room.findFirstOrThrow({ where: { kosId: used.id } })
    await approveApplication(DEMO_STUDENT_ID, room.id, { startDate: getStartDate() })

    await expect(prisma.kos.delete({ where: { id: used.id } })).rejects.toThrow()
    await expect(prisma.room.delete({ where: { id: room.id } })).rejects.toThrow()
    expect(await prisma.tenancy.count({ where: { roomId: room.id } })).toBe(1)
  })
})

describe('demo reset spares kos that real users rented or applied to', () => {
  it('removes a demo-added kos nobody else used, keeps one a real student applied to', async () => {
    const demoOwner = callerFor(await getDemoOwnerUserId())
    const used = await demoOwner.owner.kos.create(
      buildKosInput({
        name: 'Kos demo dipakai',
        initialRooms: { count: 1, priceMonthly: 1_000_000 },
      }),
    )
    const unused = await demoOwner.owner.kos.create(
      buildKosInput({
        name: 'Kos demo kosong',
        initialRooms: { count: 1, priceMonthly: 1_000_000 },
      }),
    )
    const room = await prisma.room.findFirstOrThrow({ where: { kosId: used.id } })
    const real = await newStudent()
    const approved = await approveApplication(real.id, room.id, { startDate: getStartDate() })

    await resetDemo(prisma, new Date())

    expect(await prisma.kos.count({ where: { id: unused.id } })).toBe(0)
    expect(await prisma.kos.count({ where: { id: used.id } })).toBe(1)
    expect(await prisma.tenancy.count({ where: { id: approved.tenancyId } })).toBe(1)
    expect(await prisma.invoice.count({ where: { id: approved.invoiceId } })).toBe(1)
  })
})

describe('demo and real participation do not mix (DEMO_ISOLATION=1)', () => {
  const ISOLATION_ENABLED_ENV = { DEMO_ISOLATION: '1' } as NodeJS.ProcessEnv

  it('is off by default', async () => {
    const room = await vacantRoom()

    await expect(
      assertDemoIsolation(prisma, { isDemo: false }, room.kosId, {} as NodeJS.ProcessEnv),
    ).resolves.toBeUndefined()
  })

  it('keeps real accounts out of demo-owned kos and demo accounts out of real owners kos', async () => {
    const demoKos = await prisma.kos.findFirstOrThrow({
      where: { owner: { user: { isDemo: true } } },
    })

    expect(
      await getErrorCode(
        assertDemoIsolation(prisma, { isDemo: false }, demoKos.id, ISOLATION_ENABLED_ENV),
      ),
    ).toBe('FORBIDDEN')
    await expect(
      assertDemoIsolation(prisma, { isDemo: true }, demoKos.id, ISOLATION_ENABLED_ENV),
    ).resolves.toBeUndefined()

    const seeded = await prisma.kos.findFirstOrThrow({
      where: { owner: { user: { isDemo: false } } },
    })
    await expect(
      assertDemoIsolation(prisma, { isDemo: true }, seeded.id, ISOLATION_ENABLED_ENV),
    ).resolves.toBeUndefined()
    const ownerUser = await prisma.ownerProfile.findUniqueOrThrow({ where: { id: seeded.ownerId } })
    await prisma.account.create({
      data: { accountId: ownerUser.userId, providerId: 'credential', userId: ownerUser.userId },
    })

    expect(
      await getErrorCode(
        assertDemoIsolation(prisma, { isDemo: true }, seeded.id, ISOLATION_ENABLED_ENV),
      ),
    ).toBe('FORBIDDEN')
    await expect(
      assertDemoIsolation(prisma, { isDemo: false }, seeded.id, ISOLATION_ENABLED_ENV),
    ).resolves.toBeUndefined()
  })
})

describe('one verified campus mailbox per account', () => {
  it('the database refuses a second verified account on the same mailbox, in any letter case', async () => {
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    await prisma.user.update({
      where: { id: firstStudent.id },
      data: { campusEmail: 'mhs@binus.ac.id', campusEmailVerifiedAt: new Date() },
    })

    await expect(
      prisma.user.update({
        where: { id: secondStudent.id },
        data: { campusEmail: 'MHS@binus.ac.id', campusEmailVerifiedAt: new Date() },
      }),
    ).rejects.toThrow()

    await prisma.user.update({
      where: { id: secondStudent.id },
      data: { campusEmail: 'mhs@binus.ac.id', campusEmailVerifiedAt: null },
    })
  })
})

describe('response hardening', () => {
  it('sends security headers on API and health responses, and no-store on every RPC response', async () => {
    const health = await request('/api/health')
    const plainHealth = await request('/health')
    const rpc = await request('/api/trpc/kos.list')

    expect(await health.json()).toMatchObject({ ok: true })
    expect(plainHealth.status).toBe(200)
    expect(health.headers.get('x-frame-options')).toBe('DENY')
    expect(health.headers.get('x-content-type-options')).toBe('nosniff')
    expect(health.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    expect(health.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(rpc.headers.get('cache-control')).toBe('no-store')
  })

  it('refuses an oversized RPC body before parsing it', async () => {
    const response = await request('/api/trpc/payment.start', {
      body: { invoiceId: 'x'.repeat(300 * 1024) },
    })

    expect(response.status).toBe(413)
  })
})

describe('photo uploads', () => {
  async function getOwnerKos() {
    const ownerProfile = await prisma.ownerProfile.findFirstOrThrow({
      where: { kos: { some: {} } },
      include: { kos: true },
      orderBy: { id: 'asc' },
    })
    return { userId: ownerProfile.userId, kosId: ownerProfile.kos[0].id }
  }

  const putImage = (url: string, type: string, body: Uint8Array) =>
    Promise.resolve(
      app.request(url, { method: 'PUT', headers: { 'content-type': type }, body: body as never }),
    )

  it('the fake storage only accepts a PUT to a URL it signed', async () => {
    const { userId, kosId } = await getOwnerKos()
    const bytes = new Uint8Array(32).fill(7)
    const presigned = await callerFor(userId).owner.image.presign({
      kosId,
      contentType: 'image/webp',
      contentLength: bytes.byteLength,
      width: 800,
    })
    const unsigned = presigned.url.replace(/&?sig=[0-9a-f]+/, '')
    const tampered = presigned.url.replace(/\/kos\/[^/]+\//, '/kos/another-kos/')

    expect((await putImage(unsigned, 'image/webp', bytes)).status).toBe(403)
    expect((await putImage(tampered, 'image/webp', bytes)).status).toBe(403)
    expect(storage.has(presigned.key)).toBe(false)
    expect((await putImage(presigned.url, 'image/webp', bytes)).status).toBe(200)
  })

  it('confirm refuses a file whose bytes are not the declared image type, and removes it', async () => {
    const { userId, kosId } = await getOwnerKos()
    const ownerCaller = callerFor(userId)
    const html = new TextEncoder().encode(
      '<script>alert(1)</script><!-- padding to twelve bytes -->',
    )
    const invalidUpload = await ownerCaller.owner.image.presign({
      kosId,
      contentType: 'image/webp',
      contentLength: html.byteLength,
      width: 800,
    })
    storage.put(invalidUpload.key, html, 'image/webp')

    expect(
      await getErrorCode(
        ownerCaller.owner.image.confirm({
          kosId,
          key: invalidUpload.key,
          width: 800,
          height: 600,
          order: 0,
        }),
      ),
    ).toBe('BAD_REQUEST')
    expect(storage.has(invalidUpload.key)).toBe(false)

    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 9, 9, 9, 9, 0x57, 0x45, 0x42, 0x50, 1, 2, 3, 4,
    ])
    const validUpload = await ownerCaller.owner.image.presign({
      kosId,
      contentType: 'image/webp',
      contentLength: webp.byteLength,
      width: 800,
    })
    storage.put(validUpload.key, webp, 'image/webp')

    const confirmed = await ownerCaller.owner.image.confirm({
      kosId,
      key: validUpload.key,
      width: 800,
      height: 600,
      order: 0,
    })
    expect(confirmed.id).toBeTruthy()
  })
})

describe('mail sends carry a stable idempotency key', () => {
  it('passes the outbox row id as the idempotency key, so a duplicate send is dropped by the provider', async () => {
    const sent: EmailMessage[] = []
    await enqueueEmail(prisma, {
      to: 'a@example.com',
      template: 'verify-email',
      payload: { name: 'A', code: '123456' },
    })
    const row = await prisma.emailOutbox.findFirstOrThrow({ where: { to: 'a@example.com' } })

    await drainOutbox(prisma, {
      send: async (message) => {
        sent.push(message)
      },
    })

    expect(sent).toHaveLength(1)
    expect(sent[0].idempotencyKey).toBe(row.id)
    expect(
      (await prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).status,
    ).toBe('SENT')
  })
})
