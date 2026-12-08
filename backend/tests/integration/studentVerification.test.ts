import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { approveDocument, rejectDocument } from '../../src/studentVerification/review.ts'
import { DEMO_STUDENT_ID, callerFor, newStudent, prisma, storage } from '../helpers.ts'

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
const PNG_BYTES = new Uint8Array(
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82],
)
const AVIF_BYTES = new Uint8Array(
  [0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0],
)
const HEIC_BYTES = new Uint8Array(
  [0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0],
)
const BMP_BYTES = new Uint8Array([0x42, 0x4d, 0x36, 0, 0, 0, 0, 0, 0, 0, 0x36, 0, 0, 0, 0x28, 0])
const HTML_BYTES = new TextEncoder().encode('<html><script>alert(1)</script>')

type KtmContentType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'image/avif'
  | 'image/heic'
  | 'image/heif'
  | 'image/bmp'

beforeEach(() => resetDb(prisma))

async function catchTrpcError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

async function getErrorCode(promise: Promise<unknown>) {
  const error = await catchTrpcError(promise)
  return error?.code
}

async function getFirstCampusId() {
  const campus = await prisma.campus.findFirstOrThrow({ orderBy: { id: 'asc' } })
  return campus.id
}

async function buildConfirmInput(key: string) {
  return {
    key,
    campusId: await getFirstCampusId(),
    nim: '2501234567',
    nameOnCard: 'Tester Satu',
    consent: true as const,
  }
}

async function uploadKtm(
  userId: string,
  bytes: Uint8Array = JPEG_BYTES,
  contentType: KtmContentType = 'image/jpeg',
) {
  const presigned = await callerFor(userId).studentVerification.ktmPresign(
    { contentType, contentLength: bytes.byteLength },
  )
  storage.putPrivate(presigned.key, bytes, contentType)
  return presigned.key
}

async function submitKtm(userId: string) {
  const key = await uploadKtm(userId)
  const status = await callerFor(userId).studentVerification.ktmConfirm(
    await buildConfirmInput(key),
  )
  const document = await prisma.studentDocument.findFirstOrThrow({ where: { userId, key } })

  return { key, status, document }
}

describe('studentVerification.ktmPresign', () => {
  it('issues a key under private/ktm/<userId>/ and enforces the type and size limits', async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    const presigned = await studentCaller.studentVerification.ktmPresign(
      { contentType: 'image/jpeg', contentLength: 1000 },
    )

    expect(presigned.key).toMatch(new RegExp(`^private/ktm/${student.id}/[0-9a-f-]{36}\\.jpg$`))
    expect(presigned.headers['Content-Type']).toBe('image/jpeg')
    expect(
      (await studentCaller.studentVerification.ktmPresign(
        { contentType: 'image/webp', contentLength: 3_000_000 },
      )).key,
    ).toMatch(/\.webp$/)
    expect(
      (await studentCaller.studentVerification.ktmPresign(
        { contentType: 'image/png', contentLength: 1000 },
      )).key,
    ).toMatch(/\.png$/)
    expect(
      (await studentCaller.studentVerification.ktmPresign(
        { contentType: 'image/avif', contentLength: 1000 },
      )).key,
    ).toMatch(/\.avif$/)
    expect(
      (await studentCaller.studentVerification.ktmPresign(
        { contentType: 'image/heic', contentLength: 1000 },
      )).key,
    ).toMatch(/\.heic$/)
    expect(
      (await studentCaller.studentVerification.ktmPresign(
        { contentType: 'image/bmp', contentLength: 1000 },
      )).key,
    ).toMatch(/\.bmp$/)
    expect(
      await getErrorCode(
        studentCaller.studentVerification.ktmPresign(
          { contentType: 'image/jpeg', contentLength: 3_000_001 },
        ),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(
        studentCaller.studentVerification.ktmPresign(
          { contentType: 'image/jpeg', contentLength: 0 },
        ),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(
        studentCaller.studentVerification.ktmPresign(
          { contentType: 'image/gif' as never, contentLength: 10 },
        ),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(
        studentCaller.studentVerification.ktmPresign(
          { contentType: 'image/svg+xml' as never, contentLength: 10 },
        ),
      ),
    ).toBe('BAD_REQUEST')
  })

  it('refuses demo users, verified users and users with a PENDING document', async () => {
    const presignInput = { contentType: 'image/jpeg' as const, contentLength: 100 }

    expect(
      await getErrorCode(
        callerFor(DEMO_STUDENT_ID, { isDemo: true }).studentVerification.ktmPresign(presignInput),
      ),
    ).toBe('FORBIDDEN')

    const verifiedStudent = await newStudent()
    const now = new Date()
    await prisma.user.update(
      {
        where: { id: verifiedStudent.id },
        data: {
          campusEmailVerifiedAt: now,
          campusVerifiedVia: 'EMAIL',
          campusVerifiedUntil: new Date(now.getTime() + DAY_MS * 30),
        },
      },
    )
    const verifiedError = await catchTrpcError(
      callerFor(verifiedStudent.id).studentVerification.ktmPresign(presignInput),
    )
    expect([verifiedError?.code, verifiedError?.message]).toEqual(
      ['PRECONDITION_FAILED', 'Status mahasiswa Anda sudah terverifikasi.'],
    )

    const pendingStudent = await newStudent()
    await submitKtm(pendingStudent.id)
    const pendingError = await catchTrpcError(
      callerFor(pendingStudent.id).studentVerification.ktmPresign(presignInput),
    )
    expect([pendingError?.code, pendingError?.message]).toEqual(
      ['CONFLICT', 'KTM Anda sedang ditinjau.'],
    )
  })

  it('lets an expired user upload again', async () => {
    const student = await newStudent()
    await prisma.user.update(
      {
        where: { id: student.id },
        data: {
          campusEmailVerifiedAt: new Date('2025-01-01'),
          campusVerifiedVia: 'EMAIL',
          campusVerifiedUntil: new Date('2025-06-01'),
        },
      },
    )

    const presigned = await callerFor(student.id).studentVerification.ktmPresign(
      { contentType: 'image/jpeg', contentLength: 100 },
    )

    expect(presigned.key).toBeTruthy()
  })
})

describe('studentVerification.ktmConfirm', () => {
  it('refuses another user\'s key and leaves the object alone', async () => {
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    const key = await uploadKtm(firstStudent.id)

    expect(
      await getErrorCode(
        callerFor(secondStudent.id).studentVerification.ktmConfirm(await buildConfirmInput(key)),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await getErrorCode(
        callerFor(secondStudent.id).studentVerification.ktmConfirm(
          await buildConfirmInput(`private/ktm/${secondStudent.id}/../${firstStudent.id}/x.jpg`),
        ),
      ),
    ).toBe('FORBIDDEN')
    expect(storage.hasPrivate(key)).toBe(true)
    expect(await prisma.studentDocument.count()).toBe(0)
  })

  it('refuses a missing object, an unknown campus and no consent', async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)
    const missingKey = `private/ktm/${student.id}/00000000-0000-0000-0000-000000000000.jpg`

    expect(
      await getErrorCode(
        studentCaller.studentVerification.ktmConfirm(await buildConfirmInput(missingKey)),
      ),
    ).toBe('BAD_REQUEST')

    const key = await uploadKtm(student.id)
    expect(
      await getErrorCode(
        studentCaller.studentVerification.ktmConfirm(
          { ...(await buildConfirmInput(key)), campusId: 'nope' },
        ),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(
        studentCaller.studentVerification.ktmConfirm(
          { ...(await buildConfirmInput(key)), consent: false as never },
        ),
      ),
    ).toBe('BAD_REQUEST')
    expect(await prisma.studentDocument.count()).toBe(0)
  })

  it('refuses a bad signature and deletes the object', async () => {
    const student = await newStudent()
    const key = await uploadKtm(student.id, HTML_BYTES)

    const errorCode = await getErrorCode(
      callerFor(student.id).studentVerification.ktmConfirm(await buildConfirmInput(key)),
    )

    expect(errorCode).toBe('BAD_REQUEST')
    expect(storage.hasPrivate(key)).toBe(false)
    expect(await prisma.studentDocument.count()).toBe(0)
  })

  it('refuses an oversize or wrongly typed object and deletes it', async () => {
    const student = await newStudent()
    const oversizeBytes = new Uint8Array(3_000_001)
    oversizeBytes.set(JPEG_BYTES)
    const oversizeKey = `private/ktm/${student.id}/33333333-3333-3333-3333-333333333333.jpg`
    storage.putPrivate(oversizeKey, oversizeBytes, 'image/jpeg')

    expect(
      await getErrorCode(
        callerFor(student.id).studentVerification.ktmConfirm(await buildConfirmInput(oversizeKey)),
      ),
    ).toBe('BAD_REQUEST')
    expect(storage.hasPrivate(oversizeKey)).toBe(false)

    const wrongTypeKey = `private/ktm/${student.id}/11111111-1111-1111-1111-111111111111.jpg`
    storage.putPrivate(wrongTypeKey, JPEG_BYTES, 'image/gif')
    expect(
      await getErrorCode(
        callerFor(student.id).studentVerification.ktmConfirm(await buildConfirmInput(wrongTypeKey)),
      ),
    ).toBe('BAD_REQUEST')
    expect(storage.hasPrivate(wrongTypeKey)).toBe(false)
  })

  it('creates a PENDING document, never returns the key, and refuses a second PENDING', async () => {
    const student = await newStudent()

    const { key, status, document } = await submitKtm(student.id)

    expect(document).toMatchObject(
      {
        kind: 'KTM',
        status: 'PENDING',
        nim: '2501234567',
        nameOnCard: 'Tester Satu',
        contentType: 'image/jpeg',
      },
    )
    expect(document.consentAt).toBeInstanceOf(Date)
    expect(status.state).toBe('PENDING')
    expect(JSON.stringify(status)).not.toContain(key)
    expect(JSON.stringify(status)).not.toContain('private/')

    const secondKey = `private/ktm/${student.id}/44444444-4444-4444-4444-444444444444.jpg`
    storage.putPrivate(secondKey, JPEG_BYTES, 'image/jpeg')
    expect(
      await getErrorCode(
        callerFor(student.id).studentVerification.ktmConfirm(await buildConfirmInput(secondKey)),
      ),
    ).toBe('CONFLICT')
    expect(await prisma.studentDocument.count({ where: { userId: student.id } })).toBe(1)
  })

  it('accepts PNG, AVIF, HEIC and BMP with valid magic bytes and refuses mismatched signatures', async () => {
    const validFormats = [
      ['image/png', PNG_BYTES],
      ['image/avif', AVIF_BYTES],
      ['image/heic', HEIC_BYTES],
      ['image/bmp', BMP_BYTES],
    ] as const

    for (const [contentType, bytes] of validFormats) {
      const student = await newStudent()
      const key = await uploadKtm(student.id, bytes, contentType)
      const status = await callerFor(student.id).studentVerification.ktmConfirm(
        await buildConfirmInput(key),
      )
      expect(status.state, contentType).toBe('PENDING')
    }

    const student = await newStudent()
    const badPngKey = await uploadKtm(student.id, JPEG_BYTES, 'image/png')
    expect(
      await getErrorCode(
        callerFor(student.id).studentVerification.ktmConfirm(await buildConfirmInput(badPngKey)),
      ),
    ).toBe('BAD_REQUEST')
    expect(storage.hasPrivate(badPngKey)).toBe(false)
  })

  it('refuses demo users', async () => {
    const key = `private/ktm/${DEMO_STUDENT_ID}/22222222-2222-2222-2222-222222222222.jpg`
    expect(
      await getErrorCode(
        callerFor(
          DEMO_STUDENT_ID,
          { isDemo: true },
        ).studentVerification.ktmConfirm(await buildConfirmInput(key)),
      ),
    ).toBe('FORBIDDEN')
  })
})

describe('studentVerification.status', () => {
  it('shows only the caller\'s own state and never a key', async () => {
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    const { key } = await submitKtm(firstStudent.id)

    const secondStatus = await callerFor(secondStudent.id).studentVerification.status()
    const firstStatus = await callerFor(firstStudent.id).studentVerification.status()

    expect(secondStatus.state).toBe('NONE')
    expect(secondStatus.reason).toBeNull()
    expect(firstStatus.state).toBe('PENDING')
    expect(JSON.stringify([firstStatus, secondStatus])).not.toContain(key)
  })
})

describe('studentVerification.ktmWithdraw', () => {
  it('deletes the object and closes a PENDING document', async () => {
    const student = await newStudent()
    const { key, document } = await submitKtm(student.id)

    const status = await callerFor(student.id).studentVerification.ktmWithdraw()

    expect(storage.hasPrivate(key)).toBe(false)
    const documentRow = await prisma.studentDocument.findUniqueOrThrow(
      { where: { id: document.id } },
    )
    expect(documentRow).toMatchObject({ status: 'REJECTED', reason: 'Ditarik oleh pengguna' })
    expect(documentRow.deletedAt).toBeInstanceOf(Date)
    expect(documentRow.decidedAt).toBeInstanceOf(Date)
    expect(status.state).toBe('NONE')
    const nextPresign = await callerFor(student.id).studentVerification.ktmPresign(
      { contentType: 'image/jpeg', contentLength: 100 },
    )
    expect(nextPresign.key).toBeTruthy()
  })

  it('deletes the photo of a decided document without changing its status, and is a no-op with nothing', async () => {
    const student = await newStudent()
    const { key, document } = await submitKtm(student.id)
    await rejectDocument(prisma, document.id, { reviewer: 'op', reason: 'Buram' })

    await callerFor(student.id).studentVerification.ktmWithdraw()

    expect(storage.hasPrivate(key)).toBe(false)
    expect(
      await prisma.studentDocument.findUniqueOrThrow({ where: { id: document.id } }),
    ).toMatchObject({ status: 'REJECTED', reason: 'Buram' })
    await expect(callerFor(student.id).studentVerification.ktmWithdraw()).resolves.toBeTruthy()
  })
})

describe('review: approve and reject', () => {
  const NOW = new Date('2026-11-18T03:00:00.000Z')

  function formatWibDate(daysOffset: number) {
    return new Date(NOW.getTime() + daysOffset * DAY_MS + 7 * HOUR_MS).toISOString().slice(0, 10)
  }

  it('approve verifies the user via KTM until the end of the chosen day, and sets the retention date', async () => {
    const student = await newStudent()
    const { document } = await submitKtm(student.id)
    const chosenDay = formatWibDate(200)

    const approval = await approveDocument(
      prisma,
      document.id,
      { reviewer: 'op', validUntil: chosenDay },
      NOW,
    )

    expect(approval.until.toISOString()).toBe(
      new Date(`${chosenDay}T23:59:59.999+07:00`).toISOString(),
    )
    const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(user).toMatchObject({ campusVerifiedVia: 'KTM' })
    expect(user.campusVerifiedUntil?.getTime()).toBe(approval.until.getTime())
    expect(user.campusEmailVerifiedAt).toEqual(NOW)
    const documentRow = await prisma.studentDocument.findUniqueOrThrow(
      { where: { id: document.id } },
    )
    expect(documentRow).toMatchObject({ status: 'APPROVED', reviewer: 'op' })
    expect(documentRow.deleteAfter?.getTime()).toBe(NOW.getTime() + 30 * DAY_MS)
    const status = await callerFor(student.id).studentVerification.status()
    expect(status).toMatchObject({ state: 'VERIFIED', via: 'KTM' })
  })

  it('refuses a past date, a date over 365 days away, a bad format, and deciding twice', async () => {
    const student = await newStudent()
    const { document } = await submitKtm(student.id)

    await expect(
      approveDocument(prisma, document.id, { reviewer: 'op', validUntil: formatWibDate(-1) }, NOW),
    ).rejects.toThrow()
    await expect(
      approveDocument(prisma, document.id, { reviewer: 'op', validUntil: formatWibDate(366) }, NOW),
    ).rejects.toThrow()
    await expect(
      approveDocument(prisma, document.id, { reviewer: 'op', validUntil: '18-11-2027' }, NOW),
    ).rejects.toThrow()

    expect(
      await prisma.studentDocument.findUniqueOrThrow({ where: { id: document.id } }),
    ).toMatchObject({ status: 'PENDING' })
    const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(user.campusVerifiedVia).toBeNull()

    await approveDocument(
      prisma,
      document.id,
      { reviewer: 'op', validUntil: formatWibDate(100) },
      NOW,
    )
    await expect(
      approveDocument(prisma, document.id, { reviewer: 'op', validUntil: formatWibDate(100) }, NOW),
    ).rejects.toThrow()
    await expect(
      rejectDocument(prisma, document.id, { reviewer: 'op', reason: 'x' }, NOW),
    ).rejects.toThrow()
  })

  it('reject needs a reason, stores it and shows it in the status', async () => {
    const student = await newStudent()
    const { document } = await submitKtm(student.id)

    await expect(
      rejectDocument(prisma, document.id, { reviewer: 'op', reason: '  ' }, NOW),
    ).rejects.toThrow()
    await rejectDocument(prisma, document.id, { reviewer: 'op', reason: 'Foto buram' }, NOW)

    const documentRow = await prisma.studentDocument.findUniqueOrThrow(
      { where: { id: document.id } },
    )
    expect(documentRow).toMatchObject({ status: 'REJECTED', reason: 'Foto buram', reviewer: 'op' })
    expect(documentRow.deleteAfter?.getTime()).toBe(NOW.getTime() + 30 * DAY_MS)
    expect(
      await callerFor(student.id).studentVerification.status(),
    ).toMatchObject({ state: 'REJECTED', reason: 'Foto buram' })
  })
})
