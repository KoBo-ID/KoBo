import { randomUUID } from 'node:crypto'

import { isStudentVerified, todayWIB } from '@kobo/shared/domain'
import {
  DOCUMENT_IMAGE_CONTENT_TYPES,
  ktmConfirmInput,
  ktmPresignInput,
  sheeridStartInput,
  type DocumentImageContentType,
} from '@kobo/shared/schemas'
import type { StudentVerificationStatus } from '@kobo/shared/types'
import { TRPCError } from '@trpc/server'

import { HOUR, limiterFor } from '../rateLimit.ts'
import { settleSheerId, SHEERID_CONSENT_VERSION } from '../sheerid.ts'
import { hasImageSignature, PRESIGN_EXPIRES_SECONDS } from '../storage.ts'
import {
  countedRejectionWhere,
  getStudentVerificationStatus,
  KTM_MAX_ATTEMPTS,
} from '../studentVerification/verifier.ts'
import { authedProcedure, router, type Context } from './trpc.ts'

const KTM_MAX_BYTES = 3_000_000
const KTM_TYPES = DOCUMENT_IMAGE_CONTENT_TYPES
const KTM_EXT: Record<DocumentImageContentType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/bmp': 'bmp',
}

export interface KtmPresign {
  key: string
  url: string
  headers: Record<string, string>
  expiresInSeconds: number
}

const OUT_OF_ATTEMPTS =
  'Percobaan unggah KTM Anda sudah habis. Gunakan Cara lain (email kampus atau akun kampus) atau hubungi KoBo.'

async function hasTooManyRejections(ctx: Context & { user: { id: string } }): Promise<boolean> {
  const count = await ctx.prisma.studentDocument.count({
    where: countedRejectionWhere(ctx.user.id),
  })
  return count >= KTM_MAX_ATTEMPTS
}

const badRequest = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message })

const providersOf = (ctx: Context): StudentVerificationStatus['providers'] => ({
  ...ctx.auth.campusIdpProviders,
  sheerid: !!ctx.sheerid,
})

export interface SheerIdStart {
  url: string
}

export const studentVerificationRouter = router({
  status: authedProcedure.query(
    ({ ctx }): Promise<StudentVerificationStatus> =>
      getStudentVerificationStatus(ctx.prisma, ctx.user.id, new Date(), providersOf(ctx)),
  ),

  ktmPresign: authedProcedure
    .input(ktmPresignInput)
    .mutation(async ({ ctx, input }): Promise<KtmPresign> => {
      if ((ctx.user as { isDemo?: boolean }).isDemo === true) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Akun demo tidak dapat mengunggah KTM.' })
      }
      limiterFor(ctx).check(
        `ktm-presign:${ctx.user.id}`,
        10,
        HOUR,
        'Terlalu banyak unggahan KTM. Coba lagi dalam satu jam.',
      )

      const user = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: ctx.user.id },
        select: { campusEmailVerifiedAt: true, campusVerifiedUntil: true },
      })
      if (isStudentVerified(user, new Date())) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Status mahasiswa Anda sudah terverifikasi.',
        })
      }
      const pendingDoc = await ctx.prisma.studentDocument.findFirst({
        where: { userId: ctx.user.id, status: 'PENDING', deletedAt: null },
        select: { id: true },
      })
      if (pendingDoc) {
        throw new TRPCError({ code: 'CONFLICT', message: 'KTM Anda sedang ditinjau.' })
      }
      if (await hasTooManyRejections(ctx)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: OUT_OF_ATTEMPTS })
      }

      const key = `private/ktm/${ctx.user.id}/${randomUUID()}.${KTM_EXT[input.contentType]}`
      const signed = await ctx.storage.presignPrivatePut(
        key,
        input.contentType,
        input.contentLength,
      )

      return {
        key,
        url: signed.url,
        headers: signed.headers,
        expiresInSeconds: PRESIGN_EXPIRES_SECONDS,
      }
    }),

  ktmConfirm: authedProcedure
    .input(ktmConfirmInput)
    .mutation(async ({ ctx, input }): Promise<StudentVerificationStatus> => {
      if ((ctx.user as { isDemo?: boolean }).isDemo === true) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Akun demo tidak dapat mengunggah KTM.' })
      }
      const prefix = `private/ktm/${ctx.user.id}/`
      const hasInvalidKey =
        !input.key.startsWith(prefix) ||
        input.key.includes('..') ||
        input.key.slice(prefix.length).includes('/')
      if (hasInvalidKey) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Kunci berkas tidak valid.' })
      }

      const deleteIfUnowned = async () => {
        const existing = await ctx.prisma.studentDocument.findUnique({
          where: { key: input.key },
          select: { id: true },
        })
        if (!existing) {
          await ctx.storage.deletePrivate(input.key)
        }
      }
      const user = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: ctx.user.id },
        select: { campusEmailVerifiedAt: true, campusVerifiedUntil: true },
      })
      if (isStudentVerified(user, new Date())) {
        await deleteIfUnowned()
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Status mahasiswa Anda sudah terverifikasi.',
        })
      }
      if (input.validUntil && input.validUntil < todayWIB(new Date())) {
        await deleteIfUnowned()
        throw badRequest(
          'Masa berlaku KTM sudah lewat. Gunakan KTM yang masih berlaku atau kartu rencana studi semester ini.',
        )
      }
      if (await hasTooManyRejections(ctx)) {
        await deleteIfUnowned()
        throw new TRPCError({ code: 'FORBIDDEN', message: OUT_OF_ATTEMPTS })
      }
      const campus = await ctx.prisma.campus.findUnique({
        where: { id: input.campusId },
        select: { id: true },
      })
      if (!campus) {
        await deleteIfUnowned()
        throw badRequest('Kampus tidak ditemukan.')
      }

      const head = await ctx.storage.headPrivate(input.key)
      if (!head) {
        throw badRequest('Foto KTM belum terunggah. Silakan coba unggah ulang.')
      }
      if (!(KTM_TYPES as readonly string[]).includes(head.contentType)) {
        await ctx.storage.deletePrivate(input.key)
        throw badRequest(
          'Jenis file tidak didukung. Gunakan JPG, PNG, WebP, AVIF, HEIC, atau BMP.',
        )
      }
      if (head.contentLength <= 0 || head.contentLength > KTM_MAX_BYTES) {
        await ctx.storage.deletePrivate(input.key)
        throw badRequest('Ukuran foto melebihi batas 3 MB.')
      }
      const headerBytes = await ctx.storage.peekPrivate(input.key, 16)
      if (!headerBytes || !hasImageSignature(head.contentType, headerBytes)) {
        await ctx.storage.deletePrivate(input.key)
        throw badRequest(
          'Isi file bukan foto yang valid. Gunakan JPG, PNG, WebP, AVIF, HEIC, atau BMP.',
        )
      }

      const now = new Date()
      try {
        await ctx.prisma.studentDocument.create({
          data: {
            userId: ctx.user.id,
            kind: 'KTM',
            status: 'PENDING',
            key: input.key,
            contentType: head.contentType,
            campusId: input.campusId,
            nim: input.nim,
            nameOnCard: input.nameOnCard,
            claimedValidUntil: input.validUntil
              ? new Date(`${input.validUntil}T00:00:00.000Z`)
              : null,
            program: input.program || null,
            consentAt: now,
          },
        })
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') {
          await deleteIfUnowned()
          throw new TRPCError({ code: 'CONFLICT', message: 'KTM Anda sedang ditinjau.' })
        }
        throw error
      }

      return getStudentVerificationStatus(ctx.prisma, ctx.user.id, now, providersOf(ctx))
    }),

  ktmWithdraw: authedProcedure.mutation(async ({ ctx }): Promise<StudentVerificationStatus> => {
    const now = new Date()

    for (let round = 0; round < 3; round++) {
      const docs = await ctx.prisma.studentDocument.findMany({
        where: { userId: ctx.user.id, deletedAt: null },
        select: { id: true, key: true, status: true },
        take: 50,
      })
      if (docs.length === 0) {
        break
      }
      let hasRaced = false
      for (const doc of docs) {
        const updateData =
          doc.status === 'PENDING'
            ? {
                status: 'REJECTED' as const,
                reason: 'Ditarik oleh pengguna',
                decidedAt: now,
                deleteAfter: now,
              }
            : { deleteAfter: now }
        const claim = await ctx.prisma.studentDocument.updateMany({
          where: { id: doc.id, status: doc.status, deletedAt: null },
          data: updateData,
        })
        if (claim.count !== 1) {
          hasRaced = true
          continue
        }
        await ctx.storage.deletePrivate(doc.key)
        await ctx.prisma.studentDocument.update({ where: { id: doc.id }, data: { deletedAt: now } })
      }
      if (!hasRaced) {
        break
      }
    }

    return getStudentVerificationStatus(ctx.prisma, ctx.user.id, now, providersOf(ctx))
  }),

  sheeridStart: authedProcedure
    .input(sheeridStartInput)
    .mutation(async ({ ctx, input }): Promise<SheerIdStart> => {
      if (!ctx.sheerid) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Verifikasi SheerID tidak aktif.' })
      }
      if ((ctx.user as { isDemo?: boolean }).isDemo === true) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Akun demo tidak dapat memakai SheerID.',
        })
      }
      limiterFor(ctx).check(
        `sheerid-start:${ctx.user.id}`,
        5,
        HOUR,
        'Terlalu banyak percobaan SheerID. Coba lagi dalam satu jam.',
      )

      const user = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: ctx.user.id },
        select: { campusEmailVerifiedAt: true, campusVerifiedUntil: true },
      })
      if (isStudentVerified(user, new Date())) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Status mahasiswa Anda sudah terverifikasi.',
        })
      }
      const campus = await ctx.prisma.campus.findUnique({
        where: { id: input.campusId },
        select: { id: true },
      })
      if (!campus) {
        throw badRequest('Kampus tidak ditemukan.')
      }

      let verificationId: string
      try {
        verificationId = (await ctx.sheerid.client.createVerification()).verificationId
      } catch {
        throw new TRPCError({
          code: 'BAD_GATEWAY',
          message: 'SheerID sedang tidak dapat dihubungi. Coba lagi nanti.',
        })
      }
      await ctx.prisma.sheerIdVerification.create({
        data: {
          userId: ctx.user.id,
          verificationId,
          campusId: campus.id,
          consentVersion: SHEERID_CONSENT_VERSION,
          consentAt: new Date(),
        },
      })

      return { url: ctx.sheerid.client.formUrl(verificationId) }
    }),

  sheeridRefresh: authedProcedure.mutation(async ({ ctx }): Promise<StudentVerificationStatus> => {
    if (!ctx.sheerid) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Verifikasi SheerID tidak aktif.' })
    }
    limiterFor(ctx).check(
      `sheerid-refresh:${ctx.user.id}`,
      30,
      HOUR,
      'Terlalu sering memeriksa status. Coba lagi nanti.',
    )

    const open = await ctx.prisma.sheerIdVerification.findFirst({
      where: { userId: ctx.user.id, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
      select: { verificationId: true },
    })
    if (open) {
      try {
        await settleSheerId(ctx.prisma, ctx.sheerid.client, open.verificationId)
      } catch {
        throw new TRPCError({
          code: 'BAD_GATEWAY',
          message: 'SheerID sedang tidak dapat dihubungi. Coba lagi nanti.',
        })
      }
    }

    return getStudentVerificationStatus(ctx.prisma, ctx.user.id, new Date(), providersOf(ctx))
  }),
})
