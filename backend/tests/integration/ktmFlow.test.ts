import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { renderEmail } from '../../src/emailTemplates.ts'
import { ktmAutoReviewSeconds } from '../../src/env.ts'
import { autoReviewKtm } from '../../src/studentVerification/ktmAutoReview.ts'
import {
  KTM_REJECT_REASONS,
  rejectDocument,
  resetKtmAttempts,
} from '../../src/studentVerification/review.ts'
import { callerFor, newStudent, prisma, storage } from '../helpers.ts'

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SAMPLE_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
])
const FIXED_NOW = new Date('2026-11-21T03:00:00Z')
const CLI_TIMEOUT_MS = 60_000

beforeEach(() => resetDb(prisma))

afterEach(() => {
  delete process.env.KTM_AUTO_REVIEW_SECONDS
})

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`)
  }

  return value
}

async function captureError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error) {
    return error as TRPCError
  }
}

function findCampus() {
  return prisma.campus.findFirstOrThrow({ orderBy: { id: 'asc' } })
}

async function createStudentDocument(
  userId: string,
  tag: string,
  extra: Record<string, unknown> = {},
) {
  const key = `private/ktm/${userId}/${tag}.jpg`
  storage.putPrivate(key, SAMPLE_JPEG_BYTES, 'image/jpeg')
  return prisma.studentDocument.create({
    data: {
      userId,
      key,
      contentType: 'image/jpeg',
      campusId: (await findCampus()).id,
      nim: '2501234567',
      nameOnCard: 'Tester',
      consentAt: FIXED_NOW,
      createdAt: FIXED_NOW,
      ...extra,
    },
  })
}

function rejectStudentDocument(documentId: string, reason = 'FOTO_BURAM') {
  return rejectDocument(prisma, documentId, { reviewer: 'op', reason }, FIXED_NOW)
}

async function confirmKtmUpload(userId: string, extra: Record<string, unknown> = {}) {
  const studentCaller = callerFor(userId)
  const presigned = await studentCaller.studentVerification.ktmPresign({
    contentType: 'image/jpeg',
    contentLength: SAMPLE_JPEG_BYTES.byteLength,
  })
  storage.putPrivate(presigned.key, SAMPLE_JPEG_BYTES, 'image/jpeg')
  return studentCaller.studentVerification.ktmConfirm({
    key: presigned.key,
    campusId: (await findCampus()).id,
    nim: '2501234567',
    nameOnCard: 'Tester Satu',
    consent: true as const,
    ...extra,
  })
}

function listEmailsFor(recipient: string) {
  return prisma.emailOutbox.findMany({ where: { to: recipient }, orderBy: { createdAt: 'asc' } })
}

describe('ktmConfirm', () => {
  it('stores claimedValidUntil and program, and refuses a past validUntil', async () => {
    const student = await newStudent()
    const futureDate = addDays(todayWIB(new Date()), 200)

    const status = await confirmKtmUpload(student.id, {
      validUntil: futureDate,
      program: 'Teknik Informatika',
    })

    expect(status.state).toBe('PENDING')
    expect(
      await prisma.studentDocument.findFirstOrThrow({ where: { userId: student.id } }),
    ).toMatchObject({
      program: 'Teknik Informatika',
      claimedValidUntil: new Date(`${futureDate}T00:00:00.000Z`),
    })

    const otherStudent = await newStudent()
    const error = await captureError(
      confirmKtmUpload(otherStudent.id, { validUntil: '2020-01-01' }),
    )

    expect(error?.code).toBe('BAD_REQUEST')
    expect(await prisma.studentDocument.count({ where: { userId: otherStudent.id } })).toBe(0)
  })

  it(
    'allows 3 rejections, then refuses with the Cara lain message and deletes the unowned object',
    async () => {
    const student = await newStudent()

    for (const tag of ['a', 'b', 'c']) {
      const document = await createStudentDocument(student.id, tag)
      await rejectStudentDocument(document.id)
    }

    const studentCaller = callerFor(student.id)
    const presignError = await captureError(
      studentCaller.studentVerification.ktmPresign({
        contentType: 'image/jpeg',
        contentLength: 16,
      }),
    )

    expect(presignError?.message).toMatch(/Cara lain/)

    const key = `private/ktm/${student.id}/new.jpg`
    storage.putPrivate(key, SAMPLE_JPEG_BYTES, 'image/jpeg')
    const confirmError = await captureError(
      studentCaller.studentVerification.ktmConfirm({
        key,
        campusId: (await findCampus()).id,
        nim: '2501234567',
        nameOnCard: 'Tester Satu',
        consent: true,
      }),
    )

    expect(confirmError?.message).toMatch(/Cara lain/)
    expect(confirmError?.message).toMatch(/hubungi KoBo/)
    expect(storage.hasPrivate(key)).toBe(false)
  })

  it('a withdrawn document does not count; reset gives the attempts back', async () => {
    const student = await newStudent()
    await createStudentDocument(student.id, 'w', {
      status: 'REJECTED',
      reason: 'Ditarik oleh pengguna',
    })

    expect((await callerFor(student.id).studentVerification.status()).attemptsLeft).toBe(3)

    for (const tag of ['a', 'b', 'c']) {
      const document = await createStudentDocument(student.id, tag)
      await rejectStudentDocument(document.id)
    }

    expect((await callerFor(student.id).studentVerification.status()).attemptsLeft).toBe(0)
    expect(await resetKtmAttempts(prisma, student.id)).toBe(3)
    expect((await callerFor(student.id).studentVerification.status()).attemptsLeft).toBe(3)
    expect((await confirmKtmUpload(student.id)).state).toBe('PENDING')
  })
})

describe('status extras', () => {
  it(
    'attemptsLeft counts down, submittedAt is the pending createdAt, slaText follows KTM_AUTO_REVIEW_SECONDS',
    async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    expect(await studentCaller.studentVerification.status()).toMatchObject({
      state: 'NONE',
      attemptsLeft: 3,
      submittedAt: null,
      slaText: 'Biasanya selesai dalam 1×24 jam',
    })

    const document = await createStudentDocument(student.id, 'a', {
      createdAt: new Date('2026-11-20T01:00:00Z'),
    })

    expect(await studentCaller.studentVerification.status()).toMatchObject({
      state: 'PENDING',
      submittedAt: '2026-11-20T01:00:00.000Z',
      attemptsLeft: 3,
    })

    await rejectStudentDocument(document.id, 'BUKAN_KTM')

    expect(await studentCaller.studentVerification.status()).toMatchObject({
      state: 'REJECTED',
      attemptsLeft: 2,
      reason: KTM_REJECT_REASONS.BUKAN_KTM,
      submittedAt: null,
    })

    process.env.KTM_AUTO_REVIEW_SECONDS = '60'

    expect((await studentCaller.studentVerification.status()).slaText).toBe(
      'Biasanya selesai dalam ±20 menit',
    )
  })

  it('parses KTM_AUTO_REVIEW_SECONDS: unset = off, positive integers only', () => {
    expect(ktmAutoReviewSeconds({})).toBeNull()
    expect(ktmAutoReviewSeconds({ KTM_AUTO_REVIEW_SECONDS: '30' })).toBe(30)
    expect(() => ktmAutoReviewSeconds({ KTM_AUTO_REVIEW_SECONDS: '-1' })).toThrow()
  })
})

describe('reject codes and emails', () => {
  it(
    'stores the Indonesian copy for a code (+ note), keeps free text, and rejects an empty reason',
    async () => {
    const student = await newStudent()
    const firstDocument = await createStudentDocument(student.id, 'a')

    await rejectDocument(
      prisma,
      firstDocument.id,
      { reviewer: 'op', reason: 'FOTO_BURAM', note: 'sudut kiri' },
      FIXED_NOW,
    )

    expect(
      (await prisma.studentDocument.findUniqueOrThrow({ where: { id: firstDocument.id } })).reason,
    ).toBe(`${KTM_REJECT_REASONS.FOTO_BURAM} Catatan: sudut kiri`)
    expect(KTM_REJECT_REASONS.FOTO_BURAM).toBe(
      'Foto kurang jelas. Ambil ulang tanpa blur atau pantulan cahaya.',
    )

    const secondDocument = await createStudentDocument(student.id, 'b')
    await rejectDocument(
      prisma,
      secondDocument.id,
      { reviewer: 'op', reason: 'Alasan bebas' },
      FIXED_NOW,
    )

    expect(
      (await prisma.studentDocument.findUniqueOrThrow({ where: { id: secondDocument.id } })).reason,
    ).toBe('Alasan bebas')

    const thirdDocument = await createStudentDocument(student.id, 'c')
    await expect(
      rejectDocument(prisma, thirdDocument.id, { reviewer: 'op', reason: ' ' }, FIXED_NOW),
    ).rejects.toThrow()
  })

  it(
    'reject enqueues a mail with the reason, "Percobaan n dari 3" and /profile, and no card details',
    async () => {
    const student = await newStudent()
    const firstDocument = await createStudentDocument(student.id, 'a')
    await rejectStudentDocument(firstDocument.id, 'KTM_KEDALUWARSA')
    const secondDocument = await createStudentDocument(student.id, 'b')
    await rejectStudentDocument(secondDocument.id, 'FOTO_BURAM')

    const queuedEmails = await listEmailsFor(student.email)
    const rejectedEmails = queuedEmails.filter((email) => email.template === 'student-rejected')
    const secondRejectedEmail = requireValue(rejectedEmails.at(-1), 'second rejected email')
    const renderedSecond = requireValue(
      renderEmail(secondRejectedEmail.template, secondRejectedEmail.payload),
      'rendered second email',
    )

    expect(renderedSecond.text).toContain(KTM_REJECT_REASONS.FOTO_BURAM)
    expect(renderedSecond.text).toContain('Percobaan 2 dari 3')
    expect(renderedSecond.text).toContain('/profile')
    expect(renderedSecond.text + renderedSecond.html).not.toContain('2501234567')

    const thirdDocument = await createStudentDocument(student.id, 'c')
    await rejectStudentDocument(thirdDocument.id)

    const updatedEmails = await listEmailsFor(student.email)
    const updatedRejectedEmails = updatedEmails.filter(
      (email) => email.template === 'student-rejected',
    )
    const thirdRejectedEmail = requireValue(updatedRejectedEmails.at(-1), 'third rejected email')
    const renderedThird = requireValue(
      renderEmail(thirdRejectedEmail.template, thirdRejectedEmail.payload),
      'rendered third email',
    )

    expect(renderedThird.text).toMatch(/Percobaan 3 dari 3[\s\S]*Cara lain/)
  })
})

describe('auto-review', () => {
  it(
    'approves only after the delay, sets verifiedCampusId and the claimed expiry, and enqueues the approve mail',
    async () => {
    const student = await newStudent()
    const campus = await findCampus()
    const claimedExpiry = addDays(todayWIB(FIXED_NOW), 100)
    await createStudentDocument(student.id, 'a', {
      createdAt: new Date(FIXED_NOW.getTime() - 50_000),
      claimedValidUntil: new Date(`${claimedExpiry}T00:00:00.000Z`),
    })

    expect(await autoReviewKtm(prisma, 60, FIXED_NOW)).toBe(0)
    expect((await callerFor(student.id).studentVerification.status()).state).toBe('PENDING')
    expect(await autoReviewKtm(prisma, 60, new Date(FIXED_NOW.getTime() + 11_000))).toBe(1)

    const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    const campusVerifiedUntil = requireValue(user.campusVerifiedUntil, 'campusVerifiedUntil')
    expect(user).toMatchObject({ campusVerifiedVia: 'KTM', verifiedCampusId: campus.id })
    expect(campusVerifiedUntil.toISOString()).toBe(
      new Date(`${claimedExpiry}T23:59:59.999+07:00`).toISOString(),
    )

    const queuedEmails = await listEmailsFor(student.email)
    const approvalEmail = requireValue(
      queuedEmails.find((email) => email.template === 'student-approved'),
      'approval email',
    )
    const renderedApproval = requireValue(
      renderEmail(approvalEmail.template, approvalEmail.payload),
      'rendered approval email',
    )
    expect(renderedApproval.subject).toContain('Status mahasiswa terverifikasi')
    expect(renderedApproval.text).toContain('/search')
  })

  it(
    'falls back to +12 months when no (or a past) date was claimed, and caps a far-future claim',
    async () => {
    const noClaimStudent = await newStudent()
    const pastClaimStudent = await newStudent()
    const farClaimStudent = await newStudent()
    const submittedAt = new Date(FIXED_NOW.getTime() - 99_000)
    await createStudentDocument(noClaimStudent.id, 'a', { createdAt: submittedAt })
    await createStudentDocument(pastClaimStudent.id, 'b', {
      createdAt: submittedAt,
      claimedValidUntil: new Date('2026-01-01T00:00:00Z'),
    })
    await createStudentDocument(farClaimStudent.id, 'c', {
      createdAt: submittedAt,
      claimedValidUntil: new Date('2031-01-01T00:00:00Z'),
    })

    expect(await autoReviewKtm(prisma, 60, FIXED_NOW)).toBe(3)

    const maxExpiryIso = new Date(
      `${addDays(todayWIB(FIXED_NOW), 364)}T23:59:59.999+07:00`,
    ).toISOString()

    for (const student of [noClaimStudent, pastClaimStudent, farClaimStudent]) {
      const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
      const campusVerifiedUntil = requireValue(user.campusVerifiedUntil, 'campusVerifiedUntil')
      expect(campusVerifiedUntil.toISOString()).toBe(maxExpiryIso)
    }
  })
})

describe('students:review CLI', () => {
  function runReviewCli(args: string[]) {
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/review-students.ts', ...args],
      {
        cwd: BACKEND_DIR,
        env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, REVIEWER: 'tester' },
        encoding: 'utf8',
        timeout: CLI_TIMEOUT_MS,
      },
    )
    return { status: result.status, output: `${result.stdout}${result.stderr}` }
  }

  it('rejects with a code and a note, then resets the user', async () => {
    const student = await newStudent()
    const document = await createStudentDocument(student.id, 'a')

    expect(
      runReviewCli(['reject', document.id, 'NAMA_TIDAK_SESUAI', 'NIM salah']).status,
    ).toBe(0)
    expect(
      await prisma.studentDocument.findUniqueOrThrow({ where: { id: document.id } }),
    ).toMatchObject({
      reason: `${KTM_REJECT_REASONS.NAMA_TIDAK_SESUAI} Catatan: NIM salah`,
      reviewer: 'tester',
    })
    expect(runReviewCli(['reset', student.id]).output).toContain('Reset 1')
    expect((await callerFor(student.id).studentVerification.status()).attemptsLeft).toBe(3)
  })
})
