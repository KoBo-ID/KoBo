import { randomUUID } from 'node:crypto'

import {
  IMAGE_CONTENT_TYPES,
  IMAGE_MAX_BYTES,
  IMAGE_MAX_PER_KOS,
  imageConfirmInput,
  imageDeleteInput,
  imagePresignInput,
  imageReorderInput,
} from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'

import { Prisma } from '../generated/prisma/client.ts'
import { HOUR, limiterFor } from '../rateLimit.ts'
import { hasImageSignature, PRESIGN_EXPIRES_SECONDS } from '../storage.ts'
import { lockKos } from '../waitlist.ts'
import { ownerProcedure, router } from './trpc.ts'

const IMAGE_KEY_PATTERN = /^kos\/[^/]+\/[0-9a-f-]{36}-\d{3,4}\.webp$/

export interface ImagePresign {
  key: string
  url: string
  headers: Record<string, string>
  expiresInSeconds: number
}

export interface OwnerImage {
  id: string
  url: string
  order: number
  width: number | null
  height: number | null
}

const badRequest = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message })

export const ownerImageRouter = router({
  presign: ownerProcedure
    .input(imagePresignInput)
    .mutation(async ({ ctx, input }): Promise<ImagePresign> => {
      limiterFor(ctx).check(
        `presign:${ctx.user.id}`,
        60,
        HOUR,
        'Terlalu banyak unggahan foto. Coba lagi dalam satu jam.',
      )
      const key = `kos/${input.kosId}/${input.baseId ?? randomUUID()}-${input.width}.webp`
      const signed = await ctx.storage.presignPut(key, input.contentType, input.contentLength)

      return {
        key,
        url: signed.url,
        headers: signed.headers,
        expiresInSeconds: PRESIGN_EXPIRES_SECONDS,
      }
    }),

  confirm: ownerProcedure
    .input(imageConfirmInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      const hasValidKey =
        IMAGE_KEY_PATTERN.test(input.key) && input.key.startsWith(`kos/${input.kosId}/`)
      if (!hasValidKey) {
        throw badRequest('Kunci foto tidak valid.')
      }

      const existing = await ctx.prisma.kosImage.findFirst({
        where: { key: input.key },
        select: { id: true },
      })
      if (existing) {
        return existing
      }

      const head = await ctx.storage.head(input.key)
      if (!head) {
        throw badRequest('Foto belum terunggah. Silakan coba unggah ulang.')
      }
      if (!(IMAGE_CONTENT_TYPES as readonly string[]).includes(head.contentType)) {
        await ctx.storage.delete(input.key)
        throw badRequest('Jenis file foto tidak didukung. Gunakan WebP atau JPEG.')
      }
      if (head.contentLength <= 0 || head.contentLength > IMAGE_MAX_BYTES) {
        await ctx.storage.delete(input.key)
        throw badRequest('Ukuran foto melebihi batas 2 MB.')
      }
      const headerBytes = await ctx.storage.peek(input.key, 16)
      if (!headerBytes || !hasImageSignature(head.contentType, headerBytes)) {
        await ctx.storage.delete(input.key)
        throw badRequest('Isi file bukan foto yang valid. Gunakan WebP atau JPEG.')
      }

      const created = await ctx.prisma.$transaction(async (tx) => {
        await lockKos(tx, input.kosId)
        const duplicate = await tx.kosImage.findFirst({
          where: { key: input.key },
          select: { id: true },
        })
        if (duplicate) {
          return { id: duplicate.id, isFull: false }
        }
        const imageCount = await tx.kosImage.count({ where: { kosId: input.kosId } })
        if (imageCount >= IMAGE_MAX_PER_KOS) {
          return { id: null, isFull: true }
        }
        const row = await tx.kosImage.create({
          data: {
            kosId: input.kosId,
            key: input.key,
            order: input.order,
            width: input.width,
            height: input.height,
          },
          select: { id: true },
        })
        return { id: row.id, isFull: false }
      })
      if (created.isFull || !created.id) {
        await ctx.storage.delete(input.key)
        throw badRequest(`Satu kos maksimal ${IMAGE_MAX_PER_KOS} foto.`)
      }

      return { id: created.id }
    }),

  delete: ownerProcedure
    .input(imageDeleteInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      const image = await ctx.prisma.kosImage.findFirst({
        where: { id: input.imageId, kosId: input.kosId },
        select: { id: true, key: true },
      })
      if (!image) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Foto tidak ditemukan.' })
      }

      await ctx.prisma.kosImage.delete({ where: { id: image.id } })
      if (image.key) {
        const stem = image.key.replace(/-\d+\.webp$/, '')
        const variantKeys = [image.key, `${stem}-800.webp`, `${stem}-1600.webp`]
        await Promise.all(
          variantKeys.map((imageKey) => ctx.storage.delete(imageKey).catch(() => undefined)),
        )
      }

      return { id: image.id }
    }),

  reorder: ownerProcedure
    .input(imageReorderInput)
    .mutation(async ({ ctx, input }): Promise<{ count: number }> => {
      const rows = await ctx.prisma.kosImage.findMany({
        where: { kosId: input.kosId },
        select: { id: true },
        take: 200,
      })
      const known = new Set(rows.map((row) => row.id))
      const hasDuplicateIds = new Set(input.imageIds).size !== input.imageIds.length
      const hasUnknownId = input.imageIds.some((id) => !known.has(id))
      if (hasDuplicateIds || hasUnknownId) {
        throw badRequest('Daftar foto tidak valid.')
      }

      if (input.imageIds.length > 0) {
        const orderTuples = input.imageIds.map((id, order) => Prisma.sql`(${id}, ${order}::int)`)
        const values = Prisma.join(orderTuples)
        await ctx.prisma.$executeRaw`UPDATE "KosImage" AS k SET "order" = v.ord FROM (VALUES ${values}) AS v(id, ord) WHERE k.id = v.id AND k."kosId" = ${input.kosId}`
      }

      return { count: input.imageIds.length }
    }),
})
