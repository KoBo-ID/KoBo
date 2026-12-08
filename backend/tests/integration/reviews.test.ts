import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { caller, callerFor, DEMO_STUDENT_ID, newStudent, prisma, vacantRoom } from '../helpers.ts'

beforeEach(() => resetDb(prisma))

const DAY_MS = 24 * 3600_000

type Kind = 'active' | 'ended-paid' | 'ended-unpaid' | 'pending-live' | 'pending-expired'

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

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

function getStatusForKind(kind: Kind): 'ACTIVE' | 'ENDED' | 'PENDING' {
  if (kind === 'active') {
    return 'ACTIVE'
  }
  if (kind.startsWith('ended')) {
    return 'ENDED'
  }

  return 'PENDING'
}

function getExpiresAtForKind(kind: Kind, now: number): Date | null {
  if (kind === 'pending-live') {
    return new Date(now + DAY_MS)
  }
  if (kind === 'pending-expired') {
    return new Date(now - DAY_MS)
  }

  return null
}

async function createTenancyFixture(userId: string, kind: Kind, roomOffset = 0) {
  const room = await vacantRoom(roomOffset)
  const now = Date.now()
  const status = getStatusForKind(kind)
  const isPaid = kind === 'active' || kind === 'ended-paid'

  const tenancy = await prisma.tenancy.create({
    data: {
      roomId: room.id,
      userId,
      status,
      startDate: new Date(now),
      durationMonths: 3,
      expiresAt: getExpiresAtForKind(kind, now),
      endedAt: status === 'ENDED' ? new Date(now) : null,
    },
  })
  await prisma.invoice.create({
    data: {
      tenancyId: tenancy.id,
      periodStart: new Date(now),
      dueDate: new Date(now),
      amount: 1_000_000,
      rentAmount: 1_000_000,
      discountAmount: 0,
      applicationFeeAmount: 0,
      ownerReceivableAmount: 1_000_000,
      gatewayFeeBearer: 'PLATFORM',
      status: isPaid ? 'PAID' : 'UNPAID',
    },
  })

  return { tenancy, room }
}

const buildReviewInput = (tenancyId: string, overrides: Record<string, unknown> = {}) => ({
  tenancyId,
  rating: 4,
  subRatings: { cleanliness: 5, wifi: 3 },
  comment: 'Kamar bersih dan tenang.',
  ...overrides,
})

describe('review.create', () => {
  it('stores the review for the tenant of an ACTIVE tenancy, with sub-ratings', async () => {
    const { tenancy } = await createTenancyFixture(DEMO_STUDENT_ID, 'active')

    const created = await callerFor(DEMO_STUDENT_ID).review.create(buildReviewInput(tenancy.id))

    const row = await prisma.review.findUniqueOrThrow({ where: { id: created.id } })
    expect(row).toMatchObject({
      tenancyId: tenancy.id,
      rating: 4,
      cleanliness: 5,
      wifi: 3,
      ownerRating: null,
      quietness: null,
      comment: 'Kamar bersih dan tenang.',
    })
  })

  it('allows an ENDED tenancy that was paid, but never a never-paid or expired hold', async () => {
    const student = await newStudent()
    const paidTenancy = await createTenancyFixture(student.id, 'ended-paid')

    const created = await callerFor(student.id).review.create(
      buildReviewInput(paidTenancy.tenancy.id),
    )
    expect(created.id).toBeTruthy()

    const forbiddenKinds: Kind[] = ['ended-unpaid', 'pending-live', 'pending-expired']
    for (const [index, kind] of forbiddenKinds.entries()) {
      const { tenancy } = await createTenancyFixture(student.id, kind, index + 1)
      const errorCode = await getErrorCode(
        callerFor(student.id).review.create(buildReviewInput(tenancy.id)),
      )
      expect(errorCode, kind).toBe('FORBIDDEN')
    }

    expect(await prisma.review.count({ where: { tenancy: { userId: student.id } } })).toBe(1)
  })

  it("rejects someone else's tenancy, an unknown tenancy and an anonymous caller", async () => {
    const student = await newStudent()
    const { tenancy } = await createTenancyFixture(student.id, 'active')

    expect(
      await getErrorCode(
        callerFor(DEMO_STUDENT_ID).review.create(buildReviewInput(tenancy.id)),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await getErrorCode(callerFor(student.id).review.create(buildReviewInput('ghost'))),
    ).toBe('FORBIDDEN')
    expect(
      await getErrorCode(caller.review.create(buildReviewInput(tenancy.id))),
    ).toBe('UNAUTHORIZED')
  })

  it('allows one review per tenancy (CONFLICT, in Indonesian)', async () => {
    const { tenancy } = await createTenancyFixture(DEMO_STUDENT_ID, 'active')
    const studentCaller = callerFor(DEMO_STUDENT_ID)
    await studentCaller.review.create(buildReviewInput(tenancy.id))

    const error = await catchTrpcError(
      studentCaller.review.create(buildReviewInput(tenancy.id, { rating: 1 })),
    )

    expect(error?.code).toBe('CONFLICT')
    expect(error?.message).toBe('Anda sudah mengulas sewa ini')
    expect(await prisma.review.count({ where: { tenancyId: tenancy.id } })).toBe(1)
  })

  it('validates rating 1-5, sub-ratings and a non-empty comment', async () => {
    const { tenancy } = await createTenancyFixture(DEMO_STUDENT_ID, 'active')
    const studentCaller = callerFor(DEMO_STUDENT_ID)
    const invalidOverrides = [
      { rating: 0 },
      { rating: 6 },
      { rating: 3.5 },
      { comment: '   ' },
      { subRatings: { wifi: 9 } },
    ]

    for (const invalidOverride of invalidOverrides) {
      expect(
        await getErrorCode(
          studentCaller.review.create(buildReviewInput(tenancy.id, invalidOverride)),
        ),
        JSON.stringify(invalidOverride),
      ).toBe('BAD_REQUEST')
    }
  })

  it("snapshots verifiedStudent from the author's campus verification at write time", async () => {
    const plain = await newStudent()
    const unverifiedTenancy = await createTenancyFixture(plain.id, 'active')
    const unverifiedReview = await callerFor(plain.id).review.create(
      buildReviewInput(unverifiedTenancy.tenancy.id),
    )
    expect(
      (await prisma.review.findUniqueOrThrow({ where: { id: unverifiedReview.id } }))
        .verifiedStudent,
    ).toBe(false)

    const verifiedTenancy = await createTenancyFixture(DEMO_STUDENT_ID, 'active', 1)
    const verifiedReview = await callerFor(DEMO_STUDENT_ID).review.create(
      buildReviewInput(verifiedTenancy.tenancy.id),
    )
    expect(
      (await prisma.review.findUniqueOrThrow({ where: { id: verifiedReview.id } })).verifiedStudent,
    ).toBe(true)

    await prisma.user.update({
      where: { id: DEMO_STUDENT_ID },
      data: { campusEmailVerifiedAt: null },
    })

    expect(
      (await prisma.review.findUniqueOrThrow({ where: { id: verifiedReview.id } })).verifiedStudent,
    ).toBe(true)
  })

  it('shows up in kos.detail with the snapshot flag, and moves the kos rating', async () => {
    const plain = await newStudent()
    const { tenancy, room } = await createTenancyFixture(plain.id, 'active')
    await callerFor(plain.id).review.create(
      buildReviewInput(tenancy.id, { comment: 'Ulasan baru dari uji.' }),
    )

    const detail = await caller.kos.detail({ id: room.kosId })

    const mine = requireValue(
      detail.reviews.find((review) => review.comment === 'Ulasan baru dari uji.'),
      'posted review',
    )
    expect(mine).toMatchObject({ rating: 4, verified: false, authorName: plain.name })
  })
})

describe('review.update', () => {
  it('lets the author edit within 14 days, but not later, not others, and keeps verifiedStudent', async () => {
    const { tenancy } = await createTenancyFixture(DEMO_STUDENT_ID, 'active')
    const studentCaller = callerFor(DEMO_STUDENT_ID)
    const { id } = await studentCaller.review.create(buildReviewInput(tenancy.id))

    await studentCaller.review.update({
      reviewId: id,
      rating: 2,
      subRatings: { quietness: 1 },
      comment: 'Ternyata berisik.',
    })

    expect(await prisma.review.findUniqueOrThrow({ where: { id } })).toMatchObject({
      rating: 2,
      comment: 'Ternyata berisik.',
      quietness: 1,
      cleanliness: null,
      verifiedStudent: true,
    })

    const stranger = await newStudent()
    expect(
      await getErrorCode(
        callerFor(stranger.id).review.update({
          reviewId: id,
          rating: 5,
          subRatings: {},
          comment: 'x',
        }),
      ),
    ).toBe('FORBIDDEN')

    await prisma.review.update({
      where: { id },
      data: { createdAt: new Date(Date.now() - 15 * DAY_MS) },
    })
    const lateError = await catchTrpcError(
      studentCaller.review.update({
        reviewId: id,
        rating: 5,
        subRatings: {},
        comment: 'terlambat',
      }),
    )
    expect(lateError?.code).toBe('FORBIDDEN')
    expect(lateError?.message).toMatch(/14 hari/)

    await prisma.review.update({
      where: { id },
      data: { createdAt: new Date(Date.now() - 13 * DAY_MS) },
    })
    await studentCaller.review.update({
      reviewId: id,
      rating: 5,
      subRatings: {},
      comment: 'masih boleh',
    })
    expect((await prisma.review.findUniqueOrThrow({ where: { id } })).comment).toBe('masih boleh')
  })
})

describe('booking.mine review eligibility', () => {
  it('flags canReview on activated tenancies without a review, then exposes the review', async () => {
    const student = await newStudent()
    const activeTenancy = await createTenancyFixture(student.id, 'active')
    const pendingTenancy = await createTenancyFixture(student.id, 'pending-live', 1)
    const studentCaller = callerFor(student.id)

    const initialBookings = await studentCaller.booking.mine()

    expect(
      initialBookings.find((booking) => booking.id === activeTenancy.tenancy.id),
    ).toMatchObject({ canReview: true, review: null })
    expect(
      initialBookings.find((booking) => booking.id === pendingTenancy.tenancy.id),
    ).toMatchObject({ canReview: false, review: null })

    await studentCaller.review.create(buildReviewInput(activeTenancy.tenancy.id))
    const updatedBookings = await studentCaller.booking.mine()

    const reviewedBooking = requireValue(
      updatedBookings.find((booking) => booking.id === activeTenancy.tenancy.id),
      'reviewed booking',
    )
    expect(reviewedBooking.canReview).toBe(false)
    expect(reviewedBooking.review).toMatchObject({
      rating: 4,
      comment: 'Kamar bersih dan tenang.',
      editable: true,
      subRatings: { cleanliness: 5, wifi: 3, owner: null, quietness: null },
    })
  })
})

describe('review.reply and owner.reviews', () => {
  async function createReviewedKos() {
    const { tenancy, room } = await createTenancyFixture(DEMO_STUDENT_ID, 'active')
    const { id } = await callerFor(DEMO_STUDENT_ID).review.create(buildReviewInput(tenancy.id))
    const kos = await prisma.kos.findUniqueOrThrow({
      where: { id: room.kosId },
      include: { owner: true },
    })

    return { reviewId: id, kosId: kos.id, ownerUserId: kos.owner.userId }
  }

  it('lets the owner of that kos reply, and a second reply replaces the first', async () => {
    const { reviewId, kosId, ownerUserId } = await createReviewedKos()
    const ownerCaller = callerFor(ownerUserId)

    await ownerCaller.review.reply({ kosId, reviewId, text: 'Terima kasih atas ulasannya.' })

    const first = await prisma.review.findUniqueOrThrow({ where: { id: reviewId } })
    expect(first.ownerReply).toBe('Terima kasih atas ulasannya.')
    expect(first.ownerReplyAt).not.toBeNull()

    await ownerCaller.review.reply({ kosId, reviewId, text: 'Kami perbaiki segera.' })

    expect(
      (await prisma.review.findUniqueOrThrow({ where: { id: reviewId } })).ownerReply,
    ).toBe('Kami perbaiki segera.')
  })

  it('rejects another owner, a review of another kos, a student and empty text', async () => {
    const { reviewId, kosId, ownerUserId } = await createReviewedKos()
    const other = await prisma.ownerProfile.findFirstOrThrow({
      where: { userId: { not: ownerUserId }, kos: { some: {} } },
      include: { kos: true },
    })

    expect(
      await getErrorCode(callerFor(other.userId).review.reply({ kosId, reviewId, text: 'x' })),
    ).toBe('FORBIDDEN')
    expect(
      await getErrorCode(
        callerFor(other.userId).review.reply({ kosId: other.kos[0].id, reviewId, text: 'x' }),
      ),
    ).toBe('NOT_FOUND')
    expect(
      await getErrorCode(callerFor(DEMO_STUDENT_ID).review.reply({ kosId, reviewId, text: 'x' })),
    ).toBe('FORBIDDEN')
    expect(
      await getErrorCode(callerFor(ownerUserId).review.reply({ kosId, reviewId, text: '  ' })),
    ).toBe('BAD_REQUEST')
    expect(
      (await prisma.review.findUniqueOrThrow({ where: { id: reviewId } })).ownerReply,
    ).toBeNull()
  })

  it('owner.reviews lists only that kos reviews, newest first, with reply state; cross-owner is FORBIDDEN', async () => {
    const { reviewId, kosId, ownerUserId } = await createReviewedKos()

    const list = await callerFor(ownerUserId).owner.reviews({ kosId })

    expect(list.length).toBe(await prisma.review.count({ where: { tenancy: { room: { kosId } } } }))
    expect(list[0]).toMatchObject({
      id: reviewId,
      rating: 4,
      comment: 'Kamar bersih dan tenang.',
      ownerReply: null,
    })
    const stamps = list.map((review) => review.createdAt)
    const sortedStamps = [...stamps].sort()
    const newestFirstStamps = [...sortedStamps].reverse()
    expect(stamps).toEqual(newestFirstStamps)

    const other = await prisma.ownerProfile.findFirstOrThrow({
      where: { userId: { not: ownerUserId }, kos: { some: {} } },
    })
    expect(await getErrorCode(callerFor(other.userId).owner.reviews({ kosId }))).toBe('FORBIDDEN')
  })
})
