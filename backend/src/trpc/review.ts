import { isStudentVerified } from '@kobo/shared/domain'
import { reviewCreateInput, reviewReplyInput, reviewUpdateInput } from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'

import { authedProcedure, ownerProcedure, router } from './trpc.ts'

export const REVIEW_EDIT_DAYS = 14
const DAY_MS = 24 * 3600_000

export const reviewEditable = (createdAt: Date, now: Date) =>
  now.getTime() - createdAt.getTime() <= REVIEW_EDIT_DAYS * DAY_MS

export const reviewEligible = (tenancy: {
  status: 'PENDING' | 'ACTIVE' | 'ENDED'
  invoices: { status: 'UNPAID' | 'PAID' | 'WAIVED' }[]
}) =>
  tenancy.status === 'ACTIVE' ||
  (tenancy.status === 'ENDED' && tenancy.invoices.some((invoice) => invoice.status === 'PAID'))

function isUniqueViolation(error: unknown): boolean {
  const failure = error as { code?: string; message?: string; meta?: unknown } | null
  if (!failure) {
    return false
  }
  const details = `${failure.message ?? ''} ${JSON.stringify(failure.meta ?? {})}`

  return failure.code === 'P2002' || details.includes('23505')
}

const subColumns = (subRatings: {
  cleanliness?: number
  wifi?: number
  owner?: number
  quietness?: number
}) => ({
  cleanliness: subRatings.cleanliness ?? null,
  wifi: subRatings.wifi ?? null,
  ownerRating: subRatings.owner ?? null,
  quietness: subRatings.quietness ?? null,
})

export const reviewRouter = router({
  create: authedProcedure
    .input(reviewCreateInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      const tenancy = await ctx.prisma.tenancy.findUnique({
        where: { id: input.tenancyId },
        select: {
          userId: true,
          status: true,
          room: { select: { kos: { select: { owner: { select: { userId: true } } } } } },
          invoices: { select: { status: true } },
          review: { select: { id: true } },
        },
      })
      if (!tenancy || tenancy.userId !== ctx.user.id) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Anda hanya dapat mengulas kos yang pernah Anda sewa.',
        })
      }
      if (tenancy.room.kos.owner.userId === ctx.user.id) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Anda tidak bisa mengulas kos Anda sendiri.',
        })
      }
      if (!reviewEligible(tenancy)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Ulasan baru dapat ditulis setelah pembayaran sewa berhasil.',
        })
      }
      const conflict = new TRPCError({ code: 'CONFLICT', message: 'Anda sudah mengulas sewa ini' })
      if (tenancy.review) {
        throw conflict
      }

      const author = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: ctx.user.id },
        select: { campusEmailVerifiedAt: true, campusVerifiedUntil: true },
      })
      try {
        return await ctx.prisma.review.create({
          data: {
            tenancyId: input.tenancyId,
            rating: input.rating,
            ...subColumns(input.subRatings),
            comment: input.comment,
            verifiedStudent: isStudentVerified(author, new Date()),
          },
          select: { id: true },
        })
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw conflict
        }
        throw error
      }
    }),

  update: authedProcedure
    .input(reviewUpdateInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      const review = await ctx.prisma.review.findUnique({
        where: { id: input.reviewId },
        select: { createdAt: true, tenancy: { select: { userId: true } } },
      })
      if (!review || review.tenancy.userId !== ctx.user.id) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Anda hanya dapat mengubah ulasan Anda sendiri.',
        })
      }
      if (!reviewEditable(review.createdAt, new Date())) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: `Ulasan hanya dapat diubah dalam ${REVIEW_EDIT_DAYS} hari setelah ditulis.`,
        })
      }

      await ctx.prisma.review.update({
        where: { id: input.reviewId },
        data: { rating: input.rating, ...subColumns(input.subRatings), comment: input.comment },
      })

      return { id: input.reviewId }
    }),

  reply: ownerProcedure
    .input(reviewReplyInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      const { count } = await ctx.prisma.review.updateMany({
        where: { id: input.reviewId, tenancy: { room: { kosId: input.kosId } } },
        data: { ownerReply: input.text, ownerReplyAt: new Date() },
      })
      if (count === 0) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Ulasan tidak ditemukan.' })
      }
      return { id: input.reviewId }
    }),
})
