import { haversineMeters } from '@kobo/shared/domain'
import { isPhoneLike, isUrlLike, placeCategory } from '@kobo/shared/places'
import { ownerPlaceAddInput, ownerPlaceKosInput, ownerPlaceRefInput } from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'

import { attachPlaces, loadNearby } from '../placeCatalog.ts'
import { DAY, limiterFor } from '../rateLimit.ts'
import { ownerProcedure, router } from './trpc.ts'

const OWNER_PLACE_MAX_METERS = 3000
export const MAX_OWNER_PLACES = 30
export const REFRESH_PER_DAY = 5

export interface OwnerPlaceRow {
  id: string
  name: string
  category: string
  categoryLabel: string
  distanceM: number | null
  origin: 'catalogue' | 'owner'
  hidden: boolean
  status: string | null
  sourceLabel: string
}

const NO_CONTACT = 'Nama atau catatan tidak boleh memuat nomor telepon atau tautan.'

export const ownerPlacesRouter = router({
  list: ownerProcedure
    .input(ownerPlaceKosInput)
    .query(async ({ ctx, input }): Promise<OwnerPlaceRow[]> => {
      const [snap, owned] = await Promise.all([
        ctx.prisma.kosPlace.findMany({
          where: { kosId: input.kosId },
          orderBy: [{ category: 'asc' }, { rank: 'asc' }],
        }),
        ctx.prisma.ownerPlace.findMany({
          where: { kosId: input.kosId },
          orderBy: { createdAt: 'desc' },
        }),
      ])
      const snapPlaceIds = snap.map((row) => row.placeId)
      const catalog = await ctx.prisma.placeCatalog.findMany({
        where: { id: { in: snapPlaceIds } },
        select: { id: true, name: true },
      })
      const campuses = await ctx.prisma.campus.findMany({
        where: { id: { in: snapPlaceIds } },
        select: { id: true, name: true },
      })
      const names = new Map<string, string>([
        ...catalog.map((item) => [item.id, item.name] as const),
        ...campuses.map((campus) => [campus.id, campus.name] as const),
        ...owned.map((place) => [place.id, place.name] as const),
      ])
      const label = (category: string) => placeCategory(category)?.label ?? category
      const rows: OwnerPlaceRow[] = []
      for (const row of snap) {
        const name = names.get(row.placeId)
        if (name === undefined) {
          continue
        }
        rows.push({
          id: row.placeId,
          name,
          category: row.category,
          categoryLabel: label(row.category),
          distanceM: row.distanceM,
          origin: row.addedByOwner ? 'owner' : 'catalogue',
          hidden: row.hiddenByOwner,
          status: row.addedByOwner ? 'approved' : null,
          sourceLabel: row.sourceLabel,
        })
      }
      const shown = new Set(rows.map((row) => row.id))
      const unshownOwned = owned.filter((item) => !shown.has(item.id))
      for (const place of unshownOwned) {
        rows.push({
          id: place.id,
          name: place.name,
          category: place.category,
          categoryLabel: label(place.category),
          distanceM: null,
          origin: 'owner',
          hidden: false,
          status: place.status,
          sourceLabel: 'Pemilik kos',
        })
      }

      return rows
    }),

  hide: ownerProcedure
    .input(ownerPlaceRefInput)
    .mutation(async ({ ctx, input }): Promise<{ ok: true }> => {
      await ctx.prisma.$transaction([
        ctx.prisma.placeOverlay.upsert({
          where: {
            kosId_placeId_override: {
              kosId: input.kosId,
              placeId: input.placeId,
              override: 'hide',
            },
          },
          create: { kosId: input.kosId, placeId: input.placeId, override: 'hide' },
          update: {},
        }),
        ctx.prisma.kosPlace.updateMany({
          where: { kosId: input.kosId, placeId: input.placeId },
          data: { hiddenByOwner: true },
        }),
      ])
      return { ok: true }
    }),

  unhide: ownerProcedure
    .input(ownerPlaceRefInput)
    .mutation(async ({ ctx, input }): Promise<{ ok: true }> => {
      await ctx.prisma.$transaction([
        ctx.prisma.placeOverlay.deleteMany({
          where: { kosId: input.kosId, placeId: input.placeId, override: 'hide' },
        }),
        ctx.prisma.kosPlace.updateMany({
          where: { kosId: input.kosId, placeId: input.placeId },
          data: { hiddenByOwner: false },
        }),
      ])
      return { ok: true }
    }),

  add: ownerProcedure
    .input(ownerPlaceAddInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string; status: 'pending' }> => {
      const hasNameContact = isPhoneLike(input.name) || isUrlLike(input.name)
      const hasNoteContact = Boolean(
        input.note && (isPhoneLike(input.note) || isUrlLike(input.note)),
      )
      if (hasNameContact || hasNoteContact) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: NO_CONTACT })
      }

      const kos = await ctx.prisma.kos.findUniqueOrThrow({
        where: { id: input.kosId },
        select: { lat: true, lng: true },
      })
      if (haversineMeters(kos, { lat: input.lat, lng: input.lng }) > OWNER_PLACE_MAX_METERS) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Tempat harus berada maksimal ${OWNER_PLACE_MAX_METERS / 1000} km dari kos.`,
        })
      }
      const currentCount = await ctx.prisma.ownerPlace.count({ where: { kosId: input.kosId } })
      if (currentCount >= MAX_OWNER_PLACES) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: `Maksimal ${MAX_OWNER_PLACES} tempat tambahan per kos.`,
        })
      }

      limiterFor(ctx).check(
        `owner-place:${ctx.user.id}`,
        30,
        DAY,
        'Terlalu banyak tempat ditambahkan hari ini. Coba lagi besok.',
      )
      const row = await ctx.prisma.ownerPlace.create({
        data: {
          kosId: input.kosId,
          name: input.name,
          category: input.category,
          lat: input.lat,
          lng: input.lng,
          note: input.note ?? null,
        },
        select: { id: true },
      })

      return { id: row.id, status: 'pending' }
    }),

  remove: ownerProcedure
    .input(ownerPlaceRefInput)
    .mutation(async ({ ctx, input }): Promise<{ ok: true }> => {
      const deletedCount = await ctx.prisma.$transaction(async (tx) => {
        const gone = await tx.ownerPlace.deleteMany({
          where: { id: input.placeId, kosId: input.kosId },
        })
        if (gone.count > 0) {
          await tx.kosPlace.deleteMany({ where: { kosId: input.kosId, placeId: input.placeId } })
        }
        return gone.count
      })
      if (deletedCount === 0) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Tempat tidak ditemukan di kos ini.' })
      }

      return { ok: true }
    }),

  refresh: ownerProcedure
    .input(ownerPlaceKosInput)
    .mutation(async ({ ctx, input }): Promise<{ catalogVersion: string; rows: number }> => {
      limiterFor(ctx).check(
        `owner-place-refresh:${input.kosId}`,
        REFRESH_PER_DAY,
        DAY,
        `Pembaruan sekitar kos dibatasi ${REFRESH_PER_DAY} kali per hari.`,
      )
      return ctx.prisma.$transaction((tx) => attachPlaces(tx, input.kosId))
    }),

  preview: ownerProcedure
    .input(ownerPlaceKosInput)
    .query(({ ctx, input }) => loadNearby(ctx.prisma, input.kosId)),
})
