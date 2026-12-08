import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import type { PaymentProvider } from '../../src/payment/provider.ts'
import { PaymentService } from '../../src/payment/service.ts'
import { approveApplication, callerFor, newStudent, prisma, vacantRoom } from '../helpers.ts'

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CLI_TIMEOUT_MS = 60_000
const SESSION_EXPIRY_MS = 25 * 60_000

beforeEach(() => resetDb(prisma))

async function captureError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error) {
    return error as TRPCError
  }
}

function runScript(script: string, args: string[]) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', `scripts/${script}`, ...args], {
    cwd: BACKEND_DIR,
    env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL },
    encoding: 'utf8',
    timeout: CLI_TIMEOUT_MS,
  })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

function createXenditService(createCheckout: PaymentProvider['createCheckout']) {
  const provider: PaymentProvider = {
    kind: 'XENDIT',
    createCheckout,
    getSession: vi.fn(),
    createRefund: vi.fn(),
  }
  return new PaymentService({ defaultProvider: provider })
}

function buildCheckoutSession(checkoutUrl: string | null) {
  return {
    providerSessionId: 'ps_x',
    providerPaymentRequestId: 'pr_x',
    providerBusinessId: 'biz_1',
    checkoutUrl,
    expiresAt: new Date(Date.now() + SESSION_EXPIRY_MS),
  }
}

async function createApprovedInvoiceFixture() {
  const student = await newStudent()
  const room = await vacantRoom()
  const approved = await approveApplication(student.id, room.id)

  return { student, invoiceId: approved.invoiceId }
}

describe('payment.start provider branches', () => {
  it.each([['http://checkout.example/insecure'], [null]])(
    'fails the attempt with INVALID_CHECKOUT_URL when the provider returns %s',
    async (checkoutUrl) => {
      const { student, invoiceId } = await createApprovedInvoiceFixture()
      const service = createXenditService(
        vi.fn().mockResolvedValue(buildCheckoutSession(checkoutUrl as string | null)) as never,
      )

      const error = await captureError(
        callerFor(student.id, { paymentService: service }).payment.start({ invoiceId }),
      )

      expect(error?.code).toBe('BAD_GATEWAY')
      expect(await prisma.payment.findFirstOrThrow({ where: { invoiceId } })).toMatchObject({
        status: 'FAILED',
        failureCode: 'INVALID_CHECKOUT_URL',
      })
    },
  )

  it(
    'fails the attempt with PROVIDER_ERROR on a non-Xendit exception, without leaking its text',
    async () => {
    const { student, invoiceId } = await createApprovedInvoiceFixture()
    const failingService = createXenditService(
      vi.fn().mockRejectedValue(new Error('socket exploded: secret-detail')),
    )

    const error = await captureError(
      callerFor(student.id, { paymentService: failingService }).payment.start({ invoiceId }),
    )

    expect(error?.code).toBe('BAD_GATEWAY')
    expect(error?.message).not.toContain('secret-detail')
    expect(await prisma.payment.findFirstOrThrow({ where: { invoiceId } })).toMatchObject({
      status: 'FAILED',
      failureCode: 'PROVIDER_ERROR',
    })

    const retryService = createXenditService(
      vi.fn().mockResolvedValue(
        buildCheckoutSession('https://checkout.xendit.co/web/ps_ok'),
      ) as never,
    )
    const retryResult = await callerFor(student.id, {
      paymentService: retryService,
    }).payment.start({ invoiceId })

    expect(retryResult.kind).toBe('REDIRECT')
  })
})

describe('places:approve reject path (OwnerPlace)', () => {
  it(
    'rejects a pending place, keeps it off the public snapshot, and refuses a second decision',
    async () => {
    const kos = await prisma.kos.findFirstOrThrow({ orderBy: { id: 'asc' } })
    const ownerPlace = await prisma.ownerPlace.create({
      data: {
        kosId: kos.id,
        name: 'Warung Ditolak',
        category: 'food',
        lat: kos.lat,
        lng: kos.lng,
      },
    })
    expect(ownerPlace.status).toBe('pending')

    const listed = runScript('approve-places.ts', ['list'])

    expect(listed.status).toBe(0)
    expect(listed.output).toContain(ownerPlace.id)

    const rejected = runScript('approve-places.ts', ['reject', ownerPlace.id])

    expect(rejected.status).toBe(0)
    expect(rejected.output).toContain('Ditolak')
    expect(
      await prisma.ownerPlace.findUniqueOrThrow({ where: { id: ownerPlace.id } }),
    ).toMatchObject({ status: 'rejected' })
    expect(await prisma.kosPlace.count({ where: { kosId: kos.id, placeId: ownerPlace.id } })).toBe(
      0,
    )

    const secondDecision = runScript('approve-places.ts', ['approve', ownerPlace.id])

    expect(secondDecision.status).toBe(1)
    expect(
      (await prisma.ownerPlace.findUniqueOrThrow({ where: { id: ownerPlace.id } })).status,
    ).toBe('rejected')
    expect(runScript('approve-places.ts', ['reject', 'no-such-id']).status).toBe(1)
    expect(runScript('approve-places.ts', ['bogus']).status).toBe(2)
  })
})

describe('owners:approve CLI', () => {
  async function createUnapprovedOwner(email: string) {
    const user = await prisma.user.create({
      data: { id: `cli-owner-${email}`, name: 'Pemilik CLI', email, emailVerified: true },
    })
    return prisma.ownerProfile.create({ data: { userId: user.id } })
  }

  it(
    'lists, approves (case-insensitive email), reports a repeat as nothing to approve, and revokes',
    async () => {
    const owner = await createUnapprovedOwner('cli-owner@kobo.test')

    const listed = runScript('approve-owner.ts', ['list'])

    expect(listed.status).toBe(0)
    expect(listed.output).toContain('cli-owner@kobo.test')

    const approved = runScript('approve-owner.ts', ['CLI-Owner@kobo.test'])

    expect(approved.output).toContain('Approved')
    expect(
      (await prisma.ownerProfile.findUniqueOrThrow({ where: { id: owner.id } })).approvedAt,
    ).not.toBeNull()
    expect(runScript('approve-owner.ts', ['cli-owner@kobo.test']).output).toContain(
      'Nothing to approve',
    )

    const revoked = runScript('approve-owner.ts', ['revoke', 'cli-owner@kobo.test'])

    expect(revoked.output).toContain('Hidden')
    expect(
      (await prisma.ownerProfile.findUniqueOrThrow({ where: { id: owner.id } })).approvedAt,
    ).toBeNull()
    expect(runScript('approve-owner.ts', ['revoke', 'nobody@kobo.test']).output).toContain(
      'No owner with email',
    )
  })

  it('exits 2 with usage on bad arguments', () => {
    const result = runScript('approve-owner.ts', [])
    expect(result.status).toBe(2)
    expect(result.output).toContain('Usage')
  })
})
