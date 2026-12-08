import { compareDates, isStudentVerified, todayWIB } from '@kobo/shared/domain'
import { tenantProfileInput } from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'

import { ownerProcedure, router } from './trpc.ts'

export interface TenantProfile {
  name: string
  campus: string | null
  campusVerified: boolean
  phone: string | null
  basis: 'APPLICATION' | 'TENANCY'
  accepted: boolean
  emergencyContact: { name: string; relation: string; phone: string } | null
  reviews: { count: number; averageGiven: number | null }
  payments: { onTime: number; late: number; overdue: number }
}

export interface OwnerNotificationRow {
  id: string
  at: string
  kind: string
  channel: string
  recipient: string
  status: string
  roomNumber: string
  tenantName: string
}

export const ownerTenantRouter = router({
  notifications: ownerProcedure
    .input(z.object({ kosId: z.string().min(1).max(64) }))
    .query(async ({ ctx, input }): Promise<OwnerNotificationRow[]> => {
      const rows = await ctx.prisma.notificationLog.findMany({
        where: { invoice: { tenancy: { room: { kosId: input.kosId } } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 40,
        include: {
          invoice: {
            select: {
              tenancy: {
                select: {
                  room: { select: { roomNumber: true } },
                  user: { select: { name: true } },
                },
              },
            },
          },
        },
      })
      return rows.map((row) => ({
        id: row.id,
        at: row.createdAt.toISOString(),
        kind: row.kind,
        channel: row.channel,
        recipient: row.recipient,
        status: row.status,
        roomNumber: row.invoice.tenancy.room.roomNumber,
        tenantName: row.invoice.tenancy.user.name,
      }))
    }),

  tenantProfile: ownerProcedure
    .input(tenantProfileInput)
    .query(async ({ ctx, input }): Promise<TenantProfile> => {
      let userId: string
      let basis: TenantProfile['basis']
      let isAccepted: boolean

      if (input.applicationId) {
        const application = await ctx.prisma.rentalApplication.findFirst({
          where: { id: input.applicationId, room: { kosId: input.kosId } },
          select: { userId: true, status: true },
        })
        if (!application) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Pengajuan tidak ditemukan.' })
        }
        userId = application.userId
        basis = 'APPLICATION'
        isAccepted = application.status === 'APPROVED'
      } else {
        const tenancy = await ctx.prisma.tenancy.findFirst({
          where: { id: input.tenancyId, room: { kosId: input.kosId } },
          select: { userId: true },
        })
        if (!tenancy) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Sewa tidak ditemukan.' })
        }
        userId = tenancy.userId
        basis = 'TENANCY'
        isAccepted = true
      }

      const user = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          name: true,
          campus: true,
          phone: true,
          campusEmailVerifiedAt: true,
          campusVerifiedUntil: true,
          emergencyContactName: true,
          emergencyContactRelation: true,
          emergencyContactPhone: true,
          emergencyContactConsentAt: true,
        },
      })
      const [reviews, invoices] = await Promise.all([
        ctx.prisma.review.findMany({ where: { tenancy: { userId } }, select: { rating: true } }),
        ctx.prisma.invoice.findMany({
          where: { tenancy: { userId } },
          select: {
            status: true,
            dueDate: true,
            tenancy: { select: { status: true, expiresAt: true } },
            payments: {
              where: { status: 'PAID' },
              select: { paidAt: true },
              orderBy: { paidAt: 'asc' },
              take: 1,
            },
          },
        }),
      ])
      const now = new Date()
      const today = todayWIB(now)
      const payments = { onTime: 0, late: 0, overdue: 0 }
      for (const invoice of invoices) {
        const due = invoice.dueDate.toISOString().slice(0, 10)
        if (invoice.status === 'PAID') {
          const paidAt = invoice.payments[0]?.paidAt
          if (paidAt && compareDates(todayWIB(paidAt), due) > 0) {
            payments.late += 1
          } else {
            payments.onTime += 1
          }
        } else {
          const isLivePending =
            invoice.tenancy.status === 'PENDING' &&
            (invoice.tenancy.expiresAt === null ||
              invoice.tenancy.expiresAt.getTime() > now.getTime())
          const isTenancyBillable = invoice.tenancy.status === 'ACTIVE' || isLivePending
          const isOverdueUnpaid =
            invoice.status === 'UNPAID' && compareDates(today, due) > 0 && isTenancyBillable
          if (isOverdueUnpaid) {
            payments.overdue += 1
          }
        }
      }

      await ctx.prisma.tenantProfileView.create({
        data: { ownerUserId: ctx.user.id, tenantUserId: userId, kosId: input.kosId },
      })

      let emergencyContact: TenantProfile['emergencyContact'] = null
      if (
        isAccepted &&
        user.emergencyContactName &&
        user.emergencyContactPhone &&
        user.emergencyContactConsentAt
      ) {
        emergencyContact = {
          name: user.emergencyContactName,
          relation: user.emergencyContactRelation ?? '',
          phone: user.emergencyContactPhone,
        }
      }
      const totalRating = reviews.reduce((total, review) => total + review.rating, 0)
      const averageGiven =
        reviews.length > 0 ? Math.round((totalRating / reviews.length) * 10) / 10 : null

      return {
        name: user.name,
        campus: user.campus,
        campusVerified: isStudentVerified(user, now),
        phone: isAccepted ? user.phone : null,
        basis,
        accepted: isAccepted,
        emergencyContact,
        reviews: { count: reviews.length, averageGiven },
        payments,
      }
    }),
})
