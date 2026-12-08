import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { ownerAutoReviewSeconds } from '../../src/env.ts'
import { deleteUserOwnerDocuments, purgeOwnerDocuments } from '../../src/ownerDocRetention.ts'
import { autoReviewOwners } from '../../src/ownerVerification/autoReview.ts'
import {
  approveOwner,
  rejectOwner,
  resetOwner,
  ReviewError,
  showOwner,
} from '../../src/ownerVerification/review.ts'
import { callerFor, newStudent, prisma, storage } from '../helpers.ts'

beforeEach(() => resetDb(prisma))

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

async function captureError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise

    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

const errorCode = async (promise: Promise<unknown>) => (await captureError(promise))?.code

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
const PNG = new Uint8Array([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0,
  0,
  0,
  13,
  73,
  72,
  68,
  82,
])
const PDF = new TextEncoder().encode('%PDF-1.7\n%....')
const HTML = new TextEncoder().encode('<html><script>alert(1)</script>')

type DocumentKind =
  | 'KTP'
  | 'SHM'
  | 'SHGB'
  | 'AJB'
  | 'GIRIK'
  | 'SPPT_PBB'
  | 'SURAT_KUASA'
  | 'SURAT_KETERANGAN'

type UploadContentType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'image/avif'
  | 'image/heic'
  | 'image/heif'
  | 'image/bmp'
  | 'application/pdf'

async function createOwner(ownershipType: string | null = 'PEMILIK') {
  const student = await newStudent()
  await prisma.ownerProfile.create({ data: { userId: student.id, ownershipType } })

  return student.id
}

async function uploadDocument(
  userId: string,
  bytes: Uint8Array = JPEG,
  contentType: UploadContentType = 'image/jpeg',
) {
  const presigned = await callerFor(userId).ownerVerification.presign({
    kind: 'KTP',
    contentType,
    contentLength: bytes.byteLength,
  })
  storage.putPrivate(presigned.key, bytes, contentType)

  return presigned.key
}

async function submitDocuments(userId: string, kinds: DocumentKind[]) {
  const documents = await Promise.all(
    kinds.map(async (kind) => ({
      kind,
      key: await uploadDocument(
        userId,
        kind === 'KTP' ? JPEG : PDF,
        kind === 'KTP' ? 'image/jpeg' : 'application/pdf',
      ),
    })),
  )

  return callerFor(userId).ownerVerification.submit({ documents, consent: true })
}

const findOwnerProfile = (userId: string) =>
  prisma.ownerProfile.findUniqueOrThrow({ where: { userId } })

describe('ownerVerification.presign', () => {
  it('issues a key under private/owner-docs/<userId>/ and enforces type and size', async () => {
    const ownerId = await createOwner()
    const ownerCaller = callerFor(ownerId)

    const presigned = await ownerCaller.ownerVerification.presign({
      kind: 'KTP',
      contentType: 'application/pdf',
      contentLength: 1000,
    })

    expect(presigned.key).toMatch(new RegExp(`^private/owner-docs/${ownerId}/[0-9a-f-]{36}$`))
    expect(presigned.headers['Content-Type']).toBe('application/pdf')
    expect(
      await errorCode(
        ownerCaller.ownerVerification.presign({
          kind: 'KTP',
          contentType: 'image/jpeg',
          contentLength: 10_000_001,
        }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await errorCode(
        ownerCaller.ownerVerification.presign({
          kind: 'KTP',
          contentType: 'image/gif' as never,
          contentLength: 10,
        }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await errorCode(
        ownerCaller.ownerVerification.presign({
          kind: 'KTP',
          contentType: 'image/svg+xml' as never,
          contentLength: 10,
        }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      (
        await ownerCaller.ownerVerification.presign({
          kind: 'KTP',
          contentType: 'image/png',
          contentLength: 100,
        })
      ).key,
    ).toBeTruthy()
  })

  it('refuses a non-owner with an Indonesian message', async () => {
    const student = await newStudent()

    const presignError = await captureError(
      callerFor(student.id).ownerVerification.presign({
        kind: 'KTP',
        contentType: 'image/jpeg',
        contentLength: 10,
      }),
    )

    expect([presignError?.code, presignError?.message]).toEqual([
      'FORBIDDEN',
      'Fitur ini khusus pemilik kos.',
    ])
    expect(await errorCode(callerFor(student.id).ownerVerification.status())).toBe('FORBIDDEN')
  })
})

describe('ownerVerification.submit', () => {
  it('files the documents, moves to MENUNGGU and counts the attempt', async () => {
    const ownerId = await createOwner()

    const state = await submitDocuments(ownerId, ['KTP', 'SHM'])
    const submittedPairs = state.documents.map((doc) => [doc.kind, doc.status])
    const statusView = await callerFor(ownerId).ownerVerification.status()

    expect(state).toMatchObject({ status: 'MENUNGGU', attemptsLeft: 2, reason: null })
    expect(submittedPairs.sort()).toEqual([
      ['KTP', 'PENDING'],
      ['SHM', 'PENDING'],
    ])
    expect(await prisma.ownerDocument.count({ where: { userId: ownerId } })).toBe(2)
    expect(JSON.stringify(state)).not.toContain('private/')
    expect(JSON.stringify(statusView)).not.toContain('private/')
  })

  it('refuses another user\'s key and a key outside the prefix, without touching the object', async () => {
    const firstOwnerId = await createOwner()
    const secondOwnerId = await createOwner()
    const foreignKey = await uploadDocument(secondOwnerId)
    const ownKey = await uploadDocument(firstOwnerId)

    expect(
      await errorCode(
        callerFor(firstOwnerId).ownerVerification.submit({
          documents: [
            { kind: 'KTP', key: foreignKey },
            { kind: 'SHM', key: ownKey },
          ],
          consent: true,
        }),
      ),
    ).toBe('FORBIDDEN')
    expect(storage.hasPrivate(foreignKey)).toBe(true)
    expect(
      await errorCode(
        callerFor(firstOwnerId).ownerVerification.submit({
          documents: [
            { kind: 'KTP', key: 'private/ktm/x/y' },
            { kind: 'SHM', key: ownKey },
          ],
          consent: true,
        }),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await errorCode(
        callerFor(firstOwnerId).ownerVerification.submit({
          documents: [
            { kind: 'KTP', key: `private/owner-docs/${firstOwnerId}/../${secondOwnerId}/z` },
            { kind: 'SHM', key: ownKey },
          ],
          consent: true,
        }),
      ),
    ).toBe('FORBIDDEN')
  })

  it('accepts PNG documents with valid magic bytes', async () => {
    const ownerId = await createOwner()
    const ktpKey = await uploadDocument(ownerId, PNG, 'image/png')
    const shmKey = await uploadDocument(ownerId, PDF, 'application/pdf')

    const state = await callerFor(ownerId).ownerVerification.submit({
      documents: [
        { kind: 'KTP', key: ktpKey },
        { kind: 'SHM', key: shmKey },
      ],
      consent: true,
    })

    expect(state.status).toBe('MENUNGGU')
  })

  it('refuses a bad signature and deletes the object', async () => {
    const ownerId = await createOwner()
    const invalidKey = await uploadDocument(ownerId, HTML, 'image/jpeg')
    const validKey = await uploadDocument(ownerId, PDF, 'application/pdf')

    expect(
      await errorCode(
        callerFor(ownerId).ownerVerification.submit({
          documents: [
            { kind: 'KTP', key: invalidKey },
            { kind: 'SHM', key: validKey },
          ],
          consent: true,
        }),
      ),
    ).toBe('BAD_REQUEST')
    expect(storage.hasPrivate(invalidKey)).toBe(false)

    const fakePdfKey = await uploadDocument(ownerId, JPEG, 'application/pdf')

    expect(
      await errorCode(
        callerFor(ownerId).ownerVerification.submit({
          documents: [
            { kind: 'KTP', key: fakePdfKey },
            { kind: 'SHM', key: validKey },
          ],
          consent: true,
        }),
      ),
    ).toBe('BAD_REQUEST')
    expect((await findOwnerProfile(ownerId)).verificationStatus).toBe('BELUM_KIRIM')
  })

  it('refuses a missing upload', async () => {
    const ownerId = await createOwner()
    const uploadedKey = await uploadDocument(ownerId)

    const submitCode = await errorCode(
      callerFor(ownerId).ownerVerification.submit({
        documents: [
          { kind: 'KTP', key: uploadedKey },
          { kind: 'SHM', key: `private/owner-docs/${ownerId}/never` },
        ],
        consent: true,
      }),
    )

    expect(submitCode).toBe('BAD_REQUEST')
  })

  it.each([
    ['PEMILIK', ['KTP'], false],
    ['PEMILIK', ['KTP', 'SURAT_KUASA'], false],
    ['PEMILIK', ['KTP', 'SPPT_PBB'], true],
    ['PENGELOLA_KUASA', ['KTP', 'SHM'], false],
    ['PENGELOLA_KUASA', ['KTP', 'SURAT_KUASA'], false],
    ['PENGELOLA_KUASA', ['KTP', 'GIRIK', 'SURAT_KUASA'], true],
    ['LAINNYA', ['KTP', 'SHM'], false],
    ['LAINNYA', ['KTP', 'SURAT_KETERANGAN'], true],
  ] as [string, DocumentKind[], boolean][])(
    'validates document requirements for %s with %j -> %s',
    async (role, kinds, isAllowed) => {
      const ownerId = await createOwner(role)
      const documents = await Promise.all(
        kinds.map(async (kind) => ({ kind, key: await uploadDocument(ownerId) })),
      )

      const submitError = await captureError(
        callerFor(ownerId).ownerVerification.submit({ documents, consent: true }),
      )

      if (isAllowed) {
        expect(submitError).toBeNull()
      } else {
        expect(submitError?.code).toBe('BAD_REQUEST')
      }
    },
  )

  it('refuses while MENUNGGU and after DISETUJUI', async () => {
    const ownerId = await createOwner()
    await submitDocuments(ownerId, ['KTP', 'SHM'])

    expect(await errorCode(submitDocuments(ownerId, ['KTP', 'SHM']))).toBe('CONFLICT')
    expect(
      await errorCode(
        callerFor(ownerId).ownerVerification.presign({
          kind: 'KTP',
          contentType: 'image/jpeg',
          contentLength: 5,
        }),
      ),
    ).toBe('CONFLICT')

    await approveOwner(prisma, ownerId, { reviewer: 't' })

    expect(await errorCode(submitDocuments(ownerId, ['KTP', 'SHM']))).toBe('PRECONDITION_FAILED')
  })

  it('refuses the 4th attempt, and reset gives attempts back', async () => {
    const ownerId = await createOwner()

    for (let i = 0; i < 3; i++) {
      await submitDocuments(ownerId, ['KTP', 'SHM'])
      await rejectOwner(prisma, ownerId, { reviewer: 't', code: 'DOKUMEN_TIDAK_SESUAI' })
    }

    const status = await callerFor(ownerId).ownerVerification.status()
    const fourthAttemptError = await captureError(submitDocuments(ownerId, ['KTP', 'SHM']))

    expect([status.status, status.attemptsLeft]).toEqual(['DITOLAK', 0])
    expect(fourthAttemptError?.code).toBe('FORBIDDEN')
    expect((await findOwnerProfile(ownerId)).verificationAttempts).toBe(3)

    await resetOwner(prisma, ownerId)

    expect((await callerFor(ownerId).ownerVerification.status()).attemptsLeft).toBe(3)
    expect((await submitDocuments(ownerId, ['KTP', 'SHM'])).status).toBe('MENUNGGU')
  })

  it('a resubmit after DITOLAK sends only the replacement; the approved document is kept', async () => {
    const ownerId = await createOwner()
    await submitDocuments(ownerId, ['KTP', 'SHM'])
    await rejectOwner(prisma, ownerId, { reviewer: 't', code: 'KTP_BURAM' })

    const rejected = await callerFor(ownerId).ownerVerification.status()
    const rejectedPairs = rejected.documents.map((doc) => [doc.kind, doc.status])

    expect(rejected.status).toBe('DITOLAK')
    expect(rejected.reason).toContain('KTP')
    expect(rejectedPairs.sort()).toEqual([
      ['KTP', 'REJECTED'],
      ['SHM', 'APPROVED'],
    ])
    expect(await errorCode(submitDocuments(ownerId, ['SHM']))).toBe('BAD_REQUEST')
    expect(await errorCode(submitDocuments(ownerId, ['SURAT_KUASA']))).toBe('BAD_REQUEST')

    const afterResubmit = await submitDocuments(ownerId, ['KTP'])
    const resubmittedPairs = afterResubmit.documents.map((doc) => [doc.kind, doc.status])

    expect(afterResubmit.status).toBe('MENUNGGU')
    expect(afterResubmit.attemptsLeft).toBe(1)
    expect(resubmittedPairs.sort()).toEqual([
      ['KTP', 'PENDING'],
      ['SHM', 'APPROVED'],
    ])

    await approveOwner(prisma, ownerId, { reviewer: 't' })
    const approvedStatus = await callerFor(ownerId).ownerVerification.status()

    expect(approvedStatus.documents.every((doc) => doc.status === 'APPROVED')).toBe(true)
  })
})

describe('review: approve, reject, reset', () => {
  it('approve sets DISETUJUI, approvedAt once, deleteAfter = decision + 90 d, and queues one Indonesian email', async () => {
    const ownerId = await createOwner()
    await submitDocuments(ownerId, ['KTP', 'SHM'])
    const now = new Date('2026-12-01T03:00:00.000Z')

    await approveOwner(prisma, ownerId, { reviewer: 'tester' }, now)
    const ownerProfile = await findOwnerProfile(ownerId)
    const docs = await prisma.ownerDocument.findMany({ where: { userId: ownerId } })
    const user = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } })
    const mails = await prisma.emailOutbox.findMany({
      where: { to: user.email, template: 'owner-approved' },
    })
    const approvalMail = requireValue(mails[0], 'owner approved email')

    expect([ownerProfile.verificationStatus, ownerProfile.approvedAt?.toISOString()]).toEqual([
      'DISETUJUI',
      now.toISOString(),
    ])
    expect(
      docs.every(
        (doc) =>
          doc.status === 'APPROVED' &&
          doc.reviewer === 'tester' &&
          doc.deleteAfter?.toISOString() === '2027-03-01T03:00:00.000Z',
      ),
    ).toBe(true)
    expect(mails).toHaveLength(1)
    expect(JSON.stringify(approvalMail.payload)).not.toMatch(/KTP|SHM|private/)
    await expect(approveOwner(prisma, ownerId, { reviewer: 'x' })).rejects.toBeInstanceOf(
      ReviewError,
    )
    await expect(
      rejectOwner(prisma, ownerId, { reviewer: 'x', code: 'KTP_BURAM' }),
    ).rejects.toBeInstanceOf(ReviewError)
  })

  it('approve keeps an existing approvedAt', async () => {
    const ownerId = await createOwner()
    const earlier = new Date('2026-01-01T00:00:00.000Z')
    await prisma.ownerProfile.update({
      where: { userId: ownerId },
      data: { approvedAt: earlier },
    })
    await submitDocuments(ownerId, ['KTP', 'SHM'])

    await approveOwner(prisma, ownerId, { reviewer: 't' })

    expect((await findOwnerProfile(ownerId)).approvedAt?.toISOString()).toBe(earlier.toISOString())
  })

  it('reject sets DITOLAK with the code copy and marks the named documents', async () => {
    const ownerId = await createOwner('PENGELOLA_KUASA')
    await submitDocuments(ownerId, ['KTP', 'SHM', 'SURAT_KUASA'])

    await rejectOwner(prisma, ownerId, {
      reviewer: 't',
      code: 'KUASA_TIDAK_ADA',
      note: 'tanda tangan kosong',
    })
    const ownerProfile = await findOwnerProfile(ownerId)
    const docs = await prisma.ownerDocument.findMany({ where: { userId: ownerId } })
    const docStatuses = docs.map((doc) => [doc.kind, doc.status])

    expect(ownerProfile.verificationStatus).toBe('DITOLAK')
    expect(ownerProfile.verificationReason).toContain('Surat kuasa')
    expect(ownerProfile.verificationReason).toContain('tanda tangan kosong')
    expect(docStatuses.sort()).toEqual([
      ['KTP', 'APPROVED'],
      ['SHM', 'APPROVED'],
      ['SURAT_KUASA', 'REJECTED'],
    ])
    expect(docs.every((doc) => doc.deleteAfter !== null)).toBe(true)
    expect(await prisma.emailOutbox.count({ where: { template: 'owner-rejected' } })).toBe(1)
    await expect(
      rejectOwner(prisma, ownerId, { reviewer: 't', code: 'NOPE' as never }),
    ).rejects.toBeInstanceOf(ReviewError)
  })

  it('reject with explicit kinds, and without a hint rejects everything', async () => {
    const firstOwnerId = await createOwner()
    await submitDocuments(firstOwnerId, ['KTP', 'SHM'])
    await rejectOwner(prisma, firstOwnerId, {
      reviewer: 't',
      code: 'NAMA_TIDAK_SAMA',
      kinds: ['SHM'],
    })
    const firstDocs = await prisma.ownerDocument.findMany({ where: { userId: firstOwnerId } })
    const firstDocStatuses = firstDocs.map((doc) => [doc.kind, doc.status])

    expect(firstDocStatuses.sort()).toEqual([
      ['KTP', 'APPROVED'],
      ['SHM', 'REJECTED'],
    ])

    const secondOwnerId = await createOwner()
    await submitDocuments(secondOwnerId, ['KTP', 'SHM'])
    await rejectOwner(prisma, secondOwnerId, { reviewer: 't', code: 'DOKUMEN_TIDAK_SESUAI' })
    const secondDocs = await prisma.ownerDocument.findMany({ where: { userId: secondOwnerId } })

    expect(secondDocs.every((doc) => doc.status === 'REJECTED')).toBe(true)
  })

  it('show returns a 120 s link per document, and only for an existing owner', async () => {
    const ownerId = await createOwner()
    await submitDocuments(ownerId, ['KTP', 'SHM'])

    const shown = await showOwner(prisma, storage, ownerId)

    expect(shown.documents).toHaveLength(2)

    for (const doc of shown.documents) {
      expect(doc.url).toContain('/api/dev-private/private/owner-docs/')
    }

    await expect(showOwner(prisma, storage, 'nobody')).rejects.toBeInstanceOf(ReviewError)
  })
})

describe('retention and auto-review', () => {
  it('purges due files, sets deletedAt, and leaves others alone', async () => {
    const ownerId = await createOwner()
    await submitDocuments(ownerId, ['KTP', 'SHM'])
    const decided = new Date('2026-12-01T00:00:00.000Z')
    await approveOwner(prisma, ownerId, { reviewer: 't' }, decided)
    const docs = await prisma.ownerDocument.findMany({ where: { userId: ownerId } })

    expect(await purgeOwnerDocuments(prisma, storage, new Date('2027-02-28T00:00:00.000Z'))).toBe(0)
    expect(docs.every((doc) => storage.hasPrivate(doc.key))).toBe(true)

    expect(await purgeOwnerDocuments(prisma, storage, new Date('2027-03-02T00:00:00.000Z'))).toBe(2)
    expect(docs.some((doc) => storage.hasPrivate(doc.key))).toBe(false)

    const purgedDocs = await prisma.ownerDocument.findMany({ where: { userId: ownerId } })
    expect(purgedDocs.every((doc) => doc.deletedAt !== null)).toBe(true)
    expect((await callerFor(ownerId).ownerVerification.status()).documents).toEqual([])
  })

  it('deleteUserOwnerDocuments removes every object of the user', async () => {
    const ownerId = await createOwner()
    await submitDocuments(ownerId, ['KTP', 'SHM'])
    const docs = await prisma.ownerDocument.findMany({ where: { userId: ownerId } })
    const keys = docs.map((doc) => doc.key)

    const deletedCount = await deleteUserOwnerDocuments(prisma, storage, ownerId)

    expect(deletedCount).toBe(2)
    expect(keys.some((key) => storage.hasPrivate(key))).toBe(false)
  })

  it('auto-review approves only owners whose submit is old enough', async () => {
    const ownerId = await createOwner()
    await submitDocuments(ownerId, ['KTP', 'SHM'])
    const startMs = Date.now()

    await autoReviewOwners(prisma, 60, new Date(startMs + 30_000))
    expect((await findOwnerProfile(ownerId)).verificationStatus).toBe('MENUNGGU')

    expect(
      await autoReviewOwners(prisma, 60, new Date(startMs + 61_000)),
    ).toBeGreaterThanOrEqual(1)
    const ownerProfile = await findOwnerProfile(ownerId)
    const reviewedDoc = await prisma.ownerDocument.findFirstOrThrow({ where: { userId: ownerId } })

    expect([ownerProfile.verificationStatus, ownerProfile.approvedAt !== null]).toEqual([
      'DISETUJUI',
      true,
    ])
    expect(reviewedDoc.reviewer).toBe('auto-review')
    expect(await autoReviewOwners(prisma, 60, new Date(startMs + 120_000))).toBe(0)
  })

  it('parses OWNER_AUTO_REVIEW_SECONDS: unset = off, positive integers only', () => {
    expect(ownerAutoReviewSeconds({})).toBeNull()
    expect(ownerAutoReviewSeconds({ OWNER_AUTO_REVIEW_SECONDS: '' })).toBeNull()
    expect(ownerAutoReviewSeconds({ OWNER_AUTO_REVIEW_SECONDS: '45' })).toBe(45)
    expect(() => ownerAutoReviewSeconds({ OWNER_AUTO_REVIEW_SECONDS: '0' })).toThrow()
    expect(() => ownerAutoReviewSeconds({ OWNER_AUTO_REVIEW_SECONDS: 'abc' })).toThrow()
  })
})
