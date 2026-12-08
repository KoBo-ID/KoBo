import { addDays, todayWIB } from '@kobo/shared/domain'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import type { NormalizedPaymentEvent } from '../../src/payment/provider.ts'
import { applyPaymentEventTx } from '../../src/payment/settlement.ts'
import { advanceAllWaitlists, lockKos } from '../../src/waitlist.ts'
import { approveApplication, callerFor, newStudent, prisma, vacantRoom } from '../helpers.ts'

const START_DATE_OFFSET_DAYS = 3
const LOCK_HOLD_DELAY_MS = 600
const LOCK_TRANSACTION_TIMEOUT_MS = 15_000
const OFFER_TTL_MS = 3600_000
const PAYMENT_TTL_MS = 20 * 60_000
const EXPIRED_HOLD_OFFSET_MS = 1000
const RACE_ROUNDS = 4
const ROOM_PRICE = 1_500_000

beforeEach(() => resetDb(prisma))

const startDate = () => addDays(todayWIB(new Date()), START_DATE_OFFSET_DAYS)
const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

type Table = 'Invoice' | 'Tenancy' | 'WaitlistEntry'

type LockedMeanwhileOptions = {
  kosId: string
  operation: () => Promise<unknown>
  probes: { table: Table; id: string }[]
  during?: () => Promise<void>
}

async function lockedMeanwhile(options: LockedMeanwhileOptions): Promise<Table[]> {
  const { kosId, operation, probes, during } = options
  let running: Promise<unknown> | undefined
  const held: Table[] = []
  await prisma.$transaction(
    async (tx) => {
      await lockKos(tx, kosId)
      running = operation()
      running.catch(() => undefined)
      await sleep(LOCK_HOLD_DELAY_MS)
      await during?.()
      for (const probe of probes) {
        const rows = await tx.$queryRawUnsafe<{ id: string }[]>(
          `SELECT id FROM "${probe.table}" WHERE id = $1 FOR UPDATE SKIP LOCKED`,
          probe.id,
        )
        if (rows.length === 0) {
          held.push(probe.table)
        }
      }
    },
    { timeout: LOCK_TRANSACTION_TIMEOUT_MS },
  )
  await running
  return held
}

async function offeredFixture() {
  const owner = await prisma.ownerProfile.findFirstOrThrow({
    where: { user: { isDemo: false } },
    orderBy: { id: 'asc' },
  })
  const kos = await prisma.kos.create({
    data: {
      slug: 'lock-order',
      name: 'Kos Lock Order',
      gender: 'CAMPUR',
      address: 'Jl. Lock',
      district: 'Kebayoran',
      city: 'Jakarta',
      lat: -6.2,
      lng: 106.8,
      electricityType: 'INCLUDED',
      ownerId: owner.id,
      rooms: {
        create: [
          {
            roomNumber: 'L1',
            floor: 1,
            type: 'Standar',
            size: '3 x 3 m',
            bedType: 'Single Bed',
            priceMonthly: ROOM_PRICE,
          },
        ],
      },
    },
    include: { rooms: true },
  })
  const room = kos.rooms[0]
  const tenant = await newStudent()
  const tenancy = await prisma.tenancy.create({
    data: {
      roomId: room.id,
      userId: tenant.id,
      status: 'ACTIVE',
      startDate: new Date(),
      durationMonths: 6,
    },
  })
  const waiter = await newStudent()
  const entry = await prisma.waitlistEntry.create({ data: { kosId: kos.id, userId: waiter.id } })
  return { kos, room, tenancy, waiter, entry, ownerUserId: owner.userId }
}

const EXPECTED_STATUS_BY_ACTION = {
  leave: 'LEFT',
  decline: 'DECLINED',
  remove: 'REMOVED',
} as const

describe('lock order: Kos first', () => {
  it('waitlist.leave / decline / owner.waitlist.remove do not touch the entry before the kos lock', async () => {
    for (const action of ['leave', 'decline', 'remove'] as const) {
      await resetDb(prisma)
      const fixture = await offeredFixture()
      await prisma.waitlistEntry.update({
        where: { id: fixture.entry.id },
        data: {
          status: 'OFFERED',
          offeredRoomId: fixture.room.id,
          offerExpiresAt: new Date(Date.now() + OFFER_TTL_MS),
        },
      })
      const waiterCaller = callerFor(fixture.waiter.id)
      const operations = {
        leave: () => waiterCaller.waitlist.leave({ entryId: fixture.entry.id }),
        decline: () => waiterCaller.waitlist.decline({ entryId: fixture.entry.id }),
        remove: () =>
          callerFor(fixture.ownerUserId).owner.waitlist.remove({
            kosId: fixture.kos.id,
            entryId: fixture.entry.id,
          }),
      }

      const held = await lockedMeanwhile({
        kosId: fixture.kos.id,
        operation: operations[action],
        probes: [{ table: 'WaitlistEntry', id: fixture.entry.id }],
      })

      expect(held, action).toEqual([])
      const entry = await prisma.waitlistEntry.findUniqueOrThrow({
        where: { id: fixture.entry.id },
      })
      expect(entry.status).toBe(EXPECTED_STATUS_BY_ACTION[action])
    }
  })

  it('owner.tenancy.end takes the kos lock before the invoice and tenancy rows', async () => {
    const fixture = await offeredFixture()
    const invoice = await prisma.invoice.create({
      data: {
        tenancyId: fixture.tenancy.id,
        periodStart: new Date(),
        dueDate: new Date(),
        amount: 100,
        rentAmount: 100,
        discountAmount: 0,
        applicationFeeAmount: 0,
        ownerReceivableAmount: 100,
        gatewayFeeBearer: 'PLATFORM',
        status: 'UNPAID',
      },
    })
    const operation = () =>
      callerFor(fixture.ownerUserId).owner.tenancy.end({
        kosId: fixture.kos.id,
        tenancyId: fixture.tenancy.id,
        arrears: 'KEEP',
      })

    const held = await lockedMeanwhile({
      kosId: fixture.kos.id,
      operation,
      probes: [
        { table: 'Invoice', id: invoice.id },
        { table: 'Tenancy', id: fixture.tenancy.id },
      ],
    })

    expect(held).toEqual([])
    const tenancy = await prisma.tenancy.findUniqueOrThrow({ where: { id: fixture.tenancy.id } })
    expect(tenancy.status).toBe('ENDED')
  })

  it('settlement takes the kos lock before the invoice row', async () => {
    const student = await newStudent()
    const room = await vacantRoom()
    const approved = await approveApplication(student.id, room.id, {
      startDate: startDate(),
      durationMonths: 3,
    })
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: approved.invoiceId } })
    const payment = await prisma.payment.create({
      data: {
        invoiceId: invoice.id,
        provider: 'XENDIT',
        status: 'PENDING',
        amount: invoice.amount,
        providerSessionId: 'ps_lock',
        providerBusinessId: 'biz_lock',
        expiresAt: new Date(Date.now() + PAYMENT_TTL_MS),
      },
    })
    const event: NormalizedPaymentEvent = {
      kind: 'SESSION_COMPLETED',
      referenceId: payment.id,
      providerBusinessId: 'biz_lock',
      amount: payment.amount,
      currency: 'IDR',
      occurredAt: new Date(),
      providerSessionId: 'ps_lock',
      providerPaymentRequestId: 'pr_lock',
      providerPaymentId: 'pay_lock',
    }
    const operation = () =>
      applyPaymentEventTx(prisma, { provider: 'XENDIT', expectedBusinessId: 'biz_lock' }, event)
    const expectInvoiceStillUnpaid = async () => {
      const current = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })
      expect(current.status).toBe('UNPAID')
    }

    const held = await lockedMeanwhile({
      kosId: room.kosId,
      operation,
      probes: [{ table: 'Invoice', id: invoice.id }],
      during: expectInvoiceStillUnpaid,
    })

    expect(held).toEqual([])
    const settled = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })
    expect(settled.status).toBe('PAID')
  })

  it('settlement racing a waitlist tick on a lapsed hold never deadlocks and never double-claims the room', async () => {
    for (let round = 0; round < RACE_ROUNDS; round++) {
      await resetDb(prisma)
      const student = await newStudent()
      const room = await vacantRoom()
      const approved = await approveApplication(student.id, room.id, {
        startDate: startDate(),
        durationMonths: 3,
      })
      const invoice = await prisma.invoice.findUniqueOrThrow({
        where: { id: approved.invoiceId },
      })
      await prisma.tenancy.update({
        where: { id: approved.tenancyId },
        data: { expiresAt: new Date(Date.now() - EXPIRED_HOLD_OFFSET_MS) },
      })
      const waiter = await newStudent()
      await prisma.waitlistEntry.create({ data: { kosId: room.kosId, userId: waiter.id } })
      const payment = await prisma.payment.create({
        data: {
          invoiceId: invoice.id,
          provider: 'XENDIT',
          status: 'PENDING',
          amount: invoice.amount,
          providerSessionId: 'ps_r',
          providerBusinessId: 'biz_r',
          expiresAt: new Date(Date.now() + PAYMENT_TTL_MS),
        },
      })
      const event: NormalizedPaymentEvent = {
        kind: 'SESSION_COMPLETED',
        referenceId: payment.id,
        providerBusinessId: 'biz_r',
        amount: payment.amount,
        currency: 'IDR',
        occurredAt: new Date(Date.now() - 2000),
        providerSessionId: 'ps_r',
        providerPaymentRequestId: 'pr_r',
        providerPaymentId: 'pay_r',
      }
      const leaveAsWaiter = async () => {
        const waiterEntry = await prisma.waitlistEntry.findFirstOrThrow({
          where: { userId: waiter.id },
        })
        return callerFor(waiter.id).waitlist.leave({ entryId: waiterEntry.id })
      }

      const results = await Promise.allSettled([
        applyPaymentEventTx(prisma, { provider: 'XENDIT', expectedBusinessId: 'biz_r' }, event),
        advanceAllWaitlists(prisma),
        leaveAsWaiter(),
      ])

      const rejections = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      )
      const rejectionReasons = rejections.map((rejection) => String(rejection.reason))
      const deadlocks = rejectionReasons.filter((reason) => /deadlock|40P01/i.test(reason))
      expect(deadlocks).toEqual([])
      const live = await prisma.tenancy.count({ where: { roomId: room.id, status: 'ACTIVE' } })
      const offered = await prisma.waitlistEntry.count({
        where: { kosId: room.kosId, status: 'OFFERED', offeredRoomId: room.id },
      })
      expect(live + offered).toBeLessThanOrEqual(1)
    }
  })
})
