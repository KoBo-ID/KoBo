import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../../src/app.ts'
import { createAuth } from '../../src/auth.ts'
import {
  campusForDomain,
  codeMatches,
  defaultMxResolver,
  generateCampusCode,
  hashCampusCode,
} from '../../src/campusEmail.ts'
import { resetDb } from '../../src/db/seed.ts'
import { renderEmail } from '../../src/emailTemplates.ts'
import {
  baseURL,
  lastEmail,
  me,
  nextIp,
  paymentService,
  prisma,
  registerAndSignIn,
  request,
  secret,
  storage,
} from '../helpers.ts'

beforeEach(() => resetDb(prisma))

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }
  return value
}

const submit = (cookie: string, email: string, ip = nextIp()) =>
  request('/api/auth/campus-email/request', { cookie, ip, body: { email } })
const confirm = (cookie: string, code: string, ip = nextIp()) =>
  request('/api/auth/campus-email/confirm', { cookie, ip, body: { code } })
const userRow = (email: string) => prisma.user.findUniqueOrThrow({ where: { email } })

async function codeOf(to: string) {
  const email = requireValue(await lastEmail('campus-email', to), `campus-email to ${to}`)
  return email.payload as unknown as { code: string }
}

async function readErrorCode(response: Response) {
  const body = (await response.json()) as { code?: string }
  return body.code
}

function wrongCode(code: string) {
  return code === '000000' ? '000001' : '000000'
}

describe('campus-email helpers', () => {
  it('matches a campus domain exactly: no .ac.id wildcard, no subdomain wildcard, case-insensitive', () => {
    const campuses = [
      { id: 1, studentEmailDomains: ['binus.ac.id'] },
      { id: 2, studentEmailDomains: ['Students.ITB.ac.id'] },
    ]
    const invalidDomains = [
      'student.binus.ac.id',
      'itb.ac.id',
      'binus.ac.id.evil.com',
      'xbinus.ac.id',
      'unair.ac.id',
      '',
    ]

    expect(campusForDomain('binus.ac.id', campuses)?.id).toBe(1)
    expect(campusForDomain('students.itb.ac.id', campuses)?.id).toBe(2)
    for (const invalidDomain of invalidDomains) {
      expect(campusForDomain(invalidDomain, campuses), invalidDomain).toBeUndefined()
    }
  })

  it('codes are 6 digits, hashed per challenge', () => {
    for (let i = 0; i < 50; i++) {
      expect(generateCampusCode()).toMatch(/^\d{6}$/)
    }

    const codeHash = hashCampusCode(secret, 'c1', '123456')

    expect(codeHash).not.toContain('123456')
    expect(codeMatches(secret, 'c1', '123456', codeHash)).toBe(true)
    expect(codeMatches(secret, 'c2', '123456', codeHash)).toBe(false)
    expect(codeMatches(secret, 'c1', '123457', codeHash)).toBe(false)
  })

  it('the default MX resolver is the offline fake under tests', async () => {
    expect(await defaultMxResolver()('no-such-domain.invalid')).toBe(true)
  })
})

describe('campus-email verification', () => {
  it('requires a session', async () => {
    const requestResponse = await request('/api/auth/campus-email/request', {
      body: { email: 'budi@binus.ac.id' },
    })
    const confirmResponse = await request('/api/auth/campus-email/confirm', {
      body: { code: '123456' },
    })

    expect(requestResponse.status).toBe(401)
    expect(confirmResponse.status).toBe(401)
  })

  it('refuses domains that are not a curated student domain, with an Indonesian code, and queues nothing', async () => {
    const cookie = await registerAndSignIn('sari@example.com')
    const invalidEmails = [
      'sari@gmail.com',
      'sari@student.binus.ac.id',
      'sari@fake-ac.id',
      'sari@binus.ac.id.evil.com',
      'sari@mahasiswa.unair.ac.id',
    ]

    for (const badEmail of invalidEmails) {
      const response = await submit(cookie, badEmail)
      expect(response.status, badEmail).toBe(400)
      const body = (await response.json()) as { code: string; message: string }
      expect(body.code, badEmail).toBe('CAMPUS_EMAIL_DOMAIN_UNKNOWN')
      expect(body.message).toContain('belum terdaftar sebagai email mahasiswa')
    }

    expect((await submit(cookie, 'bukan-email')).status).toBe(400)
    expect(await prisma.emailOutbox.count({ where: { template: 'campus-email' } })).toBe(0)
    expect(await prisma.campusEmailChallenge.count()).toBe(0)
  })

  it('refuses a curated domain with no MX record (injected resolver)', async () => {
    const noMxApp = createApp({
      prisma,
      auth: createAuth({ prisma, baseURL, secret, campusMx: async () => false }),
      storage,
      paymentService,
    })
    const cookie = await registerAndSignIn('sari@example.com')

    const response = await noMxApp.request('/api/auth/campus-email/request', {
      method: 'POST',
      headers: {
        origin: baseURL,
        cookie,
        'content-type': 'application/json',
        'cf-connecting-ip': nextIp(),
      },
      body: JSON.stringify({ email: 'sari@binus.ac.id' }),
    })

    expect(response.status).toBe(400)
    expect(await readErrorCode(response)).toBe('CAMPUS_EMAIL_NO_MX')
    expect(await prisma.emailOutbox.count({ where: { template: 'campus-email' } })).toBe(0)
  })

  it('emails a code only (no URL anywhere); confirming verifies for 365 days and maps the campus', async () => {
    const cookie = await registerAndSignIn('sari@example.com')
    expect((await submit(cookie, 'Sari@Binus.AC.id')).status).toBe(200)

    const mail = requireValue(
      await lastEmail('campus-email', 'sari@binus.ac.id'),
      'campus-email outbox row',
    )
    expect(mail.status).toBe('PENDING')
    const { code } = await codeOf('sari@binus.ac.id')
    expect(code).toMatch(/^\d{6}$/)
    expect(mail.payload.url).toBeUndefined()

    const rendered = requireValue(
      renderEmail('campus-email', mail.payload),
      'rendered campus-email',
    )
    expect(rendered.text).toContain(code)
    for (const body of [rendered.text, rendered.html]) {
      expect(body).not.toMatch(/https?:|href=|www\./i)
    }

    const row = await prisma.campusEmailChallenge.findFirstOrThrow()
    expect(row.codeHash).not.toContain(code)
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(9 * 60_000)
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThanOrEqual(
      10 * 60_000 + 1000,
    )
    expect((await userRow('sari@example.com')).campusEmailVerifiedAt).toBeNull()

    expect((await confirm(cookie, code)).status).toBe(200)
    const user = await userRow('sari@example.com')
    const verifiedUntil = requireValue(user.campusVerifiedUntil, 'campusVerifiedUntil')
    const days = (verifiedUntil.getTime() - Date.now()) / 86_400_000

    expect(user.campusEmail).toBe('sari@binus.ac.id')
    expect(user.campusEmailVerifiedAt).not.toBeNull()
    expect(user.campusVerifiedVia).toBe('EMAIL')
    expect(days).toBeGreaterThan(364)
    expect(days).toBeLessThanOrEqual(365)
    expect(user.campus).toBe('BINUS University')
    expect(user.verifiedCampusId).toBe('binus')
    expect((await me(cookie))?.campusVerified).toBe(true)
  })

  it('the old link endpoint is gone: GET /campus-email/verify is 404 and verifies nobody', async () => {
    const cookie = await registerAndSignIn('sari@example.com')
    await submit(cookie, 'sari@binus.ac.id')

    for (const token of ['x.y', 'sampah', '']) {
      const response = await request(`/api/auth/campus-email/verify?token=${token}`)
      expect(response.status).toBe(404)
    }

    expect((await userRow('sari@example.com')).campusEmailVerifiedAt).toBeNull()
  })

  it('a new request invalidates the older challenge (its code)', async () => {
    const cookie = await registerAndSignIn('sari@example.com')
    await submit(cookie, 'sari@binus.ac.id')
    const first = await codeOf('sari@binus.ac.id')
    await submit(cookie, 'sari@binus.ac.id')
    const second = await codeOf('sari@binus.ac.id')

    if (first.code !== second.code) {
      expect(await readErrorCode(await confirm(cookie, first.code))).toBe('CAMPUS_CODE_INVALID')
    }
    expect((await confirm(cookie, second.code)).status).toBe(200)
  })

  it('confirms with the code, once', async () => {
    const cookie = await registerAndSignIn('sari@example.com')
    await submit(cookie, 'sari@binus.ac.id')
    const { code } = await codeOf('sari@binus.ac.id')

    expect((await confirm(cookie, code)).status).toBe(200)
    const user = await userRow('sari@example.com')

    expect([user.campusEmail, user.campusVerifiedVia]).toEqual(['sari@binus.ac.id', 'EMAIL'])
    expect(user.campusEmailVerifiedAt).not.toBeNull()
    expect(await readErrorCode(await confirm(cookie, code))).toBe('CAMPUS_CODE_EXPIRED')
  })

  it('a wrong code counts an attempt; the 5th wrong attempt kills the challenge even for the right code', async () => {
    const cookie = await registerAndSignIn('sari@example.com')
    await submit(cookie, 'sari@binus.ac.id')
    const { code } = await codeOf('sari@binus.ac.id')

    for (let i = 1; i <= 5; i++) {
      const response = await confirm(cookie, wrongCode(code))
      expect(response.status).toBe(400)
      expect(await readErrorCode(response)).toBe('CAMPUS_CODE_INVALID')
      expect((await prisma.campusEmailChallenge.findFirstOrThrow()).attempts).toBe(i)
    }

    const deadResponse = await confirm(cookie, code)
    expect(deadResponse.status).toBe(400)
    expect(await readErrorCode(deadResponse)).toBe('CAMPUS_CODE_EXPIRED')
    expect((await userRow('sari@example.com')).campusEmailVerifiedAt).toBeNull()
  })

  it('refuses an expired code, a malformed code, and a code for someone else\'s challenge', async () => {
    const cookie = await registerAndSignIn('sari@example.com')
    const otherCookie = await registerAndSignIn('budi@example.com')
    await submit(cookie, 'sari@binus.ac.id')
    const { code } = await codeOf('sari@binus.ac.id')

    expect((await confirm(cookie, '12ab')).status).toBe(400)
    expect(await readErrorCode(await confirm(otherCookie, code))).toBe('CAMPUS_CODE_EXPIRED')

    await prisma.campusEmailChallenge.updateMany({
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    const expiredResponse = await confirm(cookie, code)
    expect(expiredResponse.status).toBe(400)
    expect(await readErrorCode(expiredResponse)).toBe('CAMPUS_CODE_EXPIRED')
  })

  it('does not let a second account claim an already-verified campus email', async () => {
    const firstCookie = await registerAndSignIn('a@example.com')
    await submit(firstCookie, 'budi@binus.ac.id')
    const { code } = await codeOf('budi@binus.ac.id')
    expect((await confirm(firstCookie, code)).status).toBe(200)

    const secondCookie = await registerAndSignIn('b@example.com')
    const response = await submit(secondCookie, 'budi@binus.ac.id')

    expect(response.status).toBe(409)
    expect(await readErrorCode(response)).toBe('CAMPUS_EMAIL_TAKEN')
  })

  it('two accounts racing for one mailbox: exactly one wins, the other gets CAMPUS_EMAIL_TAKEN', async () => {
    const firstCookie = await registerAndSignIn('a@example.com')
    const secondCookie = await registerAndSignIn('b@example.com')
    await submit(firstCookie, 'budi@binus.ac.id')
    const firstChallenge = await codeOf('budi@binus.ac.id')
    await submit(secondCookie, 'budi@binus.ac.id')
    const secondChallenge = await codeOf('budi@binus.ac.id')

    expect((await confirm(firstCookie, firstChallenge.code)).status).toBe(200)
    expect((await userRow('b@example.com')).campusEmailVerifiedAt).toBeNull()
    expect(await readErrorCode(await confirm(secondCookie, secondChallenge.code))).toBe(
      'CAMPUS_EMAIL_TAKEN',
    )
  })

  it('is rate-limited: 3 sends and 10 confirms per minute per client', async () => {
    const cookie = await registerAndSignIn('sari@example.com')
    const requestIp = nextIp()
    const statuses: number[] = []

    for (let i = 0; i < 4; i++) {
      const response = await submit(cookie, `sari${i}@binus.ac.id`, requestIp)
      statuses.push(response.status)
    }
    expect(statuses).toEqual([200, 200, 200, 429])

    const confirmIp = nextIp()
    const confirms: number[] = []
    for (let i = 0; i < 11; i++) {
      const response = await confirm(cookie, '000000', confirmIp)
      confirms.push(response.status)
    }

    const allowedConfirms = confirms.slice(0, 10)
    expect(allowedConfirms.every((status) => status !== 429)).toBe(true)
    expect(confirms[10]).toBe(429)
  })
})
