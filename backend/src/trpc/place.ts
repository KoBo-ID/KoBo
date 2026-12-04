import { TRPCError } from '@trpc/server'
import { placeReverseInput } from '@kobo/shared/schemas'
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

const previewOf = (ranked: RankedByCategory[]): ReverseResult['places'] =>
  ranked.filter((r) => r.primary.length > 0).map((r) => ({ category: r.category, items: r.primary.slice(0, 2).map((p) => ({ id: p.id, name: p.name, distanceM: p.distanceM })) }))

function clientIp(headers: Headers): string {
  const configured = (process.env.AUTH_IP_HEADERS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
  const names = configured.length > 0 ? configured : process.env.NODE_ENV === 'production' ? ['cf-connecting-ip'] : ['cf-connecting-ip', 'x-forwarded-for']
  for (const name of names) {
    const value = headers.get(name)?.split(',')[0]?.trim()
    if (value) return value.slice(0, 64)
  }
  return 'unknown'
}

export const placeRouter = router({
  search: publicProcedure.input(z.object({ q: z.string().trim().min(2).max(100) })).query(async ({ ctx, input }) => {
    limiterFor(ctx).check(`placesearch:${clientIp(ctx.headers)}`, 30, 60_000, 'Terlalu banyak pencarian lokasi. Tunggu sebentar lalu coba lagi.')
    try {
      return await ctx.geocoder.search(input.q)
    } catch (e) {
      if (e instanceof GeocoderUnavailable) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Pencarian lokasi sedang tidak tersedia. Coba lagi sebentar.' })
      throw e
    }
  }),

  resolveAddress: authedProcedure.input(z.object({ q: z.string().trim().min(5).max(200) })).mutation(async ({ ctx, input }): Promise<ResolvedAddress | null> => {
    limiterFor(ctx).check(`address:${ctx.user.id}`, 20, 60_000, 'Terlalu banyak pencarian alamat. Tunggu sebentar lalu coba lagi.')
    let match: AddressMatch | null
    try {
      match = await ctx.geocoder.resolveAddress(input.q)
    } catch (e) {
      if (e instanceof GeocoderUnavailable) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Pencarian alamat sedang tidak tersedia. Isi kota dan kecamatan secara manual.' })
      throw e
    }
    if (!match) return null
    const region = await regionLookup(ctx.prisma, { lat: match.lat, lng: match.lng })
    const named = match.district.split(',').map((s) => s.trim()).filter(Boolean).at(-1)
    const disagree = !!(region && named && !sameRegionName(named, region.kecamatan.name))
    const weak = !!region && region.confidence !== 'polygon'
    return {
      ...match,
      region,
      needsConfirmation: disagree || weak,
      confirmationNote: disagree
        ? `Titik peta berada di Kecamatan ${region!.kecamatan.name}, bukan ${named}. Periksa titiknya sebelum menyimpan.`
        : weak
          ? `Titik peta berada di dekat batas wilayah; kecamatan terdekat adalah ${region!.kecamatan.name}. Periksa titiknya sebelum menyimpan.`
          : null,
    }
  }),

  reverse: authedProcedure.input(placeReverseInput).mutation(async ({ ctx, input }): Promise<ReverseResult> => {
    limiterFor(ctx).check(`reverse:${ctx.user.id}`, 20, 60_000, 'Terlalu banyak pencarian titik. Tunggu sebentar lalu coba lagi.')
    const point = { lat: input.lat, lng: input.lng }
    const [region, campuses, ranked] = await Promise.all([regionLookup(ctx.prisma, point), nearestCampuses(ctx.prisma, point, 3), placesNear(ctx.prisma, point)])
    return { region, campuses, places: previewOf(ranked) }
  }),
})
