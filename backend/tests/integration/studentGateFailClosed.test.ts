import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { resetDb } from '../../src/db/seed.ts'
import { NoGeocoder } from '../../src/geocode.ts'
import {
  STUDENT_KOS_KEYS,
  createCallerFactory,
  router,
  studentProcedure,
  type Context,
} from '../../src/trpc/trpc.ts'
import {
  auth,
  callerFor,
  createPendingMockPayment,
  newStudent,
  paymentService,
  prisma,
  storage,
} from '../helpers.ts'
import { err, makeKos, startIn } from './gap-helpers.ts'

beforeEach(() => resetDb(prisma))

const probeRouter = router(
  { ping: studentProcedure.input(z.record(z.string(), z.unknown())).query(() => 'ok') },
)

function createProbeCaller(userId: string) {
  const session = { user: { id: userId, isDemo: false }, session: { userId } } as never
  const ctx: Context = {
    prisma,
    auth,
    storage,
    paymentService,
    geocoder: new NoGeocoder(),
    headers: new Headers(),
    resHeaders: new Headers(),
    getSession: async () => session,
  }
  return createCallerFactory(probeRouter)(ctx)
}

async function createGateFixture() {
  const kosFixture = await makeKos([{ n: 'F1', type: 'Standar' }])
  const room = kosFixture.room('F1')
  const tenant = await newStudent()
  const tenancy = await prisma.tenancy.create(
    {
      data: {
        roomId: room.id,
        userId: tenant.id,
        status: 'ACTIVE',
        startDate: new Date(),
        durationMonths: 3,
      },
    },
  )
  const invoice = await prisma.invoice.create({
    data: {
      tenancyId: tenancy.id,
      periodStart: new Date(),
      dueDate: new Date(),
      amount: 1_000_000,
      rentAmount: 1_000_000,
      discountAmount: 0,
      applicationFeeAmount: 0,
      ownerReceivableAmount: 1_000_000,
      gatewayFeeBearer: 'PLATFORM',
    },
  })
  const payment = await createPendingMockPayment(invoice.id)
  const application = await prisma.rentalApplication.create(
    { data: { roomId: room.id, userId: tenant.id, startDate: new Date(), durationMonths: 3 } },
  )
  const visit = await prisma.visit.create(
    { data: { kosId: kosFixture.kos.id, userId: tenant.id, date: new Date(), timeSlot: 'PAGI' } },
  )
  const entry = await prisma.waitlistEntry.create(
    { data: { kosId: kosFixture.kos.id, userId: tenant.id } },
  )
  const ids: Record<(typeof STUDENT_KOS_KEYS)[number], string> = {
    kosId: kosFixture.kos.id,
    roomId: room.id,
    applicationId: application.id,
    visitId: visit.id,
    waitlistEntryId: entry.id,
    invoiceId: invoice.id,
    tenancyId: tenancy.id,
    paymentId: payment.id,
  }

  return { kosFixture, ids, ownerId: kosFixture.kos.ownerId }
}

describe('studentProcedure resolves the kos for every rental key', () => {
  it('knows exactly the documented keys', () => {
    expect([...STUDENT_KOS_KEYS]).toEqual(
      [
        'kosId',
        'roomId',
        'applicationId',
        'visitId',
        'waitlistEntryId',
        'invoiceId',
        'tenancyId',
        'paymentId',
      ],
    )
  })

  for (const key of STUDENT_KOS_KEYS) {
    it(`${key}: NOT_FOUND while the owner is MENUNGGU, DITOLAK or BELUM_KIRIM, allowed once DISETUJUI`, async () => {
      const { ids, ownerId } = await createGateFixture()
      const student = await newStudent()

      for (const status of ['MENUNGGU', 'DITOLAK', 'BELUM_KIRIM'] as const) {
        await prisma.ownerProfile.update(
          { where: { id: ownerId }, data: { verificationStatus: status } },
        )
        const error = await err(createProbeCaller(student.id).ping({ [key]: ids[key] }))
        expect(error?.code).toBe('NOT_FOUND')
      }

      await prisma.ownerProfile.update(
        { where: { id: ownerId }, data: { verificationStatus: 'DISETUJUI' } },
      )
      expect(await createProbeCaller(student.id).ping({ [key]: ids[key] })).toBe('ok')
    })
  }

  it('an unknown id falls through so the procedure keeps its own NOT_FOUND', async () => {
    const student = await newStudent()
    expect(await createProbeCaller(student.id).ping({ kosId: 'does-not-exist' })).toBe('ok')
  })

  it('an input with none of the known keys fails closed (FORBIDDEN)', async () => {
    const student = await newStudent()
    for (const input of [{}, { somethingElse: 'x' }, { kosId: '' }, { kosId: 42 }]) {
      expect((await err(createProbeCaller(student.id).ping(input)))?.code).toBe('FORBIDDEN')
    }
  })
})

describe('real studentProcedure routes refuse an unapproved owner', () => {
  it('application.create (roomId), visit.create (kosId), waitlist.join (kosId)', async () => {
    const { kosFixture, ownerId } = await createGateFixture()
    await prisma.ownerProfile.update(
      { where: { id: ownerId }, data: { verificationStatus: 'MENUNGGU' } },
    )
    const studentCaller = callerFor((await newStudent()).id)

    const results = [
      await err(
        studentCaller.application.create(
          { roomId: kosFixture.room('F1').id, startDate: startIn(3), durationMonths: 3 },
        ),
      ),
      await err(
        studentCaller.visit.create(
          { kosId: kosFixture.kos.id, date: startIn(3), timeSlot: 'PAGI' },
        ),
      ),
      await err(studentCaller.waitlist.join({ kosId: kosFixture.kos.id, roomType: null })),
    ]

    expect(results.map((error) => error?.code)).toEqual(['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND'])
  })
})
