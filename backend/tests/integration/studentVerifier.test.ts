import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import {
  applyVerification,
  getStudentVerificationStatus,
} from '../../src/studentVerification/verifier.ts'
import { newStudent, prisma } from '../helpers.ts'

const DAY_MS = 86_400_000
const NOW = new Date('2026-11-18T03:00:00Z')
const DEFAULT_PROVIDERS = { microsoft: true, google: false }

beforeEach(() => resetDb(prisma))

function findUserRow(id: string) {
  return prisma.user.findUniqueOrThrow({ where: { id } })
}

function applyStudentVerification(
  id: string,
  via: 'EMAIL' | 'MICROSOFT' | 'GOOGLE' | 'KTM',
  days: number,
  campusShortName?: string,
) {
  return prisma.$transaction(
    (tx) => applyVerification(
      tx,
      id,
      { via, until: new Date(NOW.getTime() + days * DAY_MS), campusShortName },
      NOW,
    ),
  )
}

describe('applyVerification', () => {
  it('writes via, until and campus (only when empty) on a first verification', async () => {
    const student = await newStudent()

    await applyStudentVerification(student.id, 'EMAIL', 365, 'BINUS')
    expect(await findUserRow(student.id)).toMatchObject(
      {
        campusVerifiedVia: 'EMAIL',
        campus: 'BINUS',
        campusEmailVerifiedAt: NOW,
        campusVerifiedUntil: new Date(NOW.getTime() + 365 * DAY_MS),
      },
    )

    await applyStudentVerification(student.id, 'EMAIL', 365, 'ITB')
    expect((await findUserRow(student.id)).campus).toBe('BINUS')
  })

  it('caps until at now + 365 days', async () => {
    const student = await newStudent()
    await applyStudentVerification(student.id, 'KTM', 900)
    expect((await findUserRow(student.id)).campusVerifiedUntil).toEqual(
      new Date(NOW.getTime() + 365 * DAY_MS),
    )
  })

  it('never shortens: a different, shorter method keeps via/until; same method or longer overwrites', async () => {
    const student = await newStudent()

    await applyStudentVerification(student.id, 'EMAIL', 300)
    await applyStudentVerification(student.id, 'KTM', 100)
    expect(await findUserRow(student.id)).toMatchObject(
      {
        campusVerifiedVia: 'EMAIL',
        campusVerifiedUntil: new Date(NOW.getTime() + 300 * DAY_MS),
      },
    )

    await applyStudentVerification(student.id, 'EMAIL', 100)
    expect((await findUserRow(student.id)).campusVerifiedUntil).toEqual(
      new Date(NOW.getTime() + 100 * DAY_MS),
    )

    await applyStudentVerification(student.id, 'GOOGLE', 200)
    expect(await findUserRow(student.id)).toMatchObject(
      {
        campusVerifiedVia: 'GOOGLE',
        campusVerifiedUntil: new Date(NOW.getTime() + 200 * DAY_MS),
      },
    )
  })

  it('keeps a legacy never-expiring verification against a different method, and writes once expired', async () => {
    const student = await newStudent()
    await prisma.user.update(
      {
        where: { id: student.id },
        data: {
          campusEmailVerifiedAt: new Date(NOW.getTime() - DAY_MS),
          campusVerifiedVia: 'EMAIL',
          campusVerifiedUntil: null,
        },
      },
    )

    await applyStudentVerification(student.id, 'KTM', 100)
    expect(await findUserRow(student.id)).toMatchObject(
      { campusVerifiedVia: 'EMAIL', campusVerifiedUntil: null },
    )

    await prisma.user.update(
      {
        where: { id: student.id },
        data: { campusVerifiedUntil: new Date(NOW.getTime() - DAY_MS) },
      },
    )
    await applyStudentVerification(student.id, 'KTM', 100)
    expect(await findUserRow(student.id)).toMatchObject(
      { campusVerifiedVia: 'KTM', campusVerifiedUntil: new Date(NOW.getTime() + 100 * DAY_MS) },
    )
  })
})

describe('getStudentVerificationStatus', () => {
  function getStatus(id: string, now = NOW) {
    return getStudentVerificationStatus(prisma, id, now, DEFAULT_PROVIDERS)
  }

  function createStudentDocument(
    userId: string,
    documentStatus: 'PENDING' | 'REJECTED' | 'APPROVED',
    createdAt: Date,
    extra: Record<string, unknown> = {},
  ) {
    return prisma.studentDocument.create(
      {
        data: {
          userId,
          key: `private/ktm/${userId}/${createdAt.getTime()}`,
          contentType: 'image/jpeg',
          status: documentStatus,
          consentAt: createdAt,
          createdAt,
          ...extra,
        },
      },
    )
  }

  it('walks NONE, PENDING, REJECTED, NONE (deleted), VERIFIED, EXPIRED', async () => {
    const student = await newStudent()
    expect(await getStatus(student.id)).toMatchObject(
      { state: 'NONE', via: null, until: null, reason: null, providers: DEFAULT_PROVIDERS },
    )

    const document = await createStudentDocument(
      student.id,
      'PENDING',
      new Date(NOW.getTime() - 2 * DAY_MS),
    )
    expect((await getStatus(student.id)).state).toBe('PENDING')

    await prisma.studentDocument.update(
      { where: { id: document.id }, data: { status: 'REJECTED', reason: 'Foto buram' } },
    )
    expect(await getStatus(student.id)).toMatchObject({ state: 'REJECTED', reason: 'Foto buram' })

    await prisma.studentDocument.update({ where: { id: document.id }, data: { deletedAt: NOW } })
    expect((await getStatus(student.id)).state).toBe('NONE')

    await applyStudentVerification(student.id, 'MICROSOFT', 100, 'BINUS')
    expect(await getStatus(student.id)).toMatchObject(
      {
        state: 'VERIFIED',
        via: 'MICROSOFT',
        campus: 'BINUS',
        until: new Date(NOW.getTime() + 100 * DAY_MS).toISOString(),
      },
    )
    expect(
      await getStatus(student.id, new Date(NOW.getTime() + 101 * DAY_MS)),
    ).toMatchObject({ state: 'EXPIRED', via: 'MICROSOFT' })
  })

  it('a rejected document older than a verification does not make the state REJECTED', async () => {
    const student = await newStudent()
    await createStudentDocument(
      student.id,
      'REJECTED',
      new Date(NOW.getTime() - 5 * DAY_MS),
      { reason: 'x' },
    )
    await applyStudentVerification(student.id, 'EMAIL', 10)

    const expiredStatus = await getStatus(student.id, new Date(NOW.getTime() + 11 * DAY_MS))

    expect(expiredStatus.state).toBe('EXPIRED')
  })
})
