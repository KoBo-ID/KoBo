import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { demoIsolationOn } from '../../src/demoIsolation.ts'
import { authEnv } from '../../src/env.ts'
import { storageFromEnv } from '../../src/storage.ts'
import { approveDocument, ReviewError } from '../../src/studentVerification/review.ts'
import {
  callerFor,
  newStudent,
  nextIp,
  prisma,
  registerAndSignIn,
  request,
  secret,
  storage,
} from '../helpers.ts'

const INTERLEAVE_ROUNDS = 12
const VERIFICATION_DAYS = 30
const MS_PER_DAY = 86_400_000
const CONCURRENT_CAMPUS_REQUESTS = 3
const MIN_SECRET_LENGTH_BELOW_LIMIT = 31
const OVER_LONG_CAMPUS_LENGTH = 81

beforeEach(() => resetDb(prisma))

const NOW = new Date('2026-11-19T03:00:00.000Z')
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])

async function captureError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error) {
    return error as TRPCError
  }
}

const getFirstCampusId = async () => {
  const campus = await prisma.campus.findFirstOrThrow({ orderBy: { id: 'asc' } })
  return campus.id
}
const buildConfirmInput = async (key: string) => ({
  key,
  campusId: await getFirstCampusId(),
  nim: '2501234567',
  nameOnCard: 'Tester Satu',
  consent: true as const,
})

async function upload(userId: string) {
  const presigned = await callerFor(userId).studentVerification.ktmPresign({
    contentType: 'image/jpeg',
    contentLength: JPEG.byteLength,
  })
  storage.putPrivate(presigned.key, JPEG, 'image/jpeg')
  return presigned.key
}

async function seedDocument(userId: string, status: 'PENDING' | 'REJECTED' | 'APPROVED') {
  const key = `private/ktm/${userId}/${crypto.randomUUID()}.jpg`
  storage.putPrivate(key, JPEG, 'image/jpeg')
  return prisma.studentDocument.create({
    data: { userId, key, contentType: 'image/jpeg', status, consentAt: NOW },
  })
}

describe('ktmWithdraw vs approveDocument', () => {
  it('never leaves a verified student with a REJECTED document, however the two calls interleave', async () => {
    for (let round = 0; round < INTERLEAVE_ROUNDS; round++) {
      const student = await newStudent()
      const document = await seedDocument(student.id, 'PENDING')

      const [withdrawal] = await Promise.allSettled([
        callerFor(student.id).studentVerification.ktmWithdraw(),
        approveDocument(
          prisma,
          document.id,
          { reviewer: 'op', validUntil: '2027-01-31' },
          new Date(),
        ),
      ])

      expect(withdrawal.status).toBe('fulfilled')
      const after = await prisma.studentDocument.findUniqueOrThrow({ where: { id: document.id } })
      const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
      const expectedStatus = user.campusVerifiedVia === 'KTM' ? 'APPROVED' : 'REJECTED'
      expect(after.status, `round ${round}`).toBe(expectedStatus)
      expect(after.deletedAt).not.toBeNull()
      expect(await storage.headPrivate(document.key)).toBeNull()
    }
  })

  it('removes every stored photo of the user, not only the newest', async () => {
    const student = await newStudent()
    const rejected = await seedDocument(student.id, 'REJECTED')
    const pending = await seedDocument(student.id, 'PENDING')

    await callerFor(student.id).studentVerification.ktmWithdraw()

    for (const document of [rejected, pending]) {
      expect(await storage.headPrivate(document.key)).toBeNull()
      const stored = await prisma.studentDocument.findUniqueOrThrow({ where: { id: document.id } })
      expect(stored.deletedAt).not.toBeNull()
    }
  })
})

describe('ktmConfirm', () => {
  it('refuses an already verified student and deletes the uploaded object', async () => {
    const student = await newStudent()
    const key = await upload(student.id)
    await prisma.user.update({
      where: { id: student.id },
      data: {
        campusEmailVerifiedAt: new Date(),
        campusVerifiedVia: 'EMAIL',
        campusVerifiedUntil: new Date(Date.now() + MS_PER_DAY * VERIFICATION_DAYS),
      },
    })

    const error = await captureError(
      callerFor(student.id).studentVerification.ktmConfirm(await buildConfirmInput(key)),
    )

    expect(error?.code).toBe('PRECONDITION_FAILED')
    expect(await storage.headPrivate(key)).toBeNull()
    expect(await prisma.studentDocument.count({ where: { userId: student.id } })).toBe(0)
  })

  it('deletes the new object when a PENDING document already exists, but never a key another document owns', async () => {
    const student = await newStudent()
    const caller = callerFor(student.id)
    const firstKey = await upload(student.id)
    await caller.studentVerification.ktmConfirm(await buildConfirmInput(firstKey))
    const secondKey = `private/ktm/${student.id}/${crypto.randomUUID()}.jpg`
    storage.putPrivate(secondKey, JPEG, 'image/jpeg')

    const secondError = await captureError(
      caller.studentVerification.ktmConfirm(await buildConfirmInput(secondKey)),
    )
    const repeatedError = await captureError(
      caller.studentVerification.ktmConfirm(await buildConfirmInput(firstKey)),
    )

    expect(secondError?.code).toBe('CONFLICT')
    expect(await storage.headPrivate(secondKey)).toBeNull()
    expect(repeatedError?.code).toBe('CONFLICT')
    expect(await storage.headPrivate(firstKey)).not.toBeNull()
  })
})

describe('approval date', () => {
  it('refuses a day that does not exist', async () => {
    const student = await newStudent()
    const document = await seedDocument(student.id, 'PENDING')

    const approveUntil = (validUntil: string) =>
      approveDocument(prisma, document.id, { reviewer: 'op', validUntil }, NOW)

    await expect(approveUntil('2026-11-31')).rejects.toBeInstanceOf(ReviewError)
    await expect(approveUntil('2027-02-29')).rejects.toBeInstanceOf(ReviewError)
    await expect(approveUntil('2027-01-31')).resolves.toMatchObject({ userId: student.id })
  })
})

describe('sign-up validates phone and campus', () => {
  const signUp = (extra: Record<string, unknown>) =>
    request('/api/auth/sign-up/email', {
      body: {
        name: 'Sari',
        email: `s${Math.random().toString(36).slice(2)}@example.com`,
        password: 'Sandi-rahasia-123',
        ...extra,
      },
    })

  it('rejects a bad phone or an over-long campus, accepts good ones', async () => {
    const badPhone = await signUp({ phone: 'abc' })
    const longCampus = await signUp({ campus: 'x'.repeat(OVER_LONG_CAMPUS_LENGTH) })
    const goodInput = await signUp({ phone: '0812 3456 7890', campus: 'Binus' })

    expect(badPhone.status).toBe(400)
    expect(longCampus.status).toBe(400)
    expect(goodInput.status).toBe(200)
  })
})

describe('concurrent campus-email requests', () => {
  it('leave exactly one live challenge', async () => {
    const cookie = await registerAndSignIn('sari@example.com')

    const responses = await Promise.all(
      Array.from({ length: CONCURRENT_CAMPUS_REQUESTS }, (_, index) =>
        request('/api/auth/campus-email/request', {
          cookie,
          ip: nextIp(),
          body: { email: `sari${index}@binus.ac.id` },
        }),
      ),
    )

    expect(responses.every((response) => response.status === 200)).toBe(true)
    expect(await prisma.campusEmailChallenge.count({ where: { consumedAt: null } })).toBe(1)
    expect(await prisma.emailOutbox.count({ where: { template: 'campus-email' } })).toBe(
      CONCURRENT_CAMPUS_REQUESTS,
    )
  })
})

describe('env and storage', () => {
  it('refuses a short BETTER_AUTH_SECRET in production only', () => {
    const base = { BETTER_AUTH_URL: 'https://kobo.example' }
    const shortSecret = 'x'.repeat(MIN_SECRET_LENGTH_BELOW_LIMIT)

    expect(() =>
      authEnv({ ...base, NODE_ENV: 'production', BETTER_AUTH_SECRET: shortSecret }),
    ).toThrow(/BETTER_AUTH_SECRET/)
    expect(authEnv({ ...base, NODE_ENV: 'production', BETTER_AUTH_SECRET: secret }).secret).toBe(
      secret,
    )
    const developmentEnv = authEnv({
      BETTER_AUTH_URL: 'http://localhost:5173',
      NODE_ENV: 'development',
      BETTER_AUTH_SECRET: 'short',
    })
    expect(developmentEnv.secret).toBe('short')
  })

  it('refuses the same bucket for public and private', () => {
    const publicBucket = {
      R2_ENDPOINT: 'https://x.r2.example',
      R2_PUBLIC_BUCKET: 'same',
      R2_PUBLIC_ACCESS_KEY_ID: 'a',
      R2_PUBLIC_SECRET_ACCESS_KEY: 'b',
      R2_PUBLIC_BASE_URL: 'https://cdn.example',
    }
    const privateCredentials = {
      R2_PRIVATE_ACCESS_KEY_ID: 'c',
      R2_PRIVATE_SECRET_ACCESS_KEY: 'd',
    }

    expect(() =>
      storageFromEnv({ ...publicBucket, ...privateCredentials, R2_PRIVATE_BUCKET: 'same' }),
    ).toThrow(/R2_PRIVATE_BUCKET/)
    expect(() =>
      storageFromEnv({ ...publicBucket, ...privateCredentials, R2_PRIVATE_BUCKET: 'other' }),
    ).not.toThrow()
  })
})

describe('DEMO_ISOLATION fails closed in production', () => {
  it('is on in production unless explicitly 0; dev and test keep opt-in', () => {
    expect(demoIsolationOn({ NODE_ENV: 'production' })).toBe(true)
    expect(demoIsolationOn({ NODE_ENV: 'production', DEMO_ISOLATION: '1' })).toBe(true)
    expect(demoIsolationOn({ NODE_ENV: 'production', DEMO_ISOLATION: '0' })).toBe(false)
    expect(demoIsolationOn({ NODE_ENV: 'development' })).toBe(false)
    expect(demoIsolationOn({ NODE_ENV: 'test' })).toBe(false)
    expect(demoIsolationOn({ NODE_ENV: 'test', DEMO_ISOLATION: '1' })).toBe(true)
  })
})
