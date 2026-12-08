import { isCalendarDay, STUDENT_VERIFICATION_MAX_DAYS } from '@kobo/shared/domain'

import type { PrismaClient } from '../db/client.ts'
import { enqueueEmail } from '../outbox.ts'
import type { Storage } from '../storage.ts'
import { applyVerification, countedRejectionWhere, KTM_MAX_ATTEMPTS } from './verifier.ts'

export { KTM_MAX_ATTEMPTS }

export const KTM_RETENTION_DAYS = 30

const MS_PER_DAY = 86_400_000
const SHOW_URL_SECONDS = 120
const LIST_PENDING_LIMIT = 200
const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export class ReviewError extends Error {}

export const KTM_REJECT_REASONS = {
  FOTO_BURAM: 'Foto kurang jelas. Ambil ulang tanpa blur atau pantulan cahaya.',
  NAMA_TIDAK_SESUAI:
    'Nama atau NIM di KTM tidak sama dengan yang Anda isi. Periksa isian lalu unggah ulang.',
  KTM_KEDALUWARSA:
    'KTM sudah kedaluwarsa. Unggah KTM yang masih berlaku atau kartu rencana studi semester ini.',
  KAMPUS_TIDAK_COCOK:
    'Kampus di KTM tidak sama dengan kampus yang Anda pilih. Pilih kampus yang benar lalu unggah ulang.',
  BUKAN_KTM: 'Foto yang diunggah bukan KTM. Unggah foto kartu tanda mahasiswa Anda.',
} as const

export type KtmRejectCode = keyof typeof KTM_REJECT_REASONS

export const isKtmRejectCode = (value: string): value is KtmRejectCode =>
  Object.hasOwn(KTM_REJECT_REASONS, value)

const buildAppUrl = (path: string) =>
  `${(process.env.BETTER_AUTH_URL ?? '').replace(/\/+$/, '')}${path}`

export interface PendingRow {
  id: string
  createdAt: Date
  email: string
  name: string
  campus: string | null
  nim: string | null
}

export interface ShownDocument {
  id: string
  status: string
  name: string
  email: string
  campus: string | null
  nim: string | null
  nameOnCard: string | null
  createdAt: Date
  url: string
}

export async function listPending(prisma: PrismaClient): Promise<PendingRow[]> {
  const rows = await prisma.studentDocument.findMany({
    where: { status: 'PENDING', deletedAt: null },
    orderBy: { createdAt: 'asc' },
    take: LIST_PENDING_LIMIT,
    select: {
      id: true,
      createdAt: true,
      campusId: true,
      nim: true,
      user: { select: { email: true, name: true } },
    },
  })
  const campusIds = rows.flatMap((row) => (row.campusId ? [row.campusId] : []))
  const campuses = await prisma.campus.findMany({
    where: { id: { in: campusIds } },
    select: { id: true, shortName: true },
  })
  const campusShortNames = new Map(campuses.map((campus) => [campus.id, campus.shortName]))

  return rows.map((row) => ({
    id: row.id,
    createdAt: row.createdAt,
    email: row.user.email,
    name: row.user.name,
    campus: row.campusId ? (campusShortNames.get(row.campusId) ?? null) : null,
    nim: row.nim,
  }))
}

export async function showDocument(
  prisma: PrismaClient,
  storage: Storage,
  id: string,
): Promise<ShownDocument> {
  const document = await prisma.studentDocument.findUnique({
    where: { id },
    include: { user: { select: { name: true, email: true } } },
  })
  if (!document || document.deletedAt) {
    throw new ReviewError('Dokumen tidak ditemukan atau sudah dihapus.')
  }

  const campus = document.campusId
    ? await prisma.campus.findUnique({
        where: { id: document.campusId },
        select: { name: true },
      })
    : null
  const url = await storage.presignPrivateGet(document.key, SHOW_URL_SECONDS)

  return {
    id: document.id,
    status: document.status,
    name: document.user.name,
    email: document.user.email,
    campus: campus?.name ?? null,
    nim: document.nim,
    nameOnCard: document.nameOnCard,
    createdAt: document.createdAt,
    url,
  }
}

function endOfDayWib(day: string): Date {
  return new Date(`${day}T23:59:59.999+07:00`)
}

function formatRejectReason(rawReason: string, note: string | undefined): string {
  if (!isKtmRejectCode(rawReason)) {
    return rawReason
  }

  const baseReason = KTM_REJECT_REASONS[rawReason]
  return note ? `${baseReason} Catatan: ${note}` : baseReason
}

export async function approveDocument(
  prisma: PrismaClient,
  id: string,
  options: { reviewer: string; validUntil: string },
  now: Date = new Date(),
): Promise<{ userId: string; until: Date }> {
  if (!ISO_DAY_PATTERN.test(options.validUntil)) {
    throw new ReviewError('Tanggal harus berformat YYYY-MM-DD.')
  }

  if (!isCalendarDay(options.validUntil)) {
    throw new ReviewError('Tanggal tidak valid.')
  }

  const until = endOfDayWib(options.validUntil)
  if (Number.isNaN(until.getTime())) {
    throw new ReviewError('Tanggal tidak valid.')
  }

  if (until.getTime() <= now.getTime()) {
    throw new ReviewError('Tanggal berlaku harus di masa depan.')
  }

  if (until.getTime() > now.getTime() + STUDENT_VERIFICATION_MAX_DAYS * MS_PER_DAY) {
    throw new ReviewError(
      `Tanggal berlaku maksimal ${STUDENT_VERIFICATION_MAX_DAYS} hari dari sekarang.`,
    )
  }

  return prisma.$transaction(async (tx) => {
    const document = await tx.studentDocument.findUnique({ where: { id } })
    if (!document) {
      throw new ReviewError('Dokumen tidak ditemukan.')
    }

    const updated = await tx.studentDocument.updateMany({
      where: { id, status: 'PENDING', deletedAt: null },
      data: {
        status: 'APPROVED',
        decidedAt: now,
        reviewer: options.reviewer,
        validUntil: new Date(`${options.validUntil}T00:00:00.000Z`),
        deleteAfter: new Date(now.getTime() + KTM_RETENTION_DAYS * MS_PER_DAY),
      },
    })
    if (updated.count !== 1) {
      throw new ReviewError('Hanya dokumen berstatus PENDING yang bisa diputuskan.')
    }

    const campus = document.campusId
      ? await tx.campus.findUnique({
          where: { id: document.campusId },
          select: { id: true, shortName: true, parentId: true },
        })
      : null
    const parent = campus?.parentId
      ? await tx.campus.findUnique({
          where: { id: campus.parentId },
          select: { id: true, shortName: true },
        })
      : null

    await applyVerification(
      tx,
      document.userId,
      {
        via: 'KTM',
        until,
        campusShortName: parent?.shortName ?? campus?.shortName,
        campusId: parent?.id ?? campus?.id,
      },
      now,
    )

    const user = await tx.user.findUniqueOrThrow({
      where: { id: document.userId },
      select: { email: true, name: true },
    })
    await enqueueEmail(tx, {
      to: user.email,
      template: 'student-approved',
      payload: { name: user.name, url: buildAppUrl('/search') },
    })

    return { userId: document.userId, until }
  })
}

export async function rejectDocument(
  prisma: PrismaClient,
  id: string,
  options: { reviewer: string; reason: string; note?: string },
  now: Date = new Date(),
): Promise<{ userId: string; attempt: number }> {
  const rawReason = options.reason.trim()
  if (!rawReason) {
    throw new ReviewError('Alasan penolakan wajib diisi.')
  }

  const note = options.note?.trim()
  const reason = formatRejectReason(rawReason, note)

  return prisma.$transaction(async (tx) => {
    const document = await tx.studentDocument.findUnique({
      where: { id },
      select: { userId: true },
    })
    if (!document) {
      throw new ReviewError('Dokumen tidak ditemukan.')
    }

    const updated = await tx.studentDocument.updateMany({
      where: { id, status: 'PENDING', deletedAt: null },
      data: {
        status: 'REJECTED',
        decidedAt: now,
        reviewer: options.reviewer,
        reason,
        deleteAfter: new Date(now.getTime() + KTM_RETENTION_DAYS * MS_PER_DAY),
      },
    })
    if (updated.count !== 1) {
      throw new ReviewError('Hanya dokumen berstatus PENDING yang bisa diputuskan.')
    }

    const attempt = await tx.studentDocument.count({
      where: countedRejectionWhere(document.userId),
    })
    const user = await tx.user.findUniqueOrThrow({
      where: { id: document.userId },
      select: { email: true, name: true },
    })
    await enqueueEmail(tx, {
      to: user.email,
      template: 'student-rejected',
      payload: {
        name: user.name,
        url: buildAppUrl('/profile'),
        reason,
        attempt,
        max: KTM_MAX_ATTEMPTS,
      },
    })

    return { userId: document.userId, attempt }
  })
}

export async function resetKtmAttempts(prisma: PrismaClient, userId: string): Promise<number> {
  const rows = await prisma.studentDocument.findMany({
    where: countedRejectionWhere(userId),
    select: { id: true, reviewer: true },
  })
  for (const row of rows) {
    await prisma.studentDocument.update({
      where: { id: row.id },
      data: { reviewer: `reset:${row.reviewer}` },
    })
  }

  return rows.length
}
