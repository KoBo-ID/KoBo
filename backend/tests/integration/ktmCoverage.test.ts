import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { RateLimiter } from '../../src/rateLimit.ts'
import { purgeStudentDocuments } from '../../src/studentDocRetention.ts'
import {
  approveDocument,
  rejectDocument,
  ReviewError,
  showDocument,
} from '../../src/studentVerification/review.ts'
import { callerFor, newStudent, prisma, storage } from '../helpers.ts'

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ONE_DAY_MS = 86_400_000
const ONE_HOUR_MS = 60 * 60 * 1000
const INITIAL_CLOCK_MS = 1_800_000_000_000
const CLI_TIMEOUT_MS = 60_000
const SAMPLE_WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 9, 9, 9, 9, 0x57, 0x45, 0x42, 0x50, 1, 2, 3, 4,
])
const SAMPLE_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
])

beforeEach(() => resetDb(prisma))

async function captureError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error) {
    return error as TRPCError
  }
}

async function findCampusId() {
  const campus = await prisma.campus.findFirstOrThrow({ orderBy: { id: 'asc' } })
  return campus.id
}

async function buildConfirmInput(key: string) {
  return {
    key,
    campusId: await findCampusId(),
    nim: '2501234567',
    nameOnCard: 'Tester Satu',
    consent: true as const,
  }
}

async function createPendingDocument(userId: string, tag = 'a') {
  const key = `private/ktm/${userId}/${tag}.jpg`
  storage.putPrivate(key, SAMPLE_JPEG_BYTES, 'image/jpeg')
  return prisma.studentDocument.create({
    data: {
      userId,
      key,
      contentType: 'image/jpeg',
      campusId: await findCampusId(),
      nim: '2501234567',
      nameOnCard: 'Tester',
      consentAt: new Date(),
    },
  })
}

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

describe('ktmConfirm with WebP', () => {
  it('files a PENDING document for a real WebP and records its content type', async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    const presigned = await studentCaller.studentVerification.ktmPresign({
      contentType: 'image/webp',
      contentLength: SAMPLE_WEBP_BYTES.byteLength,
    })
    expect(presigned.key).toMatch(/\.webp$/)
    storage.putPrivate(presigned.key, SAMPLE_WEBP_BYTES, 'image/webp')
    const status = await studentCaller.studentVerification.ktmConfirm(
      await buildConfirmInput(presigned.key),
    )

    expect(status.state).toBe('PENDING')
    expect(
      await prisma.studentDocument.findFirstOrThrow({ where: { userId: student.id } }),
    ).toMatchObject({ key: presigned.key, contentType: 'image/webp', status: 'PENDING' })
  })

  it('refuses JPEG bytes stored as image/webp and deletes the object', async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)
    const presigned = await studentCaller.studentVerification.ktmPresign({
      contentType: 'image/webp',
      contentLength: SAMPLE_JPEG_BYTES.byteLength,
    })
    storage.putPrivate(presigned.key, SAMPLE_JPEG_BYTES, 'image/webp')

    const error = await captureError(
      studentCaller.studentVerification.ktmConfirm(await buildConfirmInput(presigned.key)),
    )

    expect(error?.code).toBe('BAD_REQUEST')
    expect(storage.hasPrivate(presigned.key)).toBe(false)
    expect(await prisma.studentDocument.count({ where: { userId: student.id } })).toBe(0)
  })
})

describe('ktmPresign rate limit', () => {
  it(
    'allows 10 per hour per user, then answers TOO_MANY_REQUESTS; other users and later windows are unaffected',
    async () => {
    const clock = { timeMs: INITIAL_CLOCK_MS }
    const limiter = new RateLimiter({ enabled: true, now: () => clock.timeMs })
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    const input = { contentType: 'image/jpeg' as const, contentLength: 100 }
    const firstCaller = callerFor(firstStudent.id, { limiter })

    for (let i = 0; i < 10; i++) {
      expect(
        await captureError(firstCaller.studentVerification.ktmPresign(input)),
        `call ${i + 1}`,
      ).toBeNull()
    }

    const limitError = await captureError(firstCaller.studentVerification.ktmPresign(input))

    expect([limitError?.code, limitError?.message]).toEqual([
      'TOO_MANY_REQUESTS',
      'Terlalu banyak unggahan KTM. Coba lagi dalam satu jam.',
    ])
    const secondCaller = callerFor(secondStudent.id, { limiter })
    expect(await captureError(secondCaller.studentVerification.ktmPresign(input))).toBeNull()

    clock.timeMs += ONE_HOUR_MS + 1

    expect(await captureError(firstCaller.studentVerification.ktmPresign(input))).toBeNull()
  })
})

describe('retention of APPROVED documents', () => {
  it(
    'purges an approved KTM photo 30 days after the decision but keeps the student verified',
    async () => {
    const student = await newStudent()
    const document = await createPendingDocument(student.id)
    const now = new Date('2026-12-01T05:00:00.000Z')

    await approveDocument(
      prisma,
      document.id,
      { reviewer: 'tester', validUntil: '2027-03-01' },
      now,
    )
    const approved = await prisma.studentDocument.findUniqueOrThrow({ where: { id: document.id } })

    expect(approved.status).toBe('APPROVED')
    expect(approved.deleteAfter?.toISOString()).toBe(
      new Date(now.getTime() + 30 * ONE_DAY_MS).toISOString(),
    )

    const day29 = new Date(now.getTime() + 29 * ONE_DAY_MS)
    const day31 = new Date(now.getTime() + 31 * ONE_DAY_MS)

    expect(await purgeStudentDocuments(prisma, storage, day29)).toBe(0)
    expect(storage.hasPrivate(document.key)).toBe(true)
    expect(await purgeStudentDocuments(prisma, storage, day31)).toBe(1)
    expect(storage.hasPrivate(document.key)).toBe(false)
    expect(
      (await prisma.studentDocument.findUniqueOrThrow({ where: { id: document.id } })).deletedAt,
    ).not.toBeNull()

    const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(user.campusVerifiedVia).toBe('KTM')
    expect(user.campusVerifiedUntil).not.toBeNull()
  })
})

describe('review of a deleted document', () => {
  it('refuses show, approve and reject once the photo is deleted', async () => {
    const student = await newStudent()
    const document = await createPendingDocument(student.id)
    await prisma.studentDocument.update({
      where: { id: document.id },
      data: { deletedAt: new Date() },
    })

    await expect(showDocument(prisma, storage, document.id)).rejects.toBeInstanceOf(ReviewError)
    await expect(
      approveDocument(prisma, document.id, {
        reviewer: 't',
        validUntil: addDays(todayWIB(new Date()), 30),
      }),
    ).rejects.toBeInstanceOf(ReviewError)
    await expect(
      rejectDocument(prisma, document.id, { reviewer: 't', reason: 'x' }),
    ).rejects.toBeInstanceOf(ReviewError)
    expect(
      (await prisma.studentDocument.findUniqueOrThrow({ where: { id: document.id } })).status,
    ).toBe('PENDING')
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: student.id } })).campusVerifiedVia,
    ).toBeNull()
  })
})

describe('students:review CLI', () => {
  it('lists pending, approves with a date, and rejects with a reason', async () => {
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    const firstDocument = await createPendingDocument(firstStudent.id)
    const secondDocument = await createPendingDocument(secondStudent.id, 'b')

    const listed = runReviewCli(['list'])

    expect(listed.status).toBe(0)
    expect(listed.output).toContain(firstDocument.id)
    expect(listed.output).toContain(secondDocument.id)

    const approved = runReviewCli([
      'approve',
      firstDocument.id,
      addDays(todayWIB(new Date()), 60),
    ])

    expect(approved.status).toBe(0)
    expect(approved.output).toContain(`Approved ${firstDocument.id}`)
    expect(
      await prisma.studentDocument.findUniqueOrThrow({ where: { id: firstDocument.id } }),
    ).toMatchObject({ status: 'APPROVED', reviewer: 'tester' })
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: firstStudent.id } })).campusVerifiedVia,
    ).toBe('KTM')

    const rejected = runReviewCli(['reject', secondDocument.id, 'Foto buram'])

    expect(rejected.status).toBe(0)
    expect(
      await prisma.studentDocument.findUniqueOrThrow({ where: { id: secondDocument.id } }),
    ).toMatchObject({ status: 'REJECTED', reason: 'Foto buram' })
    expect(runReviewCli(['list']).output).not.toContain(firstDocument.id)
  })

  it(
    'exits 1 for a bad, past or far date, an unknown or deleted document, and 2 on bad usage',
    async () => {
    const student = await newStudent()
    const document = await createPendingDocument(student.id)

    expect(runReviewCli(['approve', document.id, '2026-02-31']).status).toBe(1)
    expect(runReviewCli(['approve', document.id, addDays(todayWIB(new Date()), 400)]).status).toBe(
      1,
    )
    expect(runReviewCli(['approve', document.id, '2020-01-01']).status).toBe(1)
    expect(
      runReviewCli(['approve', 'no-such-id', addDays(todayWIB(new Date()), 30)]).status,
    ).toBe(1)
    expect(
      (await prisma.studentDocument.findUniqueOrThrow({ where: { id: document.id } })).status,
    ).toBe('PENDING')

    await prisma.studentDocument.update({
      where: { id: document.id },
      data: { deletedAt: new Date() },
    })
    const shown = runReviewCli(['show', document.id])

    expect(shown.status).toBe(1)
    expect(shown.output).toContain('sudah dihapus')
    expect(runReviewCli([]).status).toBe(2)
    expect(runReviewCli(['approve', document.id]).status).toBe(2)
  })
})
