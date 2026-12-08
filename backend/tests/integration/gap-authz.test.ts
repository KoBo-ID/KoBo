import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import {
  approveApplication,
  caller,
  callerFor,
  DEMO_STUDENT_ID,
  newStudent,
  prisma,
  vacantRoom,
} from '../helpers.ts'
import { call, code, err, pendingApplication, snapshot, twoOwners } from './gap-helpers.ts'

beforeEach(() => resetDb(prisma))

const OWNER_KOS_PROCEDURES = [
  'owner.board',
  'owner.reviews',
  'owner.images',
  'owner.image.presign',
  'owner.image.confirm',
  'owner.image.delete',
  'owner.image.reorder',
  'owner.visits',
  'owner.visit.complete',
  'owner.waitlistEntries',
  'owner.waitlist.remove',
  'owner.places.list',
  'owner.places.hide',
  'owner.places.unhide',
  'owner.places.add',
  'owner.places.remove',
  'owner.places.refresh',
  'owner.places.preview',
  'owner.tenant.notifications',
  'owner.tenant.tenantProfile',
  'owner.kos.update',
  'owner.kos.delete',
  'owner.room.create',
  'owner.room.update',
  'owner.room.delete',
  'owner.rules.set',
  'owner.tenancy.endPreview',
  'owner.tenancy.end',
  'application.ownerList',
  'application.decide',
  'payment.recordManual',
  'review.reply',
]

const SIGNED_IN_ONLY = [
  'auth.updateProfile',
  'auth.updateEmergencyContact',
  'auth.clearEmergencyContact',
  'auth.acceptTerms',
  'auth.setNotifyOptOut',
  'owner.becomeOwner',
  'application.create',
  'application.mine',
  'booking.mine',
  'payment.start',
  'payment.status',
  'payment.reconcile',
  'payment.simulate',
  'place.resolveAddress',
  'place.reverse',
  'kuitansi.get',
  'review.create',
  'review.update',
  'visit.create',
  'visit.mine',
  'visit.cancel',
  'waitlist.join',
  'waitlist.leave',
  'waitlist.decline',
  'waitlist.mine',
  'demo.reset',
  'catalog.status',
  'campus.myDiscountStatus',
  'studentVerification.status',
  'studentVerification.ktmPresign',
  'studentVerification.ktmConfirm',
  'studentVerification.ktmWithdraw',
  'studentVerification.sheeridStart',
  'studentVerification.sheeridRefresh',
  'ownerVerification.status',
  'ownerVerification.presign',
  'ownerVerification.submit',
  'matching.profile.get',
  'matching.profile.upsert',
  'matching.profile.setActive',
  'matching.profile.setEmailOptOut',
  'matching.profile.delete',
  'matching.profile.markFound',
  'matching.discover',
  'matching.detail',
  'matching.request.send',
  'matching.request.cancel',
  'matching.request.accept',
  'matching.request.decline',
  'matching.request.list',
  'matching.connection.list',
  'matching.connection.end',
  'matching.message.list',
  'matching.message.send',
  'matching.message.markRead',
  'matching.message.unreadCount',
  'matching.shortlist.list',
  'matching.shortlist.add',
  'matching.shortlist.remove',
  'matching.shortlist.kosCandidates',
  'matching.shortlist.applicationNoteFor',
  'matching.safety.block',
  'matching.safety.unblock',
  'matching.safety.blocks',
  'matching.safety.report',
]

const PUBLIC = [
  'auth.providers',
  'auth.me',
  'kos.list',
  'kos.search',
  'kos.detail',
  'owner.publicProfile',
  'place.search',
  'waitlist.status',
  'region.children',
  'region.get',
  'region.outline',
  'region.search',
  'campus.search',
  'campus.inBox',
  'campus.affiliations',
  'catalog.licenses',
]

describe('application.decide across owners', () => {
  it('refuses another owner and leaves the application PENDING, with no tenancy or invoice', async () => {
    const { a: firstOwner, b: secondOwner } = await twoOwners()
    const firstKos = firstOwner.kos[0]
    if (!firstKos) {
      throw new Error('Expected first owner to have a kos')
    }
    const room = await prisma.room.findFirstOrThrow({
      where: {
        kosId: firstKos.id,
        tenancies: { none: { status: { in: ['ACTIVE', 'PENDING'] } } },
      },
    })
    const { applicationId } = await pendingApplication(room.id)
    const before = await snapshot()

    const error = await err(
      callerFor(secondOwner.userId).application.decide({
        kosId: firstKos.id,
        applicationId,
        decision: 'APPROVE',
      }),
    )

    expect(error?.code).toBe('FORBIDDEN')
    expect(error?.message).toBe('Anda tidak memiliki akses ke kos ini.')
    expect(
      await prisma.rentalApplication.findUniqueOrThrow({ where: { id: applicationId } }),
    ).toMatchObject({ status: 'PENDING' })
    expect(await snapshot()).toEqual(before)
  })

  it('also refuses a student and a signed-out caller, and rejects an invalid decision', async () => {
    const { a: firstOwner } = await twoOwners()
    const firstKos = firstOwner.kos[0]
    if (!firstKos) {
      throw new Error('Expected first owner to have a kos')
    }
    const room = await prisma.room.findFirstOrThrow({
      where: {
        kosId: firstKos.id,
        tenancies: { none: { status: { in: ['ACTIVE', 'PENDING'] } } },
      },
    })
    const { applicationId, renter } = await pendingApplication(room.id)

    expect(
      await code(
        callerFor(renter.id).application.decide({
          kosId: firstKos.id,
          applicationId,
          decision: 'APPROVE',
        }),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await code(
        caller.application.decide({ kosId: firstKos.id, applicationId, decision: 'APPROVE' }),
      ),
    ).toBe('UNAUTHORIZED')

    const invalidError = await err(
      callerFor(firstOwner.userId).application.decide({
        kosId: firstKos.id,
        applicationId,
        decision: 'MAYBE',
      } as never),
    )
    expect(invalidError?.code).toBe('BAD_REQUEST')
    expect(
      await prisma.rentalApplication.findUniqueOrThrow({ where: { id: applicationId } }),
    ).toMatchObject({ status: 'PENDING' })
  })
})

describe("application.decide with another kos's application id", () => {
  it("answers NOT_FOUND \"Pengajuan tidak ditemukan.\" and leaves the other owner's application alone", async () => {
    const { a: firstOwner, b: secondOwner } = await twoOwners()
    const firstKos = firstOwner.kos[0]
    const secondKos = secondOwner.kos[0]
    if (!firstKos || !secondKos) {
      throw new Error('Expected both owners to have a kos')
    }
    const firstRoom = await prisma.room.findFirstOrThrow({
      where: {
        kosId: firstKos.id,
        tenancies: { none: { status: { in: ['ACTIVE', 'PENDING'] } } },
      },
    })
    const { applicationId } = await pendingApplication(firstRoom.id)

    const error = await err(
      callerFor(secondOwner.userId).application.decide({
        kosId: secondKos.id,
        applicationId,
        decision: 'APPROVE',
      }),
    )

    expect(error?.code).toBe('NOT_FOUND')
    expect(error?.message).toBe('Pengajuan tidak ditemukan.')
    expect(
      await prisma.rentalApplication.findUniqueOrThrow({ where: { id: applicationId } }),
    ).toMatchObject({ status: 'PENDING' })
    expect(
      await prisma.tenancy.count({
        where: { roomId: firstRoom.id, status: { in: ['PENDING', 'ACTIVE'] } },
      }),
    ).toBe(0)
  })
})

describe('authorization matrix for every owner(kosId) procedure', () => {
  it('denies a foreign owner, a student and a signed-out caller, and changes no row', async () => {
    const { a: firstOwner, b: secondOwner } = await twoOwners()
    const firstKos = firstOwner.kos[0]
    if (!firstKos) {
      throw new Error('Expected first owner to have a kos')
    }
    const kosId = firstKos.id
    const student = await newStudent()
    const before = await snapshot()
    const failures: string[] = []

    for (const procedure of OWNER_KOS_PROCEDURES) {
      const input = { kosId }
      const foreignError = await err(call(callerFor(secondOwner.userId), procedure, input))
      const studentError = await err(call(callerFor(student.id), procedure, input))
      const anonymousError = await err(call(caller, procedure, input))

      if (
        foreignError?.code !== 'FORBIDDEN' ||
        foreignError.message !== 'Anda tidak memiliki akses ke kos ini.'
      ) {
        failures.push(
          `${procedure}/foreign owner -> ${foreignError?.code}: ${foreignError?.message}`,
        )
      }
      if (
        studentError?.code !== 'FORBIDDEN' ||
        studentError.message !== 'Anda tidak memiliki akses ke kos ini.'
      ) {
        failures.push(`${procedure}/student -> ${studentError?.code}: ${studentError?.message}`)
      }
      if (anonymousError?.code !== 'UNAUTHORIZED') {
        failures.push(`${procedure}/anonymous -> ${anonymousError?.code}`)
      }
    }

    expect(failures).toEqual([])
    expect(await snapshot()).toEqual(before)
  })

  it('lists exactly the 31 owner procedures (a new one without a cell is a failing test)', async () => {
    const { appRouter } = await import('../../src/trpc/router.ts')
    const routerDef = appRouter as unknown as { _def: { procedures: Record<string, unknown> } }
    const allProcedures = Object.keys(routerDef._def.procedures)

    expect(allProcedures).toHaveLength(
      OWNER_KOS_PROCEDURES.length + SIGNED_IN_ONLY.length + PUBLIC.length + 2,
    )
    expect(
      new Set([
        ...OWNER_KOS_PROCEDURES,
        ...SIGNED_IN_ONLY,
        ...PUBLIC,
        'owner.myKos',
        'owner.kos.create',
      ]),
    ).toEqual(new Set(allProcedures))
  })
})

describe('owner-only procedures without a kosId', () => {
  it('refuses a student ("Fitur ini khusus pemilik kos.") and a signed-out caller, and creates no kos', async () => {
    const student = await newStudent()
    const before = await snapshot()
    const createPayload = {
      name: 'X',
      gender: 'CAMPUR',
      address: 'Jl. A',
      district: 'D',
      city: 'C',
      lat: -6.2,
      lng: 106.8,
      electricityType: 'TOKEN',
      studentDiscountAmount: 0,
    }

    for (const studentCaller of [callerFor(student.id), callerFor(DEMO_STUDENT_ID)]) {
      const mineError = await err(studentCaller.owner.myKos())
      const createError = await err(studentCaller.owner.kos.create(createPayload as never))
      expect([mineError?.code, mineError?.message]).toEqual([
        'FORBIDDEN',
        'Fitur ini khusus pemilik kos.',
      ])
      expect([createError?.code, createError?.message]).toEqual([
        'FORBIDDEN',
        'Fitur ini khusus pemilik kos.',
      ])
    }

    expect(await code(caller.owner.myKos())).toBe('UNAUTHORIZED')
    expect(await code(caller.owner.kos.create(createPayload as never))).toBe('UNAUTHORIZED')
    expect(await snapshot()).toEqual(before)
  })
})

describe('signed-in-only versus public procedures', () => {
  it('answers UNAUTHORIZED "Silakan masuk terlebih dahulu." to a signed-out caller on every signed-in-only procedure', async () => {
    const before = await snapshot()
    const failures: string[] = []

    for (const procedure of SIGNED_IN_ONLY) {
      const error = await err(
        call(caller, procedure, {
          kosId: 'x',
          invoiceId: 'x',
          paymentId: 'x',
          entryId: 'x',
          visitId: 'x',
        }),
      )
      if (error?.code !== 'UNAUTHORIZED' || error.message !== 'Silakan masuk terlebih dahulu.') {
        failures.push(`${procedure} -> ${error?.code}: ${error?.message}`)
      }
    }

    expect(failures).toEqual([])
    expect(await snapshot()).toEqual(before)
  })

  it('never answers UNAUTHORIZED on the 15 public procedures', async () => {
    const failures: string[] = []

    for (const procedure of PUBLIC) {
      const error = await err(
        call(caller, procedure, {
          id: 'does-not-exist',
          kosId: 'x',
          code: '99',
          q: 'ab',
          parentCode: undefined,
          lat: -6.2,
          lng: 106.8,
        }),
      )
      if (error?.code === 'UNAUTHORIZED') {
        failures.push(procedure)
      }
    }

    expect(failures).toEqual([])
  })
})

describe("another user's payment", () => {
  it('payment.reconcile and payment.simulate deny a stranger and a signed-out caller and leave the attempt unchanged', async () => {
    const room = await vacantRoom()
    const student = await newStudent()
    const stranger = await newStudent()
    const booking = await approveApplication(student.id, room.id)
    const started = await callerFor(student.id, { isDemo: true }).payment.start({
      invoiceId: booking.invoiceId,
    })
    const paymentId = started.paymentId
    const before = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })

    for (const procedure of ['payment.reconcile', 'payment.simulate'] as const) {
      const error = await err(call(callerFor(stranger.id), procedure, { paymentId }))
      expect(['NOT_FOUND', 'FORBIDDEN']).toContain(error?.code)
      expect(await code(call(caller, procedure, { paymentId }))).toBe('UNAUTHORIZED')
    }

    const after = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })
    expect(after.status).toBe(before.status)
    expect(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: booking.invoiceId } })).status,
    ).toBe('UNPAID')
  })
})

describe('auth.setNotifyOptOut', () => {
  it('persists the flag both ways, rejects a non-boolean and a signed-out caller', async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    await studentCaller.auth.setNotifyOptOut({ optOut: true })
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: student.id } })).notifyOptOut,
    ).toBe(true)

    await studentCaller.auth.setNotifyOptOut({ optOut: false })
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: student.id } })).notifyOptOut,
    ).toBe(false)

    const invalidError = await err(studentCaller.auth.setNotifyOptOut({ optOut: 'yes' } as never))
    expect(invalidError?.code).toBe('BAD_REQUEST')
    expect(await code(caller.auth.setNotifyOptOut({ optOut: true }))).toBe('UNAUTHORIZED')
  })
})

describe('profile procedures without a session or with bad input', () => {
  it('denies a signed-out caller and stores nothing', async () => {
    const before = await snapshot()

    expect(await code(caller.auth.clearEmergencyContact())).toBe('UNAUTHORIZED')
    expect(await code(caller.auth.acceptTerms({ version: 'x' }))).toBe('UNAUTHORIZED')
    expect(
      await code(
        caller.auth.updateEmergencyContact({
          name: 'Bu Sari',
          relation: 'Ibu',
          phone: '081200000009',
          consent: true,
        }),
      ),
    ).toBe('UNAUTHORIZED')
    expect(await snapshot()).toEqual(before)
  })

  it('rejects acceptTerms with an empty or 41-character version', async () => {
    const student = await newStudent()

    for (const version of ['', 'v'.repeat(41)]) {
      const error = await err(callerFor(student.id).auth.acceptTerms({ version }))
      expect(error?.code).toBe('BAD_REQUEST')
    }
  })
})
