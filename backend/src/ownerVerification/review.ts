import type { OwnerDocKind } from '@kobo/shared/schemas'

import type { PrismaClient } from '../db/client.ts'
import { enqueueEmail } from '../outbox.ts'
import type { Storage } from '../storage.ts'
import { OWNER_DOC_RETENTION_DAYS } from './documents.ts'

const MS_PER_DAY = 86_400_000
const SHOW_URL_SECONDS = 120
const PENDING_OWNERS_LIMIT = 200
const MAX_REJECT_NOTE_LENGTH = 300

export class ReviewError extends Error {}

export const OWNER_REJECT_REASONS = {
  KTP_BURAM: 'Foto KTP buram atau tidak terbaca. Unggah ulang KTP dengan foto yang jelas.',
  NAMA_TIDAK_SAMA: 'Nama di KTP tidak sama dengan nama di dokumen kepemilikan.',
  DOKUMEN_TIDAK_SESUAI:
    'Dokumen kepemilikan tidak sesuai atau tidak dapat dipakai sebagai bukti.',
  KUASA_TIDAK_ADA: 'Surat kuasa dari pemilik belum ada atau tidak valid.',
} as const

export type OwnerRejectCode = keyof typeof OWNER_REJECT_REASONS

export const isRejectCode = (value: string): value is OwnerRejectCode =>
  Object.hasOwn(OWNER_REJECT_REASONS, value)

const DEFAULT_KINDS: Partial<Record<OwnerRejectCode, OwnerDocKind[]>> = {
  KTP_BURAM: ['KTP'],
  KUASA_TIDAK_ADA: ['SURAT_KUASA'],
}

const dashboardUrl = () =>
  `${(process.env.BETTER_AUTH_URL ?? '').replace(/\/+$/, '')}/owner/dashboard`

export interface PendingOwnerRow {
  userId: string
  since: Date
  email: string
  name: string
  ownershipType: string | null
  attempts: number
  kinds: string[]
}

export async function listPendingOwners(prisma: PrismaClient): Promise<PendingOwnerRow[]> {
  const rows = await prisma.ownerProfile.findMany({
    where: { verificationStatus: 'MENUNGGU' },
    take: PENDING_OWNERS_LIMIT,
    select: {
      userId: true,
      ownershipType: true,
      verificationAttempts: true,
      user: { select: { email: true, name: true } },
    },
  })
  const userIds = rows.map((row) => row.userId)
  const documents = await prisma.ownerDocument.findMany({
    where: { userId: { in: userIds }, status: 'PENDING', deletedAt: null },
    select: { userId: true, kind: true, createdAt: true },
  })

  const pendingOwners = rows.map((row) => {
    const ownerDocs = documents.filter((document) => document.userId === row.userId)
    const since = ownerDocs.reduce(
      (earliest, document) => (document.createdAt < earliest ? document.createdAt : earliest),
      ownerDocs[0]?.createdAt ?? new Date(0),
    )
    return {
      userId: row.userId,
      since,
      email: row.user.email,
      name: row.user.name,
      ownershipType: row.ownershipType,
      attempts: row.verificationAttempts,
      kinds: ownerDocs.map((document) => document.kind),
    }
  })

  return pendingOwners.sort((first, second) => first.since.getTime() - second.since.getTime())
}

export interface ShownOwner {
  userId: string
  name: string
  email: string
  status: string
  ownershipType: string | null
  attempts: number
  documents: { kind: string; status: string; createdAt: Date; url: string }[]
}

export async function showOwner(
  prisma: PrismaClient,
  storage: Storage,
  userId: string,
): Promise<ShownOwner> {
  const profile = await prisma.ownerProfile.findUnique({
    where: { userId },
    select: {
      verificationStatus: true,
      ownershipType: true,
      verificationAttempts: true,
      user: { select: { name: true, email: true } },
    },
  })
  if (!profile) {
    throw new ReviewError('Pemilik tidak ditemukan.')
  }

  const rows = await prisma.ownerDocument.findMany({
    where: { userId, deletedAt: null },
    orderBy: { createdAt: 'asc' },
  })
  const documents = await Promise.all(
    rows.map(async (document) => ({
      kind: document.kind,
      status: document.status,
      createdAt: document.createdAt,
      url: await storage.presignPrivateGet(document.key, SHOW_URL_SECONDS),
    })),
  )

  return {
    userId,
    name: profile.user.name,
    email: profile.user.email,
    status: profile.verificationStatus,
    ownershipType: profile.ownershipType,
    attempts: profile.verificationAttempts,
    documents,
  }
}

type OwnerDb = Pick<PrismaClient, 'ownerProfile'>

async function findOwnerProfile(db: OwnerDb, userId: string) {
  const profile = await db.ownerProfile.findUnique({
    where: { userId },
    select: { id: true, user: { select: { name: true, email: true } } },
  })
  if (!profile) {
    throw new ReviewError('Pemilik tidak ditemukan.')
  }
  return profile
}

export async function approveOwner(
  prisma: PrismaClient,
  userId: string,
  options: { reviewer: string },
  now: Date = new Date(),
): Promise<{ userId: string }> {
  return prisma.$transaction(async (tx) => {
    const profile = await findOwnerProfile(tx, userId)
    const result = await tx.ownerProfile.updateMany({
      where: { userId, verificationStatus: 'MENUNGGU' },
      data: { verificationStatus: 'DISETUJUI', verificationReason: null },
    })
    if (result.count !== 1) {
      throw new ReviewError('Hanya pemilik berstatus MENUNGGU yang bisa diputuskan.')
    }

    const deleteAfter = new Date(now.getTime() + OWNER_DOC_RETENTION_DAYS * MS_PER_DAY)
    await tx.ownerProfile.updateMany({
      where: { userId, approvedAt: null },
      data: { approvedAt: now },
    })
    await tx.ownerDocument.updateMany({
      where: { userId, status: 'PENDING', deletedAt: null },
      data: { status: 'APPROVED', decidedAt: now, reviewer: options.reviewer },
    })
    await tx.ownerDocument.updateMany({
      where: { userId, deletedAt: null },
      data: { deleteAfter },
    })
    await enqueueEmail(tx, {
      to: profile.user.email,
      template: 'owner-approved',
      payload: { name: profile.user.name, url: dashboardUrl() },
    })

    return { userId }
  })
}

export async function rejectOwner(
  prisma: PrismaClient,
  userId: string,
  options: { reviewer: string; code: OwnerRejectCode; note?: string; kinds?: OwnerDocKind[] },
  now: Date = new Date(),
): Promise<{ userId: string }> {
  if (!isRejectCode(options.code)) {
    const validCodes = Object.keys(OWNER_REJECT_REASONS).join(', ')
    throw new ReviewError(`Kode tidak dikenal. Pilih salah satu: ${validCodes}.`)
  }

  const note = options.note?.trim().slice(0, MAX_REJECT_NOTE_LENGTH)
  const reason = note
    ? `${OWNER_REJECT_REASONS[options.code]} Catatan: ${note}`
    : OWNER_REJECT_REASONS[options.code]

  return prisma.$transaction(async (tx) => {
    const profile = await findOwnerProfile(tx, userId)
    const result = await tx.ownerProfile.updateMany({
      where: { userId, verificationStatus: 'MENUNGGU' },
      data: { verificationStatus: 'DITOLAK', verificationReason: reason },
    })
    if (result.count !== 1) {
      throw new ReviewError('Hanya pemilik berstatus MENUNGGU yang bisa diputuskan.')
    }

    const pendingDocuments = await tx.ownerDocument.findMany({
      where: { userId, status: 'PENDING', deletedAt: null },
      select: { id: true, kind: true },
    })
    const targetKinds = options.kinds ?? DEFAULT_KINDS[options.code] ?? []
    const matchedDocuments = pendingDocuments.filter((document) =>
      targetKinds.includes(document.kind),
    )
    const rejectedDocuments = matchedDocuments.length > 0 ? matchedDocuments : pendingDocuments
    const rejectIds = rejectedDocuments.map((document) => document.id)
    const deleteAfter = new Date(now.getTime() + OWNER_DOC_RETENTION_DAYS * MS_PER_DAY)

    await tx.ownerDocument.updateMany({
      where: { id: { in: rejectIds } },
      data: {
        status: 'REJECTED',
        decidedAt: now,
        reviewer: options.reviewer,
        reason: options.code,
      },
    })
    await tx.ownerDocument.updateMany({
      where: { userId, status: 'PENDING', deletedAt: null },
      data: { status: 'APPROVED', decidedAt: now, reviewer: options.reviewer },
    })
    await tx.ownerDocument.updateMany({
      where: { userId, deletedAt: null },
      data: { deleteAfter },
    })
    await enqueueEmail(tx, {
      to: profile.user.email,
      template: 'owner-rejected',
      payload: { name: profile.user.name, url: dashboardUrl() },
    })

    return { userId }
  })
}

export async function resetOwner(prisma: PrismaClient, userId: string): Promise<void> {
  const result = await prisma.ownerProfile.updateMany({
    where: { userId },
    data: { verificationAttempts: 0 },
  })
  if (result.count !== 1) {
    throw new ReviewError('Pemilik tidak ditemukan.')
  }
}
