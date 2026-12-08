import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'

import { callerFor, newStudent, prisma, vacantRoom } from '../helpers.ts'

export const GENERIC_VALIDATION = 'Data yang dikirim tidak valid. Periksa kembali isian Anda.'

const DAY_MS = 86_400_000
const TABLES = [
  'Kos',
  'Room',
  'Tenancy',
  'Invoice',
  'Payment',
  'RentalApplication',
  'Visit',
  'WaitlistEntry',
  'Review',
  'KosImage',
  'HouseRule',
  'User',
  'NotificationLog',
] as const

export async function err(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error) {
    return error as TRPCError | null
  }
}

export async function code(promise: Promise<unknown>) {
  return (await err(promise))?.code
}

export async function twoOwners() {
  const owners = await prisma.ownerProfile.findMany({
    include: { kos: { orderBy: { createdAt: 'asc' } }, user: true },
    orderBy: { id: 'asc' },
  })
  const [a, b] = owners.filter((owner) => owner.kos.length > 0)
  return { a, b }
}

export function call(target: unknown, path: string, input?: unknown): Promise<unknown> {
  let current: unknown = target

  for (const key of path.split('.')) {
    current = (current as Record<string, unknown>)[key]
  }

  const procedure = current as (value?: unknown) => Promise<unknown>
  return input === undefined ? procedure() : procedure(input)
}

export const startIn = (days: number, now = new Date()) => addDays(todayWIB(now), days)

export async function pendingApplication(
  roomId: string,
  overrides: { startDate?: string; durationMonths?: number } = {},
) {
  const renter = await newStudent()
  const created = await callerFor(renter.id).application.create({
    roomId,
    startDate: overrides.startDate ?? startIn(5),
    durationMonths: overrides.durationMonths ?? 3,
    note: 'Uji.',
  })
  return { renter, applicationId: created.id }
}

export async function snapshot(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}

  for (const table of TABLES) {
    const rows = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) AS n FROM "${table}"`,
    )
    const firstRow = rows[0]
    if (!firstRow) {
      throw new Error(`Expected count row for table ${table}`)
    }
    counts[table] = Number(firstRow.n)
  }

  return counts
}

export const kosInput = (overrides: Record<string, unknown> = {}) => ({
  name: 'Kost Gap Uji',
  gender: 'CAMPUR' as const,
  address: 'Jl. Uji No. 1',
  district: 'Kemanggisan',
  city: 'Jakarta Barat',
  lat: -6.2005,
  lng: 106.7855,
  electricityType: 'TOKEN' as const,
  privateAmenities: ['AC'],
  sharedAmenities: ['Wi-Fi'],
  studentDiscountAmount: 100000,
  ...overrides,
})

export const roomInput = (overrides: Record<string, unknown> = {}) => ({
  roomNumber: 'G99',
  floor: 2,
  type: 'Standar',
  size: '3 x 3 m',
  bedType: 'Single',
  priceMonthly: 1_000_000,
  ...overrides,
})

let kosSequence = 0

export async function makeKos(
  rooms: { n: string; type: string; price?: number }[],
  overrides: { applicationFee?: number; studentDiscountAmount?: number } = {},
) {
  const owner = await prisma.ownerProfile.findFirstOrThrow({
    where: { user: { isDemo: false } },
    orderBy: { id: 'asc' },
  })
  const sequenceNumber = ++kosSequence
  const kos = await prisma.kos.create({
    data: {
      slug: `gap-${Date.now()}-${sequenceNumber}`,
      name: `Kos Gap ${sequenceNumber}`,
      gender: 'CAMPUR',
      address: 'Jl. Gap',
      district: 'Kebayoran',
      city: 'Jakarta',
      lat: -6.2,
      lng: 106.8,
      electricityType: 'INCLUDED',
      ownerId: owner.id,
      ...overrides,
      rooms: {
        create: rooms.map((roomSpec) => ({
          roomNumber: roomSpec.n,
          floor: 1,
          type: roomSpec.type,
          size: '3 x 3 m',
          bedType: 'Single Bed',
          priceMonthly: roomSpec.price ?? 1_500_000,
        })),
      },
    },
    include: { rooms: true },
  })

  const byNumber = Object.fromEntries(kos.rooms.map((room) => [room.roomNumber, room]))
  const findRoom = (roomNumber: string) => {
    const found = byNumber[roomNumber]
    if (!found) {
      throw new Error(`Room ${roomNumber} not found`)
    }
    return found
  }

  return { kos, owner: callerFor(owner.userId).owner, ownerUserId: owner.userId, room: findRoom }
}

export async function occupy(roomId: string) {
  const tenant = await newStudent()
  const tenancy = await prisma.tenancy.create({
    data: { roomId, userId: tenant.id, status: 'ACTIVE', startDate: new Date(), durationMonths: 6 },
  })
  await prisma.room.update({ where: { id: roomId }, data: { occupancy: 'OCCUPIED' } })

  return tenancy.id
}

export async function joinQueue(kosId: string, roomType: string | null = null) {
  const student = await newStudent()
  const entry = await callerFor(student.id).waitlist.join({ kosId, roomType })
  return { s: student, c: callerFor(student.id), entry }
}

let ownerSequence = 0

export async function newOwner() {
  const sequenceNumber = ++ownerSequence
  const user = await prisma.user.create({
    data: {
      id: `gap-owner-${Date.now()}-${sequenceNumber}`,
      name: `Pemilik Gap ${sequenceNumber}`,
      email: `gap-owner-${Date.now()}-${sequenceNumber}@kobo.test`,
      emailVerified: true,
    },
  })
  const profile = await prisma.ownerProfile.create({
    data: { userId: user.id, approvedAt: new Date(), verificationStatus: 'DISETUJUI' },
  })

  return { userId: user.id, ownerId: profile.id, c: callerFor(user.id) }
}

export async function paidTenancy(userId: string, nth = 0) {
  const room = await vacantRoom(nth)
  const now = Date.now()
  const tenancy = await prisma.tenancy.create({
    data: {
      roomId: room.id,
      userId,
      status: 'ACTIVE',
      startDate: new Date(now),
      durationMonths: 3,
    },
  })
  await prisma.invoice.create({
    data: {
      tenancyId: tenancy.id,
      periodStart: new Date(now),
      dueDate: new Date(now),
      amount: 1_000_000,
      rentAmount: 1_000_000,
      discountAmount: 0,
      applicationFeeAmount: 0,
      ownerReceivableAmount: 1_000_000,
      gatewayFeeBearer: 'PLATFORM',
      status: 'PAID',
    },
  })

  return { tenancy, room }
}

export async function verifyAtCampus(
  userId: string,
  campusId = 'binus-syahdan',
  until: Date | null = new Date(Date.now() + 30 * DAY_MS),
) {
  await prisma.user.update({
    where: { id: userId },
    data: {
      campusEmailVerifiedAt: new Date(),
      campusVerifiedVia: 'EMAIL',
      campusVerifiedUntil: until,
      verifiedCampusId: campusId,
    },
  })
}
