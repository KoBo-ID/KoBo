import { placeReverseInput } from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'

import type { AddressMatch } from '../geocode.ts'
import { GeocoderUnavailable } from '../geocode.ts'
import { nearestCampuses, placesNear } from '../placeCatalog.ts'
import type { CampusNear, RankedByCategory } from '../placeCatalog.ts'
import { limiterFor } from '../rateLimit.ts'
import { regionLookup, sameRegionName } from '../regionLookup.ts'
import type { RegionHit } from '../regionLookup.ts'
import { authedProcedure, publicProcedure, router } from './trpc.ts'

export interface ResolvedAddress extends AddressMatch {
  region: RegionHit | null
  needsConfirmation: boolean
  confirmationNote: string | null
}

export interface ReverseResult {
  region: RegionHit | null
  campuses: CampusNear[]
  places: { category: string; items: { id: string; name: string; distanceM: number }[] }[]
}

const previewOf = (ranked: RankedByCategory[]): ReverseResult['places'] => {
  const nonEmpty = ranked.filter((category) => category.primary.length > 0)
  return nonEmpty.map((category) => {
    const topPlaces = category.primary.slice(0, 2)
    const items = topPlaces.map((place) => ({
      id: place.id,
      name: place.name,
      distanceM: place.distanceM,
    }))
    return {
      category: category.category,
      items,
    }
  })
}

function clientIp(headers: Headers): string {
  const normalizedHeaders = (process.env.AUTH_IP_HEADERS ?? '')
    .split(',')
    .map((header) => header.trim().toLowerCase())
  const configured = normalizedHeaders.filter(Boolean)
  const defaultNames =
    process.env.NODE_ENV === 'production'
      ? ['cf-connecting-ip']
      : ['cf-connecting-ip', 'x-forwarded-for']
  const names = configured.length > 0 ? configured : defaultNames

  for (const name of names) {
    const value = headers.get(name)?.split(',')[0]?.trim()
    if (value) {
      return value.slice(0, 64)
    }
  }

  return 'unknown'
}

export const placeRouter = router({
  search: publicProcedure
    .input(z.object({ q: z.string().trim().min(2).max(100) }))
    .query(async ({ ctx, input }) => {
      limiterFor(ctx).check(
        `placesearch:${clientIp(ctx.headers)}`,
        30,
        60_000,
        'Terlalu banyak pencarian lokasi. Tunggu sebentar lalu coba lagi.',
      )
      try {
        return await ctx.geocoder.search(input.q)
      } catch (error) {
        if (error instanceof GeocoderUnavailable) {
          throw new TRPCError({
            code: 'SERVICE_UNAVAILABLE',
            message: 'Pencarian lokasi sedang tidak tersedia. Coba lagi sebentar.',
          })
        }
        throw error
      }
    }),

  resolveAddress: authedProcedure
    .input(z.object({ q: z.string().trim().min(5).max(200) }))
    .mutation(async ({ ctx, input }): Promise<ResolvedAddress | null> => {
      limiterFor(ctx).check(
        `address:${ctx.user.id}`,
        20,
        60_000,
        'Terlalu banyak pencarian alamat. Tunggu sebentar lalu coba lagi.',
      )
      let match: AddressMatch | null
      try {
        match = await ctx.geocoder.resolveAddress(input.q)
      } catch (error) {
        if (error instanceof GeocoderUnavailable) {
          throw new TRPCError({
            code: 'SERVICE_UNAVAILABLE',
            message:
              'Pencarian alamat sedang tidak tersedia. Isi kota dan kecamatan secara manual.',
          })
        }
        throw error
      }
      if (!match) {
        return null
      }

      const region = await regionLookup(ctx.prisma, { lat: match.lat, lng: match.lng })
      const trimmedParts = match.district.split(',').map((part) => part.trim())
      const named = trimmedParts.filter(Boolean).at(-1)
      const isDisagreeing = Boolean(
        region && named && !sameRegionName(named, region.kecamatan.name),
      )
      const isWeakConfidence = Boolean(region && region.confidence !== 'polygon')
      let confirmationNote: string | null = null
      if (region && isDisagreeing) {
        confirmationNote = `Titik peta berada di Kecamatan ${region.kecamatan.name}, bukan ${named}. Periksa titiknya sebelum menyimpan.`
      } else if (region && isWeakConfidence) {
        confirmationNote = `Titik peta berada di dekat batas wilayah; kecamatan terdekat adalah ${region.kecamatan.name}. Periksa titiknya sebelum menyimpan.`
      }

      return {
        ...match,
        region,
        needsConfirmation: isDisagreeing || isWeakConfidence,
        confirmationNote,
      }
    }),

  reverse: authedProcedure
    .input(placeReverseInput)
    .mutation(async ({ ctx, input }): Promise<ReverseResult> => {
      limiterFor(ctx).check(
        `reverse:${ctx.user.id}`,
        20,
        60_000,
        'Terlalu banyak pencarian titik. Tunggu sebentar lalu coba lagi.',
      )
      const point = { lat: input.lat, lng: input.lng }
      const [region, campuses, ranked] = await Promise.all([
        regionLookup(ctx.prisma, point),
        nearestCampuses(ctx.prisma, point, 3),
        placesNear(ctx.prisma, point),
      ])

      return { region, campuses, places: previewOf(ranked) }
    }),
})
