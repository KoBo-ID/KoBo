import { compareDates, isCalendarDay, todayWIB } from '@kobo/shared/domain'
import { kosIdOnly, visitCompleteInput, visitCreateInput, visitIdInput } from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'

import { assertDemoIsolation } from '../demoIsolation.ts'
import { authedProcedure, ownerProcedure, router, studentProcedure } from './trpc.ts'

export interface MyVisit {
  id: string
  date: string
  timeSlot: 'PAGI' | 'SIANG'
  status: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED'
  notes: string | null
  kos: { id: string; slug: string; name: string }
}

export interface OwnerVisit {
  id: string
  date: string
  timeSlot: 'PAGI' | 'SIANG'
  status: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED'
  notes: string | null
  student: { name: string; phone: string | null; campus: string | null }
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10)

function isUniqueViolation(error: unknown): boolean {
  const failure = error as { code?: string; message?: string; meta?: unknown } | null
  if (!failure) {
    return false
  }
  const details = `${failure.message ?? ''} ${JSON.stringify(failure.meta ?? {})}`

  return failure.code === 'P2002' || details.includes('23505')
}

const ALREADY_SCHEDULED = 'Anda sudah punya jadwal survey aktif di kos ini.'
const NOT_SCHEDULED = 'Survey ini sudah selesai atau dibatalkan.'

export const visitRouter = router({
  create: studentProcedure
    .input(visitCreateInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      const parsed = new Date(`${input.date}T00:00:00Z`)
      const isRealCalendarDay = isCalendarDay(input.date) && isoDay(parsed) === input.date
      if (!isRealCalendarDay || compareDates(input.date, todayWIB(new Date())) <= 0) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Tanggal survey harus setelah hari ini.',
        })
      }

      const kos = await ctx.prisma.kos.findUnique({
        where: { id: input.kosId, archivedAt: null },
        select: { id: true, owner: { select: { userId: true } } },
      })
      if (!kos) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Kos tidak ditemukan.' })
      }
      if (kos.owner.userId === ctx.user.id) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Anda tidak bisa menjadwalkan survey di kos Anda sendiri.',
        })
      }
      await assertDemoIsolation(ctx.prisma, ctx.user, kos.id)

      const todayCutoff = new Date(`${todayWIB(new Date())}T00:00:00Z`)
      await ctx.prisma.visit.updateMany({
        where: {
          userId: ctx.user.id,
          kosId: kos.id,
          status: 'SCHEDULED',
          date: { lt: todayCutoff },
        },
        data: { status: 'CANCELLED' },
      })
      const conflict = new TRPCError({ code: 'CONFLICT', message: ALREADY_SCHEDULED })
      const scheduledCount = await ctx.prisma.visit.count({
        where: { userId: ctx.user.id, kosId: kos.id, status: 'SCHEDULED' },
      })
      if (scheduledCount > 0) {
        throw conflict
      }

      try {
        return await ctx.prisma.visit.create({
          data: {
            kosId: kos.id,
            userId: ctx.user.id,
            date: parsed,
            timeSlot: input.timeSlot,
            notes: input.notes || null,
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

  mine: authedProcedure.query(async ({ ctx }): Promise<MyVisit[]> => {
    const rows = await ctx.prisma.visit.findMany({
      where: { userId: ctx.user.id },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      include: { kos: { select: { id: true, slug: true, name: true } } },
    })
    return rows.map((visit) => ({
      id: visit.id,
      date: isoDay(visit.date),
      timeSlot: visit.timeSlot,
      status: visit.status,
      notes: visit.notes,
      kos: visit.kos,
    }))
  }),

  cancel: authedProcedure
    .input(visitIdInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      const visit = await ctx.prisma.visit.findUnique({
        where: { id: input.visitId },
        select: { userId: true },
      })
      if (!visit || visit.userId !== ctx.user.id) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Anda hanya dapat membatalkan survey Anda sendiri.',
        })
      }

      const result = await ctx.prisma.visit.updateMany({
        where: { id: input.visitId, status: 'SCHEDULED' },
        data: { status: 'CANCELLED' },
      })
      if (result.count === 0) {
        throw new TRPCError({ code: 'CONFLICT', message: NOT_SCHEDULED })
      }

      return { id: input.visitId }
    }),
})

export const ownerVisits = ownerProcedure
  .input(kosIdOnly)
  .query(async ({ ctx, input }): Promise<OwnerVisit[]> => {
    const rows = await ctx.prisma.visit.findMany({
      where: { kosId: input.kosId },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      include: { user: { select: { name: true, phone: true, campus: true } } },
    })
    return rows.map((visit) => ({
      id: visit.id,
      date: isoDay(visit.date),
      timeSlot: visit.timeSlot,
      status: visit.status,
      notes: visit.notes,
      student: visit.user,
    }))
  })

export const ownerVisitRouter = router({
  complete: ownerProcedure
    .input(visitCompleteInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      const visit = await ctx.prisma.visit.findFirst({
        where: { id: input.visitId, kosId: input.kosId },
        select: { id: true },
      })
      if (!visit) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Jadwal survey tidak ditemukan.' })
      }

      const result = await ctx.prisma.visit.updateMany({
        where: { id: visit.id, status: 'SCHEDULED' },
        data: { status: 'COMPLETED' },
      })
      if (result.count === 0) {
        throw new TRPCError({ code: 'CONFLICT', message: NOT_SCHEDULED })
      }

      return { id: visit.id }
    }),
})
