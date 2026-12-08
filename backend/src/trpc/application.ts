import {
  addDays,
  containsContactInfo,
  isCalendarDay,
  isStudentVerified,
  todayWIB,
} from '@kobo/shared/domain'
import {
  APPLICATION_DECISION_REASON_STUDENT_TEXT,
  kosIdOnly,
  rentalApplicationCreateInput,
  rentalApplicationDecisionInput,
} from '@kobo/shared/schemas'
import type { ApplicationDecisionReason, CampusVerifyMethod } from '@kobo/shared/types'
import { TRPCError } from '@trpc/server'

import { isDiscountEligible } from '../affiliation.ts'
import { assertApplicationConsents } from '../consents.ts'
import { assertDemoIsolation } from '../demoIsolation.ts'
import type { Prisma } from '../generated/prisma/client.ts'
import { enqueueEmail } from '../outbox.ts'
import type { Storage } from '../storage.ts'
import { advanceWaitlist, liveOffer, lockKos } from '../waitlist.ts'
import {
  CONFLICT_MESSAGE,
  createApprovedTenancyObligation,
  isRoomTakenError,
  OFFERED_ELSEWHERE,
  OFFERED_ELSEWHERE_MESSAGE,
} from './booking.ts'
import { authedProcedure, ownerProcedure, router, studentProcedure } from './trpc.ts'

const MAX_START_AHEAD_DAYS = 120
const DATE_ONLY_LENGTH = 10
const DUPLICATE_PENDING_CONSTRAINT = 'rental_application_one_pending_per_user_room'
const ROOM_UNAVAILABLE = Symbol('room-unavailable')
const ALREADY_RENTING = Symbol('already-renting')

type ApplicationStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN'

export interface MyRentalApplication {
  id: string
  status: ApplicationStatus
  startDate: string
  durationMonths: number
  occupation: string | null
  note: string | null
  decisionReason: ApplicationDecisionReason | null
  decisionNote: string | null
  createdAt: string
  decidedAt: string | null
  tenancyId: string | null
  kos: { id: string; name: string; image: string | null }
  room: { id: string; roomNumber: string; type: string }
}

export interface OwnerRentalApplication {
  id: string
  status: ApplicationStatus
  startDate: string
  durationMonths: number
  occupation: string | null
  program: string | null
  semester: number | null
  student: { verified: boolean; via: CampusVerifyMethod | null; campus: string | null }
  note: string | null
  createdAt: string
  applicant: { name: string; campus: string | null }
  room: { id: string; roomNumber: string; type: string }
}

const dateOnly = (date: Date) => date.toISOString().slice(0, DATE_ONLY_LENGTH)
const appOrigin = () => (process.env.BETTER_AUTH_URL ?? '').replace(/\/+$/, '')

function resolveImageUrl(
  image: { url: string | null; key: string | null } | undefined,
  storage: Storage,
): string | null {
  if (!image) {
    return null
  }
  if (image.url) {
    return image.url
  }

  return image.key ? storage.publicUrl(image.key) : null
}

function validateStartDate(startDate: string, now: Date) {
  if (!isCalendarDay(startDate)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Tanggal mulai tidak valid.' })
  }
  const today = todayWIB(now)
  if (startDate < today) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Tanggal mulai tidak boleh di masa lalu.',
    })
  }
  if (startDate > addDays(today, MAX_START_AHEAD_DAYS)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Tanggal mulai terlalu jauh dari hari ini.',
    })
  }
}

export function isDuplicatePendingError(error: unknown): boolean {
  const failure = error as { message?: string; meta?: unknown } | null
  if (!failure) {
    return false
  }
  const text = `${failure.message ?? ''} ${JSON.stringify(failure.meta ?? {})}`
  return text.includes(DUPLICATE_PENDING_CONSTRAINT)
}

const ALREADY_DECIDED = 'Pengajuan ini sudah diputuskan.'

const rentingInKos = (tx: Prisma.TransactionClient, userId: string, kosId: string, now: Date) =>
  tx.tenancy.count({
    where: {
      userId,
      room: { kosId },
      OR: [{ status: 'ACTIVE' }, { status: 'PENDING', expiresAt: { gt: now } }],
    },
  })

async function claimDecision(
  tx: Prisma.TransactionClient,
  applicationId: string,
  data: Prisma.RentalApplicationUncheckedUpdateManyInput,
) {
  const result = await tx.rentalApplication.updateMany({
    where: { id: applicationId, status: 'PENDING' },
    data,
  })
  if (result.count === 0) {
    throw new TRPCError({ code: 'CONFLICT', message: ALREADY_DECIDED })
  }
}

export const applicationRouter = router({
  create: studentProcedure
    .input(rentalApplicationCreateInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string; status: 'PENDING' }> => {
      const now = new Date()
      validateStartDate(input.startDate, now)
      const room = await ctx.prisma.room.findFirst({
        where: { id: input.roomId, archivedAt: null, kos: { archivedAt: null } },
        select: {
          id: true,
          roomNumber: true,
          kosId: true,
          kos: {
            select: {
              name: true,
              owner: {
                select: {
                  userId: true,
                  user: { select: { name: true, email: true, isDemo: true } },
                },
              },
            },
          },
        },
      })
      if (!room) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Kamar tidak ditemukan.' })
      }
      if (room.kos.owner.userId === ctx.user.id) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Anda tidak bisa menyewa kamar di kos Anda sendiri.',
        })
      }
      await assertDemoIsolation(ctx.prisma, ctx.user, room.kosId)
      await assertApplicationConsents(ctx.prisma, ctx.user.id)
      const me = await ctx.prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: { name: true, campus: true, isDemo: true },
      })
      const occupation = `Mahasiswa ${me?.campus ?? ''}`.trim()
      const ownerUser = room.kos.owner.user

      try {
        const created = await ctx.prisma.$transaction(async (tx) => {
          await lockKos(tx, room.kosId)
          await tx.tenancy.updateMany({
            where: { roomId: room.id, status: 'PENDING', expiresAt: { lte: now } },
            data: { status: 'ENDED', endedAt: now },
          })
          await advanceWaitlist(tx, room.kosId, now)
          const isAlreadyRenting = (await rentingInKos(tx, ctx.user.id, room.kosId, now)) > 0
          if (isAlreadyRenting) {
            return ALREADY_RENTING
          }
          const offer = await tx.waitlistEntry.findFirst({
            where: { offeredRoomId: room.id, ...liveOffer(now) },
            select: { id: true, userId: true, applicationId: true },
          })
          if (offer && offer.userId !== ctx.user.id) {
            return OFFERED_ELSEWHERE
          }
          const liveTenancy = await tx.tenancy.count({
            where: {
              roomId: room.id,
              OR: [{ status: 'ACTIVE' }, { status: 'PENDING', expiresAt: { gt: now } }],
            },
          })
          if (liveTenancy > 0) {
            return ROOM_UNAVAILABLE
          }
          const application = await tx.rentalApplication.create({
            data: {
              roomId: room.id,
              userId: ctx.user.id,
              startDate: new Date(`${input.startDate}T00:00:00Z`),
              durationMonths: input.durationMonths,
              occupation,
              program: input.program || null,
              semester: input.semester ?? null,
              note: input.note || null,
            },
            select: { id: true },
          })
          if (offer && !offer.applicationId) {
            await tx.waitlistEntry.update({
              where: { id: offer.id },
              data: { applicationId: application.id },
            })
          }
          if (!me?.isDemo && !ownerUser.isDemo) {
            const encodedKosId = encodeURIComponent(room.kosId)
            const dashboardUrl = `${appOrigin()}/owner/dashboard?kos=${encodedKosId}&tab=tindakan`

            await enqueueEmail(tx, {
              to: ownerUser.email,
              template: 'application-new',
              payload: {
                ownerName: ownerUser.name,
                studentName: me?.name ?? 'Mahasiswa',
                kosName: room.kos.name,
                roomNumber: room.roomNumber,
                startDate: input.startDate,
                durationMonths: input.durationMonths,
                dashboardUrl,
              },
            })
          }
          return { id: application.id, status: 'PENDING' as const }
        })
        if (created === OFFERED_ELSEWHERE) {
          throw new TRPCError({ code: 'CONFLICT', message: OFFERED_ELSEWHERE_MESSAGE })
        }
        if (created === ALREADY_RENTING) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Anda sudah menyewa kamar di kos ini.',
          })
        }
        if (created === ROOM_UNAVAILABLE) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'Kamar ini sudah tidak tersedia untuk pengajuan.',
          })
        }
        return created
      } catch (error) {
        if (isDuplicatePendingError(error)) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'Anda sudah memiliki pengajuan aktif untuk kamar ini.',
          })
        }
        throw error
      }
    }),

  mine: authedProcedure.query(async ({ ctx }): Promise<MyRentalApplication[]> => {
    const rows = await ctx.prisma.rentalApplication.findMany({
      where: { userId: ctx.user.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      include: {
        room: { include: { kos: { include: { images: { orderBy: { order: 'asc' }, take: 1 } } } } },
      },
    })
    return rows.map((application) => {
      const image = application.room.kos.images[0]
      return {
        id: application.id,
        status: application.status,
        startDate: dateOnly(application.startDate),
        durationMonths: application.durationMonths,
        occupation: application.occupation,
        note: application.note,
        decisionReason: application.decisionReason,
        decisionNote: application.decisionNote,
        createdAt: application.createdAt.toISOString(),
        decidedAt: application.decidedAt?.toISOString() ?? null,
        tenancyId: application.tenancyId,
        kos: {
          id: application.room.kos.id,
          name: application.room.kos.name,
          image: resolveImageUrl(image, ctx.storage),
        },
        room: {
          id: application.room.id,
          roomNumber: application.room.roomNumber,
          type: application.room.type,
        },
      }
    })
  }),

  ownerList: ownerProcedure
    .input(kosIdOnly)
    .query(async ({ ctx, input }): Promise<OwnerRentalApplication[]> => {
      const rows = await ctx.prisma.rentalApplication.findMany({
        where: { room: { kosId: input.kosId }, status: 'PENDING' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: {
          user: {
            select: {
              name: true,
              campus: true,
              campusEmailVerifiedAt: true,
              campusVerifiedUntil: true,
              campusVerifiedVia: true,
            },
          },
          room: { select: { id: true, roomNumber: true, type: true } },
        },
      })
      const now = new Date()
      return rows.map((application) => ({
        id: application.id,
        status: application.status,
        startDate: dateOnly(application.startDate),
        durationMonths: application.durationMonths,
        occupation: application.occupation,
        program: application.program,
        semester: application.semester,
        student: {
          verified: isStudentVerified(application.user, now),
          via: application.user.campusVerifiedVia,
          campus: application.user.campus,
        },
        note: application.note,
        createdAt: application.createdAt.toISOString(),
        applicant: { name: application.user.name, campus: application.user.campus },
        room: application.room,
      }))
    }),

  decide: ownerProcedure
    .input(rentalApplicationDecisionInput)
    .mutation(
      async ({
        ctx,
        input,
      }): Promise<{ id: string; status: 'APPROVED' | 'REJECTED'; tenancyId: string | null }> => {
        const hasRejectOnlyFields = input.reason !== undefined || input.note !== undefined

        if (input.decision === 'APPROVE' && hasRejectOnlyFields) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Alasan dan catatan hanya dapat diisi saat menolak pengajuan.',
          })
        }
        if (input.note && containsContactInfo(input.note)) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Catatan penolakan tidak boleh berisi nomor telepon, email, atau tautan.',
          })
        }
        const now = new Date()
        const origin = appOrigin()
        try {
          const result = await ctx.prisma.$transaction(async (tx) => {
            await lockKos(tx, input.kosId)
            const application = await tx.rentalApplication.findFirst({
              where: { id: input.applicationId, room: { kosId: input.kosId } },
              include: {
                room: {
                  include: {
                    kos: { include: { owner: { select: { user: { select: { isDemo: true } } } } } },
                  },
                },
                user: {
                  select: {
                    name: true,
                    email: true,
                    isDemo: true,
                    campusEmailVerifiedAt: true,
                    campusVerifiedUntil: true,
                    verifiedCampusId: true,
                  },
                },
              },
            })
            if (!application) {
              throw new TRPCError({ code: 'NOT_FOUND', message: 'Pengajuan tidak ditemukan.' })
            }
            if (application.status !== 'PENDING') {
              throw new TRPCError({ code: 'CONFLICT', message: 'Pengajuan ini sudah diputuskan.' })
            }

            const isOwnerDemo = application.room.kos.owner.user.isDemo
            const nearestCampusId = application.room.kos.nearestCampusId
            const searchUrl = nearestCampusId
              ? `${origin}/search?campus=${encodeURIComponent(nearestCampusId)}`
              : `${origin}/search`

            if (input.decision === 'REJECT') {
              const decisionReason = input.reason ?? null
              const decisionNote = input.note ? input.note : null
              await claimDecision(tx, application.id, {
                status: 'REJECTED',
                decidedAt: now,
                decisionReason,
                decisionNote,
              })
              const linked = await tx.waitlistEntry.count({
                where: { applicationId: application.id, status: 'OFFERED' },
              })
              if (linked > 0) {
                await advanceWaitlist(tx, input.kosId, now)
              }
              if (!application.user.isDemo && !isOwnerDemo) {
                const payload: Record<string, string | number> = {
                  studentName: application.user.name,
                  kosName: application.room.kos.name,
                  roomNumber: application.room.roomNumber,
                  searchUrl,
                }
                const hasStudentReasonText =
                  decisionReason && !(decisionReason === 'LAINNYA' && decisionNote)
                if (decisionReason && hasStudentReasonText) {
                  payload.reasonText = APPLICATION_DECISION_REASON_STUDENT_TEXT[decisionReason]
                }
                if (decisionNote) {
                  payload.note = decisionNote
                }
                await enqueueEmail(tx, {
                  to: application.user.email,
                  template: 'application-rejected',
                  payload,
                })
              }
              return { id: application.id, status: 'REJECTED' as const, tenancyId: null }
            }

            if (dateOnly(application.startDate) < todayWIB(now)) {
              throw new TRPCError({
                code: 'BAD_REQUEST',
                message:
                  'Tanggal mulai pengajuan ini sudah lewat. Tolak pengajuan ini dan minta penyewa mengajukan ulang.',
              })
            }
            const isAlreadyRenting =
              (await rentingInKos(tx, application.userId, input.kosId, now)) > 0
            if (isAlreadyRenting) {
              throw new TRPCError({
                code: 'BAD_REQUEST',
                message: 'Penyewa ini sudah menyewa kamar lain di kos ini.',
              })
            }

            const booked = await createApprovedTenancyObligation(tx, {
              userId: application.userId,
              startDate: dateOnly(application.startDate),
              durationMonths: application.durationMonths,
              discountEligible: await isDiscountEligible(tx, application.user, now),
              room: application.room,
              now,
            })
            if (booked === OFFERED_ELSEWHERE) {
              return OFFERED_ELSEWHERE
            }
            await claimDecision(tx, application.id, {
              status: 'APPROVED',
              decidedAt: now,
              tenancyId: booked.tenancyId,
            })
            if (!application.user.isDemo && !isOwnerDemo) {
              await enqueueEmail(tx, {
                to: application.user.email,
                template: 'application-approved',
                payload: {
                  studentName: application.user.name,
                  kosName: application.room.kos.name,
                  roomNumber: application.room.roomNumber,
                  amount: booked.breakdown.total,
                  holdExpiresAt: booked.expiresAt,
                  myKosUrl: `${origin}/my-kos`,
                },
              })
            }
            const siblings = await tx.rentalApplication.findMany({
              where: { roomId: application.roomId, status: 'PENDING', id: { not: application.id } },
              select: { id: true, user: { select: { name: true, email: true, isDemo: true } } },
            })
            if (siblings.length > 0) {
              const siblingIds = siblings.map((sibling) => sibling.id)
              await tx.rentalApplication.updateMany({
                where: { id: { in: siblingIds }, status: 'PENDING' },
                data: {
                  status: 'REJECTED',
                  decidedAt: now,
                  decisionReason: 'MEMILIH_PENGAJU_LAIN',
                  decisionNote: null,
                },
              })
              for (const sibling of siblings) {
                if (sibling.user.isDemo || isOwnerDemo) {
                  continue
                }
                await enqueueEmail(tx, {
                  to: sibling.user.email,
                  template: 'application-rejected',
                  payload: {
                    studentName: sibling.user.name,
                    kosName: application.room.kos.name,
                    roomNumber: application.room.roomNumber,
                    reasonText: APPLICATION_DECISION_REASON_STUDENT_TEXT.MEMILIH_PENGAJU_LAIN,
                    searchUrl,
                  },
                })
              }
            }
            return {
              id: application.id,
              status: 'APPROVED' as const,
              tenancyId: booked.tenancyId,
            }
          })
          if (result === OFFERED_ELSEWHERE) {
            throw new TRPCError({ code: 'CONFLICT', message: OFFERED_ELSEWHERE_MESSAGE })
          }
          return result
        } catch (error) {
          if (isRoomTakenError(error)) {
            throw new TRPCError({ code: 'CONFLICT', message: CONFLICT_MESSAGE })
          }
          throw error
        }
      },
    ),
})
