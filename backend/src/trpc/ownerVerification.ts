import { randomUUID } from 'node:crypto'

import {
  ownerDocPresignInput,
  ownerDocSubmitInput,
  type OwnerDocKind,
} from '@kobo/shared/schemas'
import type { OwnerDocPresign, OwnerVerificationState } from '@kobo/shared/types'
import { TRPCError } from '@trpc/server'

import type { PrismaClient } from '../db/client.ts'
import {
  hasOwnerDocSignature,
  isOwnKey,
  OWNER_DOC_MAX_BYTES,
  OWNER_DOC_TYPES,
  OWNER_KEY_PREFIX,
  OWNER_MAX_ATTEMPTS,
  ownerDocsProblem,
} from '../ownerVerification/documents.ts'
import { HOUR, limiterFor } from '../rateLimit.ts'
import { PRESIGN_EXPIRES_SECONDS } from '../storage.ts'
import { ownerOnlyProcedure, router } from './trpc.ts'

const badRequest = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message })

async function stateOf(prisma: PrismaClient, userId: string): Promise<OwnerVerificationState> {
  const profile = await prisma.ownerProfile.findUniqueOrThrow({
    where: { userId },
    select: {
      verificationStatus: true,
      verificationReason: true,
      verificationAttempts: true,
      ownershipType: true,
    },
  })
  const rows = await prisma.ownerDocument.findMany({
    where: { userId, deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: { kind: true, status: true, createdAt: true },
  })
  const latest = new Map<OwnerDocKind, (typeof rows)[number]>()
  for (const row of rows) {
    latest.set(row.kind, row)
  }
  const ownershipType =
    profile.ownershipType === 'PENGELOLA_KUASA' || profile.ownershipType === 'LAINNYA'
      ? profile.ownershipType
      : 'PEMILIK'
  const documents = [...latest.values()].map((row) => ({
    kind: row.kind,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  }))

  return {
    status: profile.verificationStatus,
    ownershipType,
    reason: profile.verificationStatus === 'DITOLAK' ? profile.verificationReason : null,
    attemptsLeft: Math.max(0, OWNER_MAX_ATTEMPTS - profile.verificationAttempts),
    slaText: 'Pemeriksaan maks. 2×24 jam kerja',
    documents,
  }
}

export const ownerVerificationRouter = router({
  status: ownerOnlyProcedure.query(
    ({ ctx }): Promise<OwnerVerificationState> => stateOf(ctx.prisma, ctx.user.id),
  ),

  presign: ownerOnlyProcedure
    .input(ownerDocPresignInput)
    .mutation(async ({ ctx, input }): Promise<OwnerDocPresign> => {
      limiterFor(ctx).check(
        `owner-doc-presign:${ctx.user.id}`,
        30,
        HOUR,
        'Terlalu banyak unggahan dokumen. Coba lagi dalam satu jam.',
      )
      const profile = await ctx.prisma.ownerProfile.findUniqueOrThrow({
        where: { userId: ctx.user.id },
        select: { verificationStatus: true },
      })
      if (profile.verificationStatus === 'MENUNGGU') {
        throw new TRPCError({ code: 'CONFLICT', message: 'Dokumen Anda sedang ditinjau.' })
      }
      if (profile.verificationStatus === 'DISETUJUI') {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Akun pemilik Anda sudah terverifikasi.',
        })
      }

      const key = `${OWNER_KEY_PREFIX(ctx.user.id)}${randomUUID()}`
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

  submit: ownerOnlyProcedure
    .input(ownerDocSubmitInput)
    .mutation(async ({ ctx, input }): Promise<OwnerVerificationState> => {
      const userId = ctx.user.id
      const docs = input.documents
      const hasDuplicateKey = new Set(docs.map((doc) => doc.key)).size !== docs.length
      const hasDuplicateKind = new Set(docs.map((doc) => doc.kind)).size !== docs.length
      if (hasDuplicateKey || hasDuplicateKind) {
        throw badRequest('Setiap jenis dokumen hanya boleh dikirim sekali.')
      }
      if (docs.some((doc) => !isOwnKey(userId, doc.key))) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Kunci berkas tidak valid.' })
      }

      const profile = await ctx.prisma.ownerProfile.findUniqueOrThrow({
        where: { userId },
        select: { verificationStatus: true, verificationAttempts: true, ownershipType: true },
      })
      if (profile.verificationStatus === 'MENUNGGU') {
        throw new TRPCError({ code: 'CONFLICT', message: 'Dokumen Anda sedang ditinjau.' })
      }
      if (profile.verificationStatus === 'DISETUJUI') {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Akun pemilik Anda sudah terverifikasi.',
        })
      }
      if (profile.verificationAttempts >= OWNER_MAX_ATTEMPTS) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Batas pengiriman dokumen sudah tercapai. Hubungi tim KoBo untuk bantuan.',
        })
      }

      const kept = await ctx.prisma.ownerDocument.findMany({
        where: { userId, status: 'APPROVED', deletedAt: null },
        select: { kind: true },
      })
      const keptKinds = new Set(kept.map((item) => item.kind))
      if (docs.some((doc) => keptKinds.has(doc.kind))) {
        throw badRequest('Dokumen yang sudah disetujui tidak perlu dikirim ulang.')
      }
      const submittedKinds = new Set<OwnerDocKind>([...keptKinds, ...docs.map((doc) => doc.kind)])
      const problem = ownerDocsProblem(profile.ownershipType, submittedKinds)
      if (problem) {
        throw badRequest(problem)
      }

      const heads: { kind: OwnerDocKind; key: string; contentType: string }[] = []
      for (const doc of docs) {
        const owned = await ctx.prisma.ownerDocument.findUnique({
          where: { key: doc.key },
          select: { id: true },
        })
        if (owned) {
          throw new TRPCError({ code: 'FORBIDDEN', message: 'Kunci berkas tidak valid.' })
        }
        const head = await ctx.storage.headPrivate(doc.key)
        if (!head) {
          throw badRequest('Dokumen belum terunggah. Silakan coba unggah ulang.')
        }
        const reject = async (message: string) => {
          await ctx.storage.deletePrivate(doc.key)
          return badRequest(message)
        }
        if (!(OWNER_DOC_TYPES as readonly string[]).includes(head.contentType)) {
          throw await reject(
            'Jenis file tidak didukung. Gunakan gambar (JPG, PNG, WebP, HEIC) atau PDF.',
          )
        }
        if (head.contentLength <= 0 || head.contentLength > OWNER_DOC_MAX_BYTES) {
          throw await reject('Ukuran dokumen melebihi batas 10 MB.')
        }
        const headerBytes = await ctx.storage.peekPrivate(doc.key, 16)
        if (!headerBytes || !hasOwnerDocSignature(head.contentType, headerBytes)) {
          throw await reject('Isi file bukan gambar atau PDF yang valid.')
        }
        heads.push({ kind: doc.kind, key: doc.key, contentType: head.contentType })
      }

      const now = new Date()
      try {
        await ctx.prisma.$transaction(async (tx) => {
          const claim = await tx.ownerProfile.updateMany({
            where: {
              userId,
              verificationStatus: { in: ['BELUM_KIRIM', 'DITOLAK'] },
              verificationAttempts: { lt: OWNER_MAX_ATTEMPTS },
            },
            data: {
              verificationStatus: 'MENUNGGU',
              verificationReason: null,
              verificationAttempts: { increment: 1 },
            },
          })
          if (claim.count !== 1) {
            throw new TRPCError({
              code: 'CONFLICT',
              message: 'Dokumen Anda sedang ditinjau atau batas pengiriman sudah tercapai.',
            })
          }
          await tx.ownerDocument.createMany({
            data: heads.map((head) => ({
              userId,
              kind: head.kind,
              key: head.key,
              contentType: head.contentType,
              status: 'PENDING' as const,
              consentAt: now,
            })),
          })
        })
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') {
          throw new TRPCError({ code: 'CONFLICT', message: 'Dokumen ini sudah pernah dikirim.' })
        }
        throw error
      }

      return stateOf(ctx.prisma, userId)
    }),
})
