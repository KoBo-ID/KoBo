import {
  compareQueue,
  competes,
  isStudentVerified,
  MAX_LIVE_ENTRIES,
  queuePosition,
} from '@kobo/shared/domain'
import {
  kosIdOnly,
  ownerWaitlistRemoveInput,
  waitlistEntryInput,
  waitlistJoinInput,
} from '@kobo/shared/schemas'
import type { WaitlistStatus } from '@kobo/shared/types'
import { TRPCError } from '@trpc/server'

import { assertDemoIsolation } from '../demoIsolation.ts'
import type { Prisma } from '../generated/prisma/client.ts'
import type { Storage } from '../storage.ts'
import { advanceWaitlist, liveOffer, lockKos, roomClaims } from '../waitlist.ts'
import {
  authedProcedure,
  ownerProcedure,
  publicProcedure,
  router,
  studentProcedure,
} from './trpc.ts'

type Tx = Prisma.TransactionClient

export interface WaitlistOffer {
  roomId: string
  roomNumber: string
  priceMonthly: number
  expiresAt: string
}

export interface MyWaitlistEntry {
  id: string
  status: WaitlistStatus
  roomType: string | null
  position: number | null
  createdAt: string
  kos: { id: string; slug: string; name: string; image: string | null }
  offer: WaitlistOffer | null
  applicationId: string | null
  applicationStatus: 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | null
  aheadOffer: { expiresAt: string } | null
}

export interface WaitlistStatusResult {
  full: boolean
  types: { roomType: string | null; waiting: number }[]
  fullTypes: string[]
  rentingHere: boolean
  mine: MyWaitlistEntry | null
}

export interface OwnerWaitlistEntry {
  id: string
  position: number | null
  status: WaitlistStatus
  roomType: string | null
  createdAt: string
  user: {
    name: string
    campus: string | null
    image: string | null
    campusVerified: boolean
  }
  offer: { roomNumber: string; expiresAt: string } | null
}

const LIVE = ['WAITING', 'OFFERED'] as const
const HISTORY_LIMIT = 10

const ALREADY_QUEUED = 'Anda sudah ada di daftar tunggu kos ini.'
const ALREADY_RENTING = 'Anda sudah menyewa kamar di kos ini.'
const NOT_OWN = 'Anda hanya dapat mengubah antrean Anda sendiri.'
const NOT_LIVE = 'Antrean ini sudah selesai.'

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

function isUniqueViolation(error: unknown): boolean {
  const failure = error as { code?: string; message?: string; meta?: unknown } | null
  if (!failure) {
    return false
  }
  const details = `${failure.message ?? ''} ${JSON.stringify(failure.meta ?? {})}`

  return failure.code === 'P2002' || details.includes('23505')
}

export async function bookableRooms(
  db: Tx,
  kosId: string,
  now: Date,
): Promise<{ id: string; type: string }[]> {
  return db.room.findMany({
    where: {
      kosId,
      archivedAt: null,
      tenancies: {
        none: { OR: [{ status: 'ACTIVE' }, { status: 'PENDING', expiresAt: { gt: now } }] },
      },
      waitlistOffers: { none: liveOffer(now) },
    },
    select: { id: true, type: true },
  })
}

const rentingInKos = (db: Tx, userId: string, kosId: string, now: Date) =>
  db.tenancy.count({
    where: {
      userId,
      room: { kosId },
      OR: [{ status: 'ACTIVE' }, { status: 'PENDING', expiresAt: { gt: now } }],
    },
  })

const entryInclude = {
  kos: {
    select: {
      id: true,
      slug: true,
      name: true,
      images: { orderBy: { order: 'asc' }, take: 1, select: { url: true, key: true } },
    },
  },
  offeredRoom: { select: { id: true, roomNumber: true, priceMonthly: true } },
  application: { select: { status: true } },
} satisfies Prisma.WaitlistEntryInclude
type EntryRow = Prisma.WaitlistEntryGetPayload<{ include: typeof entryInclude }>

async function toMyEntries(
  db: Tx,
  storage: Storage,
  rows: EntryRow[],
  now: Date,
): Promise<MyWaitlistEntry[]> {
  const kosIds = [...new Set(rows.map((row) => row.kosId))]
  const waiting = await db.waitlistEntry.findMany({
    where: { kosId: { in: kosIds }, status: 'WAITING' },
    select: { id: true, kosId: true, roomType: true, createdAt: true },
  })
  const offers = waiting.length
    ? await db.waitlistEntry.findMany({
        where: { kosId: { in: kosIds }, ...liveOffer(now) },
        select: {
          userId: true,
          kosId: true,
          offerExpiresAt: true,
          offeredRoom: { select: { type: true } },
        },
      })
    : []

  return rows.map((row): MyWaitlistEntry => {
    let aheadOffer: MyWaitlistEntry['aheadOffer'] = null
    if (row.status === 'WAITING') {
      const competingOffers: { offerExpiresAt: Date }[] = []
      for (const offer of offers) {
        const isCompeting =
          offer.kosId === row.kosId &&
          offer.userId !== row.userId &&
          offer.offerExpiresAt !== null &&
          offer.offeredRoom !== null &&
          competes(row.roomType, offer.offeredRoom.type)
        if (isCompeting && offer.offerExpiresAt) {
          competingOffers.push({ offerExpiresAt: offer.offerExpiresAt })
        }
      }
      const earliestFirst = [...competingOffers].sort(
        (first, second) => first.offerExpiresAt.getTime() - second.offerExpiresAt.getTime(),
      )
      const earliest = earliestFirst[0]
      if (earliest) {
        aheadOffer = { expiresAt: earliest.offerExpiresAt.toISOString() }
      }
    }
    const appStatus = row.application?.status
    const hasOfferExpired =
      appStatus !== 'PENDING' && (row.offerExpiresAt === null || row.offerExpiresAt < now)
    const isLapsed =
      row.status === 'OFFERED' &&
      (appStatus === 'REJECTED' || appStatus === 'WITHDRAWN' || hasOfferExpired)
    const status: WaitlistStatus = isLapsed ? 'EXPIRED' : row.status
    const firstImage = row.kos.images[0]
    const kosWaiting = waiting.filter((entry) => entry.kosId === row.kosId)
    return {
      id: row.id,
      status,
      roomType: row.roomType,
      position: status === 'WAITING' ? queuePosition(row, kosWaiting) : null,
      createdAt: row.createdAt.toISOString(),
      kos: {
        id: row.kos.id,
        slug: row.kos.slug,
        name: row.kos.name,
        image: resolveImageUrl(firstImage, storage),
      },
      offer:
        status === 'OFFERED' && row.offeredRoom && row.offerExpiresAt
          ? {
              roomId: row.offeredRoom.id,
              roomNumber: row.offeredRoom.roomNumber,
              priceMonthly: row.offeredRoom.priceMonthly,
              expiresAt: row.offerExpiresAt.toISOString(),
            }
          : null,
      applicationId: row.applicationId ?? null,
      applicationStatus: row.application?.status ?? null,
      aheadOffer,
    }
  })
}

async function releaseOffer(
  tx: Tx,
  entry: { kosId: string; status: WaitlistStatus; applicationId: string | null },
  now: Date,
): Promise<void> {
  if (entry.status !== 'OFFERED') {
    return
  }
  if (entry.applicationId) {
    await tx.rentalApplication.updateMany({
      where: { id: entry.applicationId, status: 'PENDING' },
      data: { status: 'WITHDRAWN', decidedAt: now },
    })
  }

  await advanceWaitlist(tx, entry.kosId, now)
}

export const waitlistRouter = router({
  status: publicProcedure
    .input(kosIdOnly)
    .query(async ({ ctx, input }): Promise<WaitlistStatusResult> => {
      const [kos, session] = await Promise.all([
        ctx.prisma.kos.findUnique({
          where: { id: input.kosId },
          select: {
            archivedAt: true,
            owner: { select: { userId: true, verificationStatus: true } },
          },
        }),
        ctx.getSession(),
      ])
      const isHiddenFromViewer =
        !kos ||
        kos.archivedAt !== null ||
        (kos.owner.verificationStatus !== 'DISETUJUI' && kos.owner.userId !== session?.user.id)
      if (isHiddenFromViewer) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Kos tidak ditemukan.' })
      }

      const now = new Date()
      const [rooms, bookable, claims, waiting] = await Promise.all([
        ctx.prisma.room.findMany({
          where: { kosId: input.kosId, archivedAt: null },
          select: { type: true },
        }),
        bookableRooms(ctx.prisma, input.kosId, now),
        roomClaims(ctx.prisma, input.kosId, now),
        ctx.prisma.waitlistEntry.findMany({
          where: { kosId: input.kosId, status: 'WAITING' },
          select: { roomType: true },
        }),
      ])
      const open = bookable.filter((room) => !claims.has(room.id))
      const openTypes = new Set(open.map((room) => room.type))
      const distinctTypes = [...new Set(rooms.map((room) => room.type))].sort()
      const types = distinctTypes.map((roomType) => ({
        roomType,
        waiting: waiting.filter((entry) => competes(entry.roomType, roomType)).length,
      }))
      const fullTypes = distinctTypes.filter((roomType) => !openTypes.has(roomType))
      let mine: MyWaitlistEntry | null = null
      let rentingHere = false
      if (session) {
        const row = await ctx.prisma.waitlistEntry.findFirst({
          where: { kosId: input.kosId, userId: session.user.id, status: { in: [...LIVE] } },
          include: entryInclude,
        })
        if (row) {
          const [entry] = await toMyEntries(ctx.prisma, ctx.storage, [row], now)
          if (entry.status === 'WAITING' || entry.status === 'OFFERED') {
            mine = entry
          }
        }
        rentingHere = (await rentingInKos(ctx.prisma, session.user.id, input.kosId, now)) > 0
      }

      return { full: open.length === 0, types, fullTypes, rentingHere, mine }
    }),

  join: studentProcedure
    .input(waitlistJoinInput)
    .mutation(async ({ ctx, input }): Promise<MyWaitlistEntry> => {
      const now = new Date()
      const kos = await ctx.prisma.kos.findUnique({
        where: { id: input.kosId, archivedAt: null },
        select: { id: true, owner: { select: { userId: true } } },
      })
      if (!kos) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Kos tidak ditemukan.' })
      }
      if (kos.owner.userId === ctx.user.id) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Anda tidak bisa mengantre di kos Anda sendiri.',
        })
      }
      await assertDemoIsolation(ctx.prisma, ctx.user, kos.id)

      try {
        return await ctx.prisma.$transaction(async (tx) => {
          await lockKos(tx, kos.id)
          await advanceWaitlist(tx, kos.id, now)
          if ((await rentingInKos(tx, ctx.user.id, kos.id, now)) > 0) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: ALREADY_RENTING })
          }
          const mine = await tx.waitlistEntry.findMany({
            where: { userId: ctx.user.id, status: { in: [...LIVE] } },
            select: { kosId: true },
          })
          if (mine.some((entry) => entry.kosId === kos.id)) {
            throw new TRPCError({ code: 'CONFLICT', message: ALREADY_QUEUED })
          }
          if (mine.length >= MAX_LIVE_ENTRIES) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: `Anda hanya bisa mengantre di ${MAX_LIVE_ENTRIES} kos sekaligus.`,
            })
          }
          const rooms = await tx.room.findMany({
            where: { kosId: kos.id, archivedAt: null },
            select: { type: true },
          })
          const hasMatchingRoomType = rooms.some((room) => room.type === input.roomType)
          if (input.roomType !== null && !hasMatchingRoomType) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'Tipe kamar tidak ditemukan di kos ini.',
            })
          }
          const availableRooms = await bookableRooms(tx, kos.id, now)
          const hasBookableRoom = availableRooms.some(
            (room) => input.roomType === null || room.type === input.roomType,
          )
          if (hasBookableRoom) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'Masih ada kamar kosong, silakan langsung pesan.',
            })
          }
          const row = await tx.waitlistEntry.create({
            data: { kosId: kos.id, userId: ctx.user.id, roomType: input.roomType },
            include: entryInclude,
          })
          return (await toMyEntries(tx, ctx.storage, [row], now))[0]
        })
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new TRPCError({ code: 'CONFLICT', message: ALREADY_QUEUED })
        }
        throw error
      }
    }),

  leave: authedProcedure
    .input(waitlistEntryInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      return ctx.prisma.$transaction(async (tx) => {
        const unlocked = await tx.waitlistEntry.findUnique({
          where: { id: input.entryId },
          select: { userId: true, kosId: true },
        })
        if (!unlocked || unlocked.userId !== ctx.user.id) {
          throw new TRPCError({ code: 'FORBIDDEN', message: NOT_OWN })
        }

        await lockKos(tx, unlocked.kosId)
        const entry = await tx.waitlistEntry.findUniqueOrThrow({
          where: { id: input.entryId },
          select: { kosId: true, status: true, applicationId: true },
        })
        if (entry.status !== 'WAITING' && entry.status !== 'OFFERED') {
          throw new TRPCError({ code: 'CONFLICT', message: NOT_LIVE })
        }

        const now = new Date()
        const result = await tx.waitlistEntry.updateMany({
          where: { id: input.entryId, status: entry.status },
          data: { status: 'LEFT', resolvedAt: now },
        })
        if (result.count === 0) {
          throw new TRPCError({ code: 'CONFLICT', message: NOT_LIVE })
        }
        await releaseOffer(tx, entry, now)

        return { id: input.entryId }
      })
    }),

  decline: authedProcedure
    .input(waitlistEntryInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      return ctx.prisma.$transaction(async (tx) => {
        const unlocked = await tx.waitlistEntry.findUnique({
          where: { id: input.entryId },
          select: { userId: true, kosId: true },
        })
        if (!unlocked || unlocked.userId !== ctx.user.id) {
          throw new TRPCError({ code: 'FORBIDDEN', message: NOT_OWN })
        }

        await lockKos(tx, unlocked.kosId)
        const entry = await tx.waitlistEntry.findUniqueOrThrow({
          where: { id: input.entryId },
          select: { kosId: true, status: true, applicationId: true },
        })
        const now = new Date()
        const result = await tx.waitlistEntry.updateMany({
          where: { id: input.entryId, status: 'OFFERED' },
          data: { status: 'DECLINED', resolvedAt: now },
        })
        if (result.count === 0) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'Penawaran ini sudah tidak berlaku.',
          })
        }
        await releaseOffer(tx, entry, now)

        return { id: input.entryId }
      })
    }),

  mine: authedProcedure.query(async ({ ctx }): Promise<MyWaitlistEntry[]> => {
    const now = new Date()
    const [live, past] = await Promise.all([
      ctx.prisma.waitlistEntry.findMany({
        where: { userId: ctx.user.id, status: { in: [...LIVE] } },
        include: entryInclude,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      ctx.prisma.waitlistEntry.findMany({
        where: { userId: ctx.user.id, status: { notIn: [...LIVE] } },
        include: entryInclude,
        orderBy: [{ resolvedAt: 'desc' }, { id: 'asc' }],
        take: HISTORY_LIMIT,
      }),
    ])
    const all = await toMyEntries(ctx.prisma, ctx.storage, [...live, ...past], now)
    const rank = (entry: MyWaitlistEntry) => {
      if (entry.status === 'OFFERED') {
        return 0
      }
      if (entry.status === 'WAITING') {
        return 1
      }
      return 2
    }
    const indexed = all.map((entry, index) => ({ entry, index }))
    const sorted = [...indexed].sort(
      (first, second) => rank(first.entry) - rank(second.entry) || first.index - second.index,
    )

    return sorted.map((item) => item.entry)
  }),
})

export const ownerWaitlistEntries = ownerProcedure
  .input(kosIdOnly)
  .query(async ({ ctx, input }): Promise<OwnerWaitlistEntry[]> => {
    const include = {
      user: {
        select: {
          name: true,
          campus: true,
          image: true,
          campusEmailVerifiedAt: true,
          campusVerifiedUntil: true,
        },
      },
      offeredRoom: { select: { roomNumber: true } },
    } satisfies Prisma.WaitlistEntryInclude
    const [live, past] = await Promise.all([
      ctx.prisma.waitlistEntry.findMany({
        where: { kosId: input.kosId, status: { in: [...LIVE] } },
        include,
      }),
      ctx.prisma.waitlistEntry.findMany({
        where: { kosId: input.kosId, status: { notIn: [...LIVE] } },
        include,
        orderBy: [{ resolvedAt: 'desc' }, { id: 'asc' }],
        take: HISTORY_LIMIT,
      }),
    ])
    const now = new Date()
    const waiting = live.filter((entry) => entry.status === 'WAITING')
    const shape = (entry: (typeof live)[number]): OwnerWaitlistEntry => ({
      id: entry.id,
      position: entry.status === 'WAITING' ? queuePosition(entry, waiting) : null,
      status: entry.status,
      roomType: entry.roomType,
      createdAt: entry.createdAt.toISOString(),
      user: {
        name: entry.user.name,
        campus: entry.user.campus,
        image: entry.user.image,
        campusVerified: isStudentVerified(entry.user, now),
      },
      offer:
        entry.status === 'OFFERED' && entry.offeredRoom && entry.offerExpiresAt
          ? {
              roomNumber: entry.offeredRoom.roomNumber,
              expiresAt: entry.offerExpiresAt.toISOString(),
            }
          : null,
    })
    const offered = live.filter((entry) => entry.status === 'OFFERED')
    const sortedOffered = [...offered].sort(compareQueue)
    const sortedWaiting = [...waiting].sort(compareQueue)
    const ordered = [...sortedOffered, ...sortedWaiting]

    return [...ordered, ...past].map(shape)
  })

export const ownerWaitlistRouter = router({
  remove: ownerProcedure
    .input(ownerWaitlistRemoveInput)
    .mutation(async ({ ctx, input }): Promise<{ id: string }> => {
      return ctx.prisma.$transaction(async (tx) => {
        await lockKos(tx, input.kosId)
        const entry = await tx.waitlistEntry.findFirst({
          where: { id: input.entryId, kosId: input.kosId },
          select: { id: true, kosId: true, status: true, applicationId: true },
        })
        if (!entry) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Antrean tidak ditemukan.' })
        }
        if (entry.status !== 'WAITING' && entry.status !== 'OFFERED') {
          throw new TRPCError({ code: 'CONFLICT', message: NOT_LIVE })
        }

        const now = new Date()
        const result = await tx.waitlistEntry.updateMany({
          where: { id: entry.id, status: entry.status },
          data: { status: 'REMOVED', resolvedAt: now },
        })
        if (result.count === 0) {
          throw new TRPCError({ code: 'CONFLICT', message: NOT_LIVE })
        }
        await releaseOffer(tx, entry, now)

        return { id: entry.id }
      })
    }),
})
