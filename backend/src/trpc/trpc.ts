import { initTRPC, TRPCError } from '@trpc/server'
import { z } from 'zod'

import type { Auth } from '../auth.ts'
import type { PrismaClient } from '../db/client.ts'
import type { Prisma } from '../generated/prisma/client.ts'
import type { Geocoder } from '../geocode.ts'
import type { PaymentService } from '../payment/service.ts'
import type { RateLimiter } from '../rateLimit.ts'
import type { SheerIdService } from '../sheerid.ts'
import type { Storage } from '../storage.ts'
import { assertStudentVerified } from '../studentGate.ts'

export type Session = NonNullable<Awaited<ReturnType<Auth['api']['getSession']>>>
export interface Context {
  prisma: PrismaClient
  auth: Auth
  storage: Storage
  paymentService: PaymentService
  geocoder: Geocoder
  sheerid?: SheerIdService | null
  limiter?: RateLimiter
  headers: Headers
  resHeaders: Headers
  getSession: () => Promise<Session | null>
}

export const GENERIC_VALIDATION = 'Data yang dikirim tidak valid. Periksa kembali isian Anda.'
export const GENERIC_ERROR = 'Terjadi kesalahan pada server. Silakan coba lagi.'

export function formatTrpcError<S extends { message: string; data: object }>({
  shape,
  error,
}: {
  shape: S
  error: { code: string; cause?: unknown }
}): S {
  const cause = error.cause as { issues?: unknown } | undefined
  const isValidation = error.code === 'BAD_REQUEST' && Array.isArray(cause?.issues)
  const isUnknown = error.code === 'INTERNAL_SERVER_ERROR'
  if (!isValidation && !isUnknown) {
    return shape
  }

  const data = { ...(shape.data as Record<string, unknown>) }
  delete data.stack

  return { ...shape, message: isValidation ? GENERIC_VALIDATION : GENERIC_ERROR, data } as S
}

const trpc = initTRPC.context<Context>().create({ errorFormatter: formatTrpcError })

export const router = trpc.router
export const publicProcedure = trpc.procedure
export const createCallerFactory = trpc.createCallerFactory

export const authedProcedure = trpc.procedure.use(async ({ ctx, next }) => {
  const session = await ctx.getSession()
  if (!session) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Silakan masuk terlebih dahulu.' })
  }

  const user = session.user as typeof session.user & { isDemo?: boolean }
  const paymentProvider = ctx.paymentService.providerFor({ isDemo: user.isDemo === true })

  return next({ ctx: { ...ctx, user, paymentProvider } })
})

export const studentProcedure = authedProcedure.use(async ({ ctx, next, getRawInput }) => {
  await assertStudentVerified(ctx.prisma, ctx.user.id, new Date())
  const raw = (await getRawInput()) as Record<string, unknown> | null | undefined
  const notApproved = { owner: { verificationStatus: { not: 'DISETUJUI' as const } } }
  const filters: Record<(typeof STUDENT_KOS_KEYS)[number], (id: string) => Prisma.KosWhereInput> = {
    kosId: (id) => ({ id }),
    roomId: (id) => ({ rooms: { some: { id } } }),
    applicationId: (id) => ({ rooms: { some: { rentalApplications: { some: { id } } } } }),
    visitId: (id) => ({ visits: { some: { id } } }),
    waitlistEntryId: (id) => ({ waitlist: { some: { id } } }),
    invoiceId: (id) => ({
      rooms: { some: { tenancies: { some: { invoices: { some: { id } } } } } },
    }),
    tenancyId: (id) => ({ rooms: { some: { tenancies: { some: { id } } } } }),
    paymentId: (id) => ({
      rooms: {
        some: { tenancies: { some: { invoices: { some: { payments: { some: { id } } } } } } },
      },
    }),
  }

  const presentEntries: { key: (typeof STUDENT_KOS_KEYS)[number]; value: string }[] = []
  if (raw) {
    for (const key of STUDENT_KOS_KEYS) {
      const value = raw[key]
      if (typeof value === 'string' && value.length > 0) {
        presentEntries.push({ key, value })
      }
    }
  }
  if (presentEntries.length === 0) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Permintaan tidak dapat diproses.' })
  }

  for (const entry of presentEntries) {
    const unapproved = await ctx.prisma.kos.findFirst({
      where: { AND: [filters[entry.key](entry.value), notApproved] },
      select: { id: true },
    })
    if (unapproved) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: entry.key === 'roomId' ? 'Kamar tidak ditemukan.' : 'Kos tidak ditemukan.',
      })
    }
  }

  return next()
})

export const STUDENT_KOS_KEYS = [
  'kosId',
  'roomId',
  'applicationId',
  'visitId',
  'waitlistEntryId',
  'invoiceId',
  'tenancyId',
  'paymentId',
] as const

export const OWNER_UNVERIFIED_MESSAGE =
  'Akun pemilik belum terverifikasi. Unggah KTP dan dokumen tanah, lalu tunggu persetujuan tim KoBo sebelum mendaftarkan kos.'

export const ownerOnlyProcedure = authedProcedure.use(async ({ ctx, next }) => {
  const owner = await ctx.prisma.ownerProfile.findUnique({
    where: { userId: ctx.user.id },
    select: { id: true, verificationStatus: true, user: { select: { isDemo: true } } },
  })
  if (!owner) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Fitur ini khusus pemilik kos.' })
  }

  return next({
    ctx: {
      ...ctx,
      ownerProfileId: owner.id,
      isDemo: owner.user.isDemo,
      ownerVerified: owner.verificationStatus === 'DISETUJUI',
    },
  })
})

const kosIdInput = z.object({ kosId: z.string().min(1) })

export const ownerProcedure = authedProcedure.use(async ({ ctx, next, getRawInput }) => {
  const parsed = kosIdInput.safeParse(await getRawInput())
  if (!parsed.success) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'kosId wajib diisi.' })
  }

  const owner = await ctx.prisma.ownerProfile.findUnique({
    where: { userId: ctx.user.id },
    select: { id: true },
  })
  const kos = owner
    ? await ctx.prisma.kos.findUnique({
        where: { id: parsed.data.kosId },
        select: { ownerId: true },
      })
    : null
  if (!owner || !kos || kos.ownerId !== owner.id) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Anda tidak memiliki akses ke kos ini.' })
  }

  return next({ ctx: { ...ctx, ownerProfileId: owner.id } })
})
