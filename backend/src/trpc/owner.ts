import { randomUUID } from 'node:crypto'

import { todayWIB } from '@kobo/shared/domain'
import { amenityArrays, itemsFromArrays } from '@kobo/shared/facilities'
import type { FacilityItem } from '@kobo/shared/facilities'
import {
  idInput,
  kosCreateInput,
  kosIdOnly,
  kosUpdateInput,
  MAX_KOS_PER_OWNER,
  MAX_ROOMS_PER_KOS,
  ownerRegisterInput,
  roomCreateInput,
  roomDeleteInput,
  roomUpdateInput,
  rulesSetInput,
  tenancyEndInput,
  tenancyEndPreviewInput,
} from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'

import type { PrismaClient } from '../db/client.ts'
import { Prisma } from '../generated/prisma/client.ts'
import { isAutoApproved } from '../ownerApproval.ts'
import { loadBoardRooms, loadBoardSummary } from '../ownerBoard.ts'
import type { BoardRoom, BoardSummary } from '../ownerBoard.ts'
import {
  attachPlaces,
  NEAREST_CAMPUS_MAX_METERS,
  nearestCampuses,
  stampKosRegion,
} from '../placeCatalog.ts'
import { DAY, HOUR, limiterFor } from '../rateLimit.ts'
import type { Storage } from '../storage.ts'
import { advanceWaitlist, liveOffer, lockKos } from '../waitlist.ts'
import type { KosCard, OwnerPublic } from './kos.ts'
import { queryCards } from './kosQueries.ts'
import { ownerImageRouter } from './ownerImages.ts'
import type { OwnerImage } from './ownerImages.ts'
import { ownerPlacesRouter } from './ownerPlaces.ts'
import { ownerTenantRouter } from './ownerTenant.ts'
import {
  authedProcedure,
  OWNER_UNVERIFIED_MESSAGE,
  ownerOnlyProcedure,
  ownerProcedure,
  publicProcedure,
  router,
} from './trpc.ts'
import { ownerVisitRouter, ownerVisits } from './visit.ts'
import { ownerWaitlistEntries, ownerWaitlistRouter } from './waitlist.ts'

export type { BoardRoom, BoardSummary, FormerTenantArrear } from '../ownerBoard.ts'
export type { ImagePresign, OwnerImage } from './ownerImages.ts'

export interface TenancyEndPreview {
  arrears: { invoiceId: string; periodStart: string; dueDate: string; amount: number }[]
  arrearsTotal: number
  futureUnpaidCount: number
}

export interface OwnerReview {
  id: string
  rating: number
  subRatings: {
    cleanliness: number | null
    wifi: number | null
    owner: number | null
    quietness: number | null
  }
  comment: string
  createdAt: string
  authorName: string
  authorCampus: string | null
  authorAvatar: string | null
  verified: boolean
  ownerReply: { text: string; at: string | null } | null
}

export { NEAREST_CAMPUS_MAX_METERS }

export interface OwnerPublicProfile {
  owner: OwnerPublic
  kos: KosCard[]
}

export interface OwnerKos {
  id: string
  slug: string
  name: string
  gender: 'CAMPUR' | 'PUTRA' | 'PUTRI'
  address: string
  district: string
  city: string
  lat: number
  lng: number
  electricityType: 'INCLUDED' | 'TOKEN'
  privateAmenities: string[]
  sharedAmenities: string[]
  studentDiscountAmount: number
  floors: number | null
  yearBuilt: number | null
  buildingAreaM2: number | null
  facilities: FacilityItem[]
  image: string | null
  nearestCampus: { id: string; shortName: string; meters: number | null } | null
  totalRooms: number
  occupiedRooms: number
  rooms: BoardRoom[]
}

export interface OwnerBoard {
  rooms: BoardRoom[]
  summary: BoardSummary
}

const ROOM_TAKEN = 'Nomor kamar ini sudah dipakai di kos ini.'
const PER_PERSON_NEEDS_SHARED =
  'Harga per orang hanya untuk kamar yang bisa dihuni 2 orang atau lebih. Naikkan kapasitas kamar atau kosongkan harga per orang.'
const OFFER_ACTIVE = 'Masih ada penawaran daftar tunggu aktif.'

const live = (now: Date): Prisma.TenancyWhereInput => ({
  OR: [{ status: 'ACTIVE' }, { status: 'PENDING', expiresAt: { gt: now } }],
})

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

function requireImageUrl(
  image: { url: string | null; key: string | null },
  storage: Storage,
): string {
  if (image.url) {
    return image.url
  }
  if (!image.key) {
    throw new Error('KosImage must have either url or key')
  }

  return storage.publicUrl(image.key)
}

function isUniqueViolation(error: unknown): boolean {
  const failure = error as { code?: string; message?: string; meta?: unknown } | null
  if (!failure) {
    return false
  }
  const details = `${failure.message ?? ''} ${JSON.stringify(failure.meta ?? {})}`

  return failure.code === 'P2002' || details.includes('23505')
}

async function nearestCampus(
  prisma: PrismaClient,
  lat: number,
  lng: number,
): Promise<{ nearestCampusId: string | null; nearestCampusMeters: number | null }> {
  const [best] = await nearestCampuses(prisma, { lat, lng }, 1, NEAREST_CAMPUS_MAX_METERS)
  return best
    ? { nearestCampusId: best.id, nearestCampusMeters: best.meters }
    : { nearestCampusId: null, nearestCampusMeters: null }
}

async function locate(
  prisma: PrismaClient,
  kosId: string,
  lat: number,
  lng: number,
): Promise<void> {
  try {
    await stampKosRegion(prisma, kosId, { lat, lng })
    await prisma.$transaction((tx) => attachPlaces(tx, kosId))
  } catch (error) {
    const detail = error instanceof Error ? error.message : error
    console.error(`[catalog] locate failed for kos ${kosId}:`, detail)
  }
}

const slugify = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'kos'

function assertOccupancy(maxOccupants: number, pricePerPerson: number | null | undefined): void {
  if (pricePerPerson != null && maxOccupants < 2) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: PER_PERSON_NEEDS_SHARED })
  }
}

export const ownerRouter = router({
  becomeOwner: authedProcedure
    .input(ownerRegisterInput)
    .mutation(async ({ ctx, input }): Promise<{ ownerProfileId: string; approved: boolean }> => {
      const user = await ctx.prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: {
          isDemo: true,
          emailVerified: true,
          email: true,
          ownerProfile: { select: { id: true, verificationStatus: true } },
        },
      })
      if (!user) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Silakan masuk terlebih dahulu.' })
      }
      if (user.isDemo) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Akun ini bersifat hanya-baca dan tidak dapat didaftarkan sebagai pemilik.',
        })
      }
      if (user.ownerProfile) {
        return {
          ownerProfileId: user.ownerProfile.id,
          approved: user.ownerProfile.verificationStatus === 'DISETUJUI',
        }
      }
      if (!user.emailVerified) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Verifikasi email Anda terlebih dahulu sebelum mendaftar sebagai pemilik.',
        })
      }

      limiterFor(ctx).check(
        `become-owner:${ctx.user.id}`,
        3,
        HOUR,
        'Terlalu banyak percobaan mendaftar sebagai pemilik. Coba lagi dalam satu jam.',
      )
      const isApproved = isAutoApproved(user.email)
      const profile = await ctx.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: ctx.user.id }, data: { phone: input.phone } })
        const declared = input.ownershipType
          ? { ownershipType: input.ownershipType, ownershipDeclaredAt: new Date() }
          : {}
        return tx.ownerProfile.upsert({
          where: { userId: ctx.user.id },
          update: {},
          create: {
            userId: ctx.user.id,
            ...declared,
            verificationStatus: isApproved ? 'DISETUJUI' : 'BELUM_KIRIM',
            ...(isApproved ? { approvedAt: new Date() } : {}),
          },
          select: { id: true },
        })
      })

      return { ownerProfileId: profile.id, approved: isApproved }
    }),

  publicProfile: publicProcedure
    .input(idInput)
    .query(async ({ ctx, input }): Promise<OwnerPublicProfile> => {
      const owner = await ctx.prisma.ownerProfile.findUnique({
        where: { id: input.id },
        include: { user: true },
      })
      if (owner && owner.verificationStatus !== 'DISETUJUI') {
        const session = await ctx.getSession()
        if (session?.user.id !== owner.userId) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Pemilik tidak ditemukan.' })
        }
      }
      if (!owner) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Pemilik tidak ditemukan.' })
      }

      const kos = await queryCards(ctx.prisma, {
        mediaBase: ctx.storage.publicUrl(''),
        where: Prisma.sql`k."ownerId" = ${owner.id}`,
        limit: 200,
        viewerOwnerId: owner.id,
      })

      return {
        owner: {
          id: owner.id,
          name: owner.user.name,
          avatar: owner.user.image,
          phone: owner.user.phone,
          bio: owner.bio,
          verified: owner.verificationStatus === 'DISETUJUI',
          responseRate: owner.responseRate,
          memberSince: owner.memberSince.toISOString(),
          totalProperties: kos.length,
        },
        kos,
      }
    }),

  myKos: ownerOnlyProcedure.query(async ({ ctx }): Promise<OwnerKos[]> => {
    const kos = await ctx.prisma.kos.findMany({
      where: { ownerId: ctx.ownerProfileId, archivedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        images: { orderBy: { order: 'asc' }, take: 1 },
        nearestCampus: { select: { id: true, shortName: true } },
      },
    })
    const kosIds = kos.map((kosItem) => kosItem.id)
    const boards = await loadBoardRooms(ctx.prisma, kosIds)

    return kos.map((kosItem): OwnerKos => {
      const rooms = boards.get(kosItem.id) ?? []
      const firstImage = kosItem.images[0]
      const fallbackFacilities = itemsFromArrays(
        kosItem.privateAmenities,
        kosItem.sharedAmenities,
      )
      return {
        id: kosItem.id,
        slug: kosItem.slug,
        name: kosItem.name,
        gender: kosItem.gender,
        address: kosItem.address,
        district: kosItem.district,
        city: kosItem.city,
        lat: kosItem.lat,
        lng: kosItem.lng,
        electricityType: kosItem.electricityType,
        privateAmenities: kosItem.privateAmenities,
        sharedAmenities: kosItem.sharedAmenities,
        studentDiscountAmount: kosItem.studentDiscountAmount,
        floors: kosItem.floors,
        yearBuilt: kosItem.yearBuilt,
        buildingAreaM2: kosItem.buildingAreaM2,
        facilities: (kosItem.facilities as FacilityItem[] | null) ?? fallbackFacilities,
        image: resolveImageUrl(firstImage, ctx.storage),
        nearestCampus: kosItem.nearestCampus
          ? { ...kosItem.nearestCampus, meters: kosItem.nearestCampusMeters }
          : null,
        totalRooms: rooms.length,
        occupiedRooms: rooms.filter((room) => room.status !== 'vacant').length,
        rooms,
      }
    })
  }),

  board: ownerProcedure.input(kosIdOnly).query(async ({ ctx, input }): Promise<OwnerBoard> => {
    const now = new Date()
    const rooms = (await loadBoardRooms(ctx.prisma, [input.kosId], now)).get(input.kosId) ?? []
    return { rooms, summary: await loadBoardSummary(ctx.prisma, input.kosId, rooms, now) }
  }),

  reviews: ownerProcedure
    .input(kosIdOnly)
    .query(async ({ ctx, input }): Promise<OwnerReview[]> => {
      const rows = await ctx.prisma.review.findMany({
        where: { tenancy: { room: { kosId: input.kosId } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        include: {
          tenancy: { select: { user: { select: { name: true, campus: true, image: true } } } },
        },
      })
      return rows.map((review) => ({
        id: review.id,
        rating: review.rating,
        subRatings: {
          cleanliness: review.cleanliness,
          wifi: review.wifi,
          owner: review.ownerRating,
          quietness: review.quietness,
        },
        comment: review.comment,
        createdAt: review.createdAt.toISOString(),
        authorName: review.tenancy.user.name,
        authorCampus: review.tenancy.user.campus,
        authorAvatar: review.tenancy.user.image,
        verified: review.verifiedStudent,
        ownerReply: review.ownerReply
          ? { text: review.ownerReply, at: review.ownerReplyAt?.toISOString() ?? null }
          : null,
      }))
    }),

  images: ownerProcedure
    .input(kosIdOnly)
    .query(async ({ ctx, input }): Promise<OwnerImage[]> => {
      const rows = await ctx.prisma.kosImage.findMany({
        where: { kosId: input.kosId },
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
      })
      return rows.map((image) => ({
        id: image.id,
        url: requireImageUrl(image, ctx.storage),
        order: image.order,
        width: image.width,
        height: image.height,
      }))
    }),

  image: ownerImageRouter,

  visits: ownerVisits,

  visit: ownerVisitRouter,

  waitlistEntries: ownerWaitlistEntries,

  waitlist: ownerWaitlistRouter,

  places: ownerPlacesRouter,

  tenant: ownerTenantRouter,

  kos: router({
    create: ownerOnlyProcedure
      .input(kosCreateInput)
      .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
        if (!ctx.ownerVerified) {
          throw new TRPCError({ code: 'FORBIDDEN', message: OWNER_UNVERIFIED_MESSAGE })
        }

        const { imageUrl, initialRooms, facilities, ...rest } = input
        if (!ctx.isDemo) {
          limiterFor(ctx).check(
            `kos-create:${ctx.user.id}`,
            5,
            DAY,
            'Terlalu banyak kos didaftarkan hari ini. Coba lagi besok.',
          )
        }
        const fields = {
          ...rest,
          ...(facilities ? { facilities, ...amenityArrays(facilities) } : {}),
        }
        const campus = await nearestCampus(ctx.prisma, fields.lat, fields.lng)
        let perFloor = 4
        if (initialRooms && rest.floors) {
          perFloor = Math.ceil(initialRooms.count / rest.floors)
        }
        const rooms = initialRooms
          ? Array.from({ length: initialRooms.count }, (_, index) => {
              const floor = Math.floor(index / perFloor) + 1
              return {
                roomNumber: `${floor}${String((index % perFloor) + 1).padStart(2, '0')}`,
                floor,
                type: 'Standar',
                size: '3 x 3 m',
                bedType: 'Single Bed',
                priceMonthly: initialRooms.priceMonthly,
              }
            })
          : []

        for (let attempt = 0; ; attempt++) {
          try {
            const created = await ctx.prisma.$transaction(
              async (tx) => {
                if (!ctx.isDemo) {
                  await tx.$queryRaw`SELECT id FROM "OwnerProfile" WHERE id = ${ctx.ownerProfileId} FOR NO KEY UPDATE`
                  const activeKosCount = await tx.kos.count({
                    where: { ownerId: ctx.ownerProfileId, archivedAt: null },
                  })
                  if (activeKosCount >= MAX_KOS_PER_OWNER) {
                    throw new TRPCError({
                      code: 'CONFLICT',
                      message: `Satu akun dapat mendaftarkan maksimal ${MAX_KOS_PER_OWNER} kos. Hubungi KoBo bila Anda mengelola lebih banyak.`,
                    })
                  }
                }
                return tx.kos.create({
                  data: {
                    ...fields,
                    ...campus,
                    slug: `${slugify(fields.name)}-${randomUUID().slice(0, 6)}`,
                    ownerId: ctx.ownerProfileId,
                    images: imageUrl ? { create: [{ url: imageUrl, order: 0 }] } : undefined,
                    rooms: rooms.length ? { create: rooms } : undefined,
                  },
                  select: { id: true },
                })
              },
              { maxWait: 10_000, timeout: 20_000 },
            )
            await locate(ctx.prisma, created.id, fields.lat, fields.lng)
            return created
          } catch (error) {
            if (!isUniqueViolation(error) || attempt >= 2) {
              throw error
            }
          }
        }
      }),

    update: ownerProcedure
      .input(kosUpdateInput)
      .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
        const { kosId, facilities, ...rest } = input
        const fields = {
          ...rest,
          ...(facilities ? { facilities, ...amenityArrays(facilities) } : {}),
        }
        const current = await ctx.prisma.kos.findUniqueOrThrow({
          where: { id: kosId },
          select: { lat: true, lng: true },
        })
        const hasMoved = current.lat !== fields.lat || current.lng !== fields.lng
        const campus = hasMoved ? await nearestCampus(ctx.prisma, fields.lat, fields.lng) : {}

        await ctx.prisma.kos.update({ where: { id: kosId }, data: { ...fields, ...campus } })
        if (hasMoved) {
          await locate(ctx.prisma, kosId, fields.lat, fields.lng)
        }

        return { id: kosId }
      }),

    delete: ownerProcedure
      .input(kosIdOnly)
      .mutation(async ({ ctx, input }): Promise<{ id: string; archived: boolean }> => {
        const user = await ctx.prisma.user.findUniqueOrThrow({
          where: { id: ctx.user.id },
          select: { isDemo: true },
        })
        if (user.isDemo) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'Akun ini bersifat hanya-baca dan tidak dapat menghapus kos.',
          })
        }

        return ctx.prisma.$transaction(async (tx) => {
          await lockKos(tx, input.kosId)
          const now = new Date()
          const busy = await tx.tenancy.count({
            where: { room: { kosId: input.kosId }, ...live(now) },
          })
          if (busy > 0) {
            throw new TRPCError({
              code: 'CONFLICT',
              message:
                'Kos ini masih memiliki sewa atau booking aktif. Akhiri sewa tersebut terlebih dahulu.',
            })
          }
          const pendingApplications = await tx.rentalApplication.count({
            where: { room: { kosId: input.kosId }, status: 'PENDING' },
          })
          if (pendingApplications > 0) {
            throw new TRPCError({
              code: 'CONFLICT',
              message: 'Kos ini masih memiliki pengajuan sewa yang perlu diputuskan.',
            })
          }
          const liveOffers = await tx.waitlistEntry.count({
            where: { kosId: input.kosId, ...liveOffer(now) },
          })
          if (liveOffers > 0) {
            throw new TRPCError({ code: 'CONFLICT', message: OFFER_ACTIVE })
          }
          const pastTenancies = await tx.tenancy.count({ where: { room: { kosId: input.kosId } } })
          if (pastTenancies > 0) {
            await tx.kos.update({ where: { id: input.kosId }, data: { archivedAt: now } })
            await tx.room.updateMany({
              where: { kosId: input.kosId, archivedAt: null },
              data: { archivedAt: now },
            })
            await tx.waitlistEntry.updateMany({
              where: { kosId: input.kosId, status: { in: ['WAITING', 'OFFERED'] } },
              data: { status: 'REMOVED', resolvedAt: now },
            })
            return { id: input.kosId, archived: true }
          }
          await tx.kos.delete({ where: { id: input.kosId } })
          return { id: input.kosId, archived: false }
        })
      }),
  }),

  room: router({
    create: ownerProcedure
      .input(roomCreateInput)
      .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
        const user = await ctx.prisma.user.findUnique({
          where: { id: ctx.user.id },
          select: { isDemo: true },
        })
        if (!user?.isDemo) {
          limiterFor(ctx).check(
            `room-create:${ctx.user.id}`,
            60,
            HOUR,
            'Terlalu banyak kamar ditambahkan. Coba lagi dalam satu jam.',
          )
        }
        assertOccupancy(input.maxOccupants ?? 1, input.pricePerPersonMonthly)

        try {
          return await ctx.prisma.$transaction(
            async (tx) => {
              await tx.$queryRaw`SELECT id FROM "Kos" WHERE id = ${input.kosId} FOR UPDATE`
              const roomCount = await tx.room.count({
                where: { kosId: input.kosId, archivedAt: null },
              })
              if (roomCount >= MAX_ROOMS_PER_KOS) {
                throw new TRPCError({
                  code: 'CONFLICT',
                  message: `Satu kos dapat memiliki maksimal ${MAX_ROOMS_PER_KOS} kamar.`,
                })
              }
              const room = await tx.room.create({ data: input, select: { id: true } })
              await advanceWaitlist(tx, input.kosId, new Date())
              return room
            },
            { maxWait: 10_000, timeout: 20_000 },
          )
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw new TRPCError({ code: 'CONFLICT', message: ROOM_TAKEN })
          }
          throw error
        }
      }),

    update: ownerProcedure
      .input(roomUpdateInput)
      .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
        const { kosId, roomId, ...fields } = input
        let count = 0

        try {
          count = await ctx.prisma.$transaction(async (tx) => {
            const currentRoom = await tx.room.findFirst({
              where: { id: roomId, kosId },
              select: { maxOccupants: true, pricePerPersonMonthly: true },
            })
            if (!currentRoom) {
              return 0
            }
            const maxOccupants = fields.maxOccupants ?? currentRoom.maxOccupants
            const shouldClearPerPerson =
              fields.maxOccupants === 1 && fields.pricePerPersonMonthly === undefined
            const data = shouldClearPerPerson
              ? { ...fields, pricePerPersonMonthly: null }
              : fields
            const effectivePerPersonPrice =
              data.pricePerPersonMonthly === undefined
                ? currentRoom.pricePerPersonMonthly
                : data.pricePerPersonMonthly
            assertOccupancy(maxOccupants, effectivePerPersonPrice)
            const updated = await tx.room.updateMany({ where: { id: roomId, kosId }, data })
            if (updated.count > 0) {
              await advanceWaitlist(tx, kosId, new Date())
            }
            return updated.count
          })
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw new TRPCError({ code: 'CONFLICT', message: ROOM_TAKEN })
          }
          throw error
        }
        if (count === 0) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Kamar tidak ditemukan.' })
        }

        return { id: roomId }
      }),

    delete: ownerProcedure
      .input(roomDeleteInput)
      .mutation(async ({ ctx, input }): Promise<{ id: string; archived: boolean }> => {
        const user = await ctx.prisma.user.findUniqueOrThrow({
          where: { id: ctx.user.id },
          select: { isDemo: true },
        })
        if (user.isDemo) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'Akun ini bersifat hanya-baca dan tidak dapat menghapus kamar.',
          })
        }

        return ctx.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Kos" WHERE id = ${input.kosId} FOR UPDATE`
          const room = await tx.room.findFirst({
            where: { id: input.roomId, kosId: input.kosId, archivedAt: null },
            select: { id: true },
          })
          if (!room) {
            throw new TRPCError({ code: 'NOT_FOUND', message: 'Kamar tidak ditemukan.' })
          }
          const now = new Date()
          const busy = await tx.tenancy.count({ where: { roomId: room.id, ...live(now) } })
          if (busy > 0) {
            throw new TRPCError({
              code: 'CONFLICT',
              message:
                'Kamar ini masih memiliki sewa atau booking aktif. Akhiri sewa tersebut terlebih dahulu.',
            })
          }
          const pendingApplications = await tx.rentalApplication.count({
            where: { roomId: room.id, status: 'PENDING' },
          })
          if (pendingApplications > 0) {
            throw new TRPCError({
              code: 'CONFLICT',
              message: 'Kamar ini masih memiliki pengajuan sewa yang perlu diputuskan.',
            })
          }
          const liveOffers = await tx.waitlistEntry.count({
            where: { offeredRoomId: room.id, ...liveOffer(now) },
          })
          if (liveOffers > 0) {
            throw new TRPCError({ code: 'CONFLICT', message: OFFER_ACTIVE })
          }
          const pastTenancies = await tx.tenancy.count({ where: { roomId: room.id } })
          if (pastTenancies > 0) {
            await tx.room.update({ where: { id: room.id }, data: { archivedAt: now } })
            return { id: room.id, archived: true }
          }
          await tx.room.delete({ where: { id: room.id } })
          return { id: room.id, archived: false }
        })
      }),
  }),

  rules: router({
    set: ownerProcedure
      .input(rulesSetInput)
      .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
        const { kosId, groups } = input
        await ctx.prisma.$transaction([
          ctx.prisma.houseRule.deleteMany({ where: { kosId } }),
          ctx.prisma.houseRule.createMany({
            data: groups.map((group, index) => ({
              kosId,
              tier: index + 1,
              categoryTitle: group.categoryTitle,
              rules: group.rules,
              penaltyAmount: group.penaltyAmount ?? null,
              penaltyClause: group.penaltyClause || null,
            })),
          }),
        ])
        return { id: kosId }
      }),
  }),

  tenancy: router({
    endPreview: ownerProcedure
      .input(tenancyEndPreviewInput)
      .query(async ({ ctx, input }): Promise<TenancyEndPreview> => {
        const tenancy = await ctx.prisma.tenancy.findFirst({
          where: { id: input.tenancyId, room: { kosId: input.kosId } },
          select: {
            id: true,
            status: true,
            invoices: {
              where: { status: 'UNPAID' },
              orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
              select: { id: true, periodStart: true, dueDate: true, amount: true },
            },
          },
        })
        if (!tenancy) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Sewa tidak ditemukan.' })
        }
        if (tenancy.status === 'ENDED') {
          throw new TRPCError({ code: 'CONFLICT', message: 'Sewa ini sudah berakhir.' })
        }
        if (tenancy.status === 'PENDING') {
          return { arrears: [], arrearsTotal: 0, futureUnpaidCount: tenancy.invoices.length }
        }

        const today = todayWIB(new Date())
        const arrears: TenancyEndPreview['arrears'] = []
        let futureUnpaidCount = 0
        for (const invoice of tenancy.invoices) {
          const due = invoice.dueDate.toISOString().slice(0, 10)
          if (due <= today) {
            arrears.push({
              invoiceId: invoice.id,
              periodStart: invoice.periodStart.toISOString().slice(0, 10),
              dueDate: due,
              amount: invoice.amount,
            })
          } else {
            futureUnpaidCount += 1
          }
        }
        const arrearsTotal = arrears.reduce((sum, arrear) => sum + arrear.amount, 0)

        return { arrears, arrearsTotal, futureUnpaidCount }
      }),

    end: ownerProcedure
      .input(tenancyEndInput)
      .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
        return ctx.prisma.$transaction(async (tx) => {
          const tenancy = await tx.tenancy.findFirst({
            where: { id: input.tenancyId, room: { kosId: input.kosId } },
            select: { id: true, roomId: true },
          })
          if (!tenancy) {
            throw new TRPCError({ code: 'NOT_FOUND', message: 'Sewa tidak ditemukan.' })
          }

          await lockKos(tx, input.kosId)
          await tx.$queryRaw`SELECT id FROM "Invoice" WHERE "tenancyId" = ${tenancy.id} ORDER BY id FOR UPDATE`
          await tx.payment.updateMany({
            where: {
              invoice: { tenancyId: tenancy.id },
              provider: { in: ['MOCK', 'XENDIT'] },
              status: { in: ['CREATING', 'PENDING'] },
            },
            data: { status: 'FAILED', failureCode: 'TENANCY_ENDED' },
          })
          await tx.$queryRaw`SELECT id FROM "Tenancy" WHERE id = ${tenancy.id} FOR UPDATE`
          const currentTenancy = await tx.tenancy.findUniqueOrThrow({
            where: { id: tenancy.id },
            select: { status: true },
          })
          if (currentTenancy.status === 'ENDED') {
            throw new TRPCError({ code: 'CONFLICT', message: 'Sewa ini sudah berakhir.' })
          }

          const now = new Date()
          if (currentTenancy.status === 'ACTIVE') {
            const today = todayWIB(now)
            const dueCutoff = new Date(`${today}T00:00:00Z`)
            const arrearsInvoices = await tx.invoice.findMany({
              where: { tenancyId: tenancy.id, status: 'UNPAID', dueDate: { lte: dueCutoff } },
              select: { id: true, amount: true },
            })
            if (arrearsInvoices.length > 0) {
              if (!input.arrears) {
                const total = arrearsInvoices.reduce((sum, invoice) => sum + invoice.amount, 0)
                throw new TRPCError({
                  code: 'CONFLICT',
                  message: `Sewa ini masih memiliki tunggakan sebesar Rp ${total.toLocaleString('id-ID')}. Pilih apakah tunggakan tetap ditagih atau dihapus sebelum mengakhiri sewa.`,
                })
              }
              if (input.arrears === 'WAIVE') {
                const waiverReason = input.waiverReason?.trim()
                if (!waiverReason) {
                  throw new TRPCError({
                    code: 'BAD_REQUEST',
                    message: 'Alasan penghapusan tunggakan wajib diisi.',
                  })
                }
                const arrearIds = arrearsInvoices.map((invoice) => invoice.id)
                await tx.invoice.updateMany({
                  where: { id: { in: arrearIds }, status: 'UNPAID' },
                  data: {
                    status: 'WAIVED',
                    waivedAt: now,
                    waivedById: ctx.user.id,
                    waiverReason,
                  },
                })
              }
            }
          }
          await tx.tenancy.update({
            where: { id: tenancy.id },
            data: {
              status: 'ENDED',
              endedAt: now,
              ...(currentTenancy.status === 'ACTIVE' ? { expiresAt: null } : {}),
            },
          })
          await tx.room.update({ where: { id: tenancy.roomId }, data: { occupancy: 'VACANT' } })
          await advanceWaitlist(tx, input.kosId, now)

          return { id: tenancy.id }
        })
      }),
  }),
})
