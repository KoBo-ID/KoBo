import { TERMS_VERSION } from '@kobo/shared/domain'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createAuth } from '../../src/auth.ts'
import { resetDb } from '../../src/db/seed.ts'
import {
  baseURL,
  cookieFrom,
  demoCookie,
  lastEmail,
  me,
  nextIp,
  pathOf,
  prisma,
  registerAndSignIn,
  request,
  secret,
  verifyEmailWithCode,
} from '../helpers.ts'

beforeEach(() => resetDb(prisma))

const PASSWORD = 'Sandi-rahasia-123'

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }
  return value
}

describe('email + password sign-up', () => {
  it('queues a verification email in the outbox instead of sending inline', async () => {
    const response = await request('/api/auth/sign-up/email', {
      body: { name: 'Sari', email: 'sari@example.com', password: PASSWORD },
    })
    const row = await lastEmail('verify-email', 'sari@example.com')

    expect(response.status).toBe(200)
    expect(row?.status).toBe('PENDING')
    expect(row?.payload.code).toMatch(/^\d{6}$/)
    expect(row?.payload.url).toBeUndefined()
    expect(row?.payload.name).toBe('Sari')
  })

  it('stores the Syarat version only when the sign-up sends the current one', async () => {
    await request('/api/auth/sign-up/email', {
      body: {
        name: 'Sari',
        email: 'sari@example.com',
        password: PASSWORD,
        termsVersion: TERMS_VERSION,
      },
    })
    await request('/api/auth/sign-up/email', {
      body: {
        name: 'Budi',
        email: 'budi@example.com',
        password: PASSWORD,
        termsVersion: 'versi-palsu',
      },
    })

    const sari = await prisma.user.findUniqueOrThrow({ where: { email: 'sari@example.com' } })
    const budi = await prisma.user.findUniqueOrThrow({ where: { email: 'budi@example.com' } })
    expect([sari.termsVersion, sari.termsAcceptedAt !== null]).toEqual([TERMS_VERSION, true])
    expect([budi.termsVersion, budi.termsAcceptedAt]).toEqual([null, null])
  })

  it('refuses sign-in until the email is verified, then allows it', async () => {
    await request('/api/auth/sign-up/email', {
      body: { name: 'Sari', email: 'sari@example.com', password: PASSWORD },
    })

    const earlyResponse = await request('/api/auth/sign-in/email', {
      body: { email: 'sari@example.com', password: PASSWORD },
    })
    expect(earlyResponse.status).toBe(403)
    expect(cookieFrom(earlyResponse)).toBe('')

    const verifyResponse = await verifyEmailWithCode('sari@example.com')
    expect(verifyResponse.status).toBe(200)

    const signInResponse = await request('/api/auth/sign-in/email', {
      body: { email: 'sari@example.com', password: PASSWORD },
    })
    expect(signInResponse.status).toBe(200)

    const session = await me(cookieFrom(signInResponse))
    expect(session?.user.email).toBe('sari@example.com')
    expect(session?.isOwner).toBe(false)
    expect(session?.campusVerified).toBe(false)
  })

  it('queues a password-reset email in the outbox', async () => {
    await registerAndSignIn('sari@example.com')

    const response = await request('/api/auth/request-password-reset', {
      body: { email: 'sari@example.com', redirectTo: '/' },
    })
    const row = await lastEmail('reset-password', 'sari@example.com')

    expect(response.status).toBe(200)
    expect(row?.status).toBe('PENDING')
    expect(row?.payload.url).toContain('/reset-password/')
  })
})

describe('resending the verification email', () => {
  it('queues a NEW verify-email row with a fresh code that verifies the account', async () => {
    await request('/api/auth/sign-up/email', {
      body: { name: 'Sari', email: 'sari@example.com', password: PASSWORD },
    })
    const first = await lastEmail('verify-email', 'sari@example.com')

    const response = await request('/api/auth/send-verification-email', {
      body: { email: 'sari@example.com', callbackURL: '/verifikasi-email' },
    })
    expect(response.status).toBe(200)
    expect(
      await prisma.emailOutbox.count({
        where: { template: 'verify-email', to: 'sari@example.com' },
      }),
    ).toBe(2)

    const second = await lastEmail('verify-email', 'sari@example.com')
    expect(second?.id).not.toBe(first?.id)
    expect(second?.status).toBe('PENDING')
    expect(second?.payload.url).toBeUndefined()

    expect((await verifyEmailWithCode('sari@example.com')).status).toBe(200)
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'sari@example.com' } })
    expect(user.emailVerified).toBe(true)
  })
})

describe('emailed links', () => {
  it('the reset-password link starts with the configured baseURL; verify-email carries a code and no link', async () => {
    await registerAndSignIn('sari@example.com')

    await request('/api/auth/request-password-reset', {
      body: { email: 'sari@example.com', redirectTo: '/reset-password' },
    })

    const resetEmail = await lastEmail('reset-password', 'sari@example.com')
    const verifyEmail = await lastEmail('verify-email', 'sari@example.com')
    expect(resetEmail?.payload.url.startsWith(`${baseURL}/`)).toBe(true)
    expect(verifyEmail?.payload.url).toBeUndefined()
  })
})

describe('code-only email verification', () => {
  const signUp = (email = 'sari@example.com') =>
    request('/api/auth/sign-up/email', { body: { name: 'Sari', email, password: PASSWORD } })
  const verifyOtp = (body: object, ip = nextIp()) =>
    request('/api/auth/email-otp/verify-email', { ip, body })
  const isEmailVerified = async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'sari@example.com' } })
    return user.emailVerified
  }

  it('a correct code verifies, signs in and sets the session cookie', async () => {
    await signUp()

    const response = await verifyEmailWithCode('sari@example.com')

    expect(response.status).toBe(200)
    expect(cookieFrom(response)).not.toBe('')
    expect((await me(cookieFrom(response)))?.user.email).toBe('sari@example.com')
    expect(await isEmailVerified()).toBe(true)
  })

  it('a wrong code 5 times kills the code, even the right one', async () => {
    await signUp()
    const emailRow = requireValue(
      await lastEmail('verify-email', 'sari@example.com'),
      'verify-email row',
    )
    const goodCode = emailRow.payload.code
    const wrongCode = goodCode === '000000' ? '111111' : '000000'

    for (let i = 0; i < 5; i++) {
      const attemptResponse = await verifyOtp({ email: 'sari@example.com', otp: wrongCode })
      expect(attemptResponse.status).toBe(400)
    }

    const finalResponse = await verifyOtp({ email: 'sari@example.com', otp: goodCode })
    expect(finalResponse.status).toBe(403)
    expect(await isEmailVerified()).toBe(false)
  })

  it('one wrong code, then the right one still verifies', async () => {
    await signUp()
    const emailRow = requireValue(
      await lastEmail('verify-email', 'sari@example.com'),
      'verify-email row',
    )
    const goodCode = emailRow.payload.code
    const wrongCode = goodCode === '000000' ? '111111' : '000000'
    const ip = nextIp()

    expect((await verifyOtp({ email: 'sari@example.com', otp: wrongCode }, ip)).status).toBe(400)
    expect((await verifyOtp({ email: 'sari@example.com', otp: goodCode }, ip)).status).toBe(200)
    expect(await isEmailVerified()).toBe(true)
  })

  it('an expired code is refused', async () => {
    await signUp()
    const emailRow = requireValue(
      await lastEmail('verify-email', 'sari@example.com'),
      'verify-email row',
    )
    const goodCode = emailRow.payload.code

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60 * 1000 })
    try {
      expect((await verifyOtp({ email: 'sari@example.com', otp: goodCode })).status).toBe(400)
    } finally {
      vi.useRealTimers()
    }

    expect(await isEmailVerified()).toBe(false)
  })

  it('sign-in while unverified is refused and queues a fresh code', async () => {
    await signUp()
    const before = await prisma.emailOutbox.count({
      where: { template: 'verify-email', to: 'sari@example.com' },
    })

    const response = await request('/api/auth/sign-in/email', {
      body: { email: 'sari@example.com', password: PASSWORD },
    })

    expect(response.status).toBe(403)
    expect(cookieFrom(response)).toBe('')
    expect(
      await prisma.emailOutbox.count({
        where: { template: 'verify-email', to: 'sari@example.com' },
      }),
    ).toBe(before + 1)
    expect((await verifyEmailWithCode('sari@example.com')).status).toBe(200)
  })

  it('send-verification-otp accepts only type email-verification', async () => {
    await signUp()

    for (const type of ['sign-in', 'forget-password', 'change-email']) {
      const response = await request('/api/auth/email-otp/send-verification-otp', {
        body: { email: 'sari@example.com', type },
      })
      expect(response.status, type).toBe(400)
    }

    const okResponse = await request('/api/auth/email-otp/send-verification-otp', {
      body: { email: 'sari@example.com', type: 'email-verification' },
    })
    expect(okResponse.status).toBe(200)
    expect(
      await prisma.emailOutbox.count({
        where: { template: 'verify-email', to: 'sari@example.com' },
      }),
    ).toBe(2)
  })

  it('a verified account is never sent a code, and unknown addresses get none', async () => {
    await registerAndSignIn('sari@example.com')
    const before = await prisma.emailOutbox.count({ where: { template: 'verify-email' } })

    for (const email of ['sari@example.com', 'ghost@example.com']) {
      const response = await request('/api/auth/email-otp/send-verification-otp', {
        body: { email, type: 'email-verification' },
      })
      expect(response.status).toBe(200)
    }

    expect(await prisma.emailOutbox.count({ where: { template: 'verify-email' } })).toBe(before)
  })

  it.each([
    '/api/auth/sign-in/email-otp',
    '/api/auth/forget-password/email-otp',
    '/api/auth/email-otp/request-password-reset',
    '/api/auth/email-otp/reset-password',
    '/api/auth/email-otp/request-email-change',
    '/api/auth/email-otp/change-email',
    '/api/auth/email-otp/check-verification-otp',
  ])('%s is refused with 404 and creates nothing', async (path) => {
    const response = await request(path, {
      body: {
        email: 'new@example.com',
        otp: '123456',
        type: 'sign-in',
        newEmail: 'x@example.com',
        password: PASSWORD,
      },
    })

    expect(response.status).toBe(404)
    expect(await prisma.user.count({ where: { email: 'new@example.com' } })).toBe(0)
  })
})

describe('auth.me', () => {
  it('is null without a session', async () => {
    expect(await me()).toBeNull()
  })

  it('is null for a garbage cookie', async () => {
    expect(await me('better-auth.session_token=nonsense.nonsense')).toBeNull()
  })
})

describe('rate limiting', () => {
  const attempt = (ip: string, extra: Record<string, string> = {}) =>
    request('/api/auth/sign-in/email', {
      ip,
      headers: extra,
      body: { email: 'nobody@example.com', password: 'salah-salah-1' },
    })

  it('limits sign-in per cf-connecting-ip and a spoofed X-Forwarded-For does not reset it', async () => {
    const ip = nextIp()
    const statuses: number[] = []

    for (let i = 0; i < 5; i++) {
      const response = await attempt(ip, { 'x-forwarded-for': `203.0.113.${i + 1}` })
      statuses.push(response.status)
    }

    const initialStatuses = statuses.slice(0, 3)
    expect(initialStatuses.every((status) => status !== 429)).toBe(true)
    expect(statuses.slice(3)).toEqual([429, 429])
  })

  it('keys the limit on the real client address: another cf-connecting-ip is unaffected', async () => {
    const ip = nextIp()

    for (let i = 0; i < 4; i++) {
      await attempt(ip)
    }

    expect((await attempt(ip)).status).toBe(429)
    expect((await attempt(nextIp())).status).not.toBe(429)
  })

  it('reads the client address from the configured ipAddressHeaders (AUTH_IP_HEADERS, Vercel -> Railway)', async () => {
    const xffAuth = createAuth({
      prisma,
      baseURL,
      secret,
      ipAddressHeaders: ['x-forwarded-for'],
    })
    const send = (xff: string) =>
      xffAuth.handler(
        new Request(`${baseURL}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: {
            origin: baseURL,
            'content-type': 'application/json',
            'cf-connecting-ip': '198.51.100.250',
            'x-forwarded-for': xff,
          },
          body: JSON.stringify({ email: 'nobody@example.com', password: 'salah-salah-1' }),
        }),
      )

    for (let i = 0; i < 3; i++) {
      await send('198.51.100.1')
    }

    expect((await send('198.51.100.1')).status).toBe(429)
    expect((await send('198.51.100.2')).status).not.toBe(429)
  })

  it('with x-forwarded-for configured, each client gets its own /send-verification-email bucket', async () => {
    const xffAuth = createAuth({
      prisma,
      baseURL,
      secret,
      ipAddressHeaders: ['x-forwarded-for'],
    })
    const resend = (xff: string) =>
      xffAuth.handler(
        new Request(`${baseURL}/api/auth/send-verification-email`, {
          method: 'POST',
          headers: {
            origin: baseURL,
            'content-type': 'application/json',
            'x-forwarded-for': xff,
          },
          body: JSON.stringify({ email: 'nobody@example.com' }),
        }),
      )
    const firstClientIp = '198.51.100.21'
    const secondClientIp = '198.51.100.22'

    for (let i = 0; i < 3; i++) {
      expect((await resend(firstClientIp)).status).not.toBe(429)
    }
    expect((await resend(firstClientIp)).status).toBe(429)

    for (let i = 0; i < 3; i++) {
      expect((await resend(secondClientIp)).status).not.toBe(429)
    }
    expect((await resend(secondClientIp)).status).toBe(429)
  })

  it('caps password-reset and verification emails at 3 per minute', async () => {
    const endpoints = ['/api/auth/request-password-reset', '/api/auth/send-verification-email']

    for (const path of endpoints) {
      const ip = nextIp()
      const statuses: number[] = []
      for (let i = 0; i < 4; i++) {
        const response = await request(path, { ip, body: { email: 'x@example.com' } })
        statuses.push(response.status)
      }
      const initialStatuses = statuses.slice(0, 3)
      expect(statuses[3], path).toBe(429)
      expect(initialStatuses.every((status) => status !== 429), path).toBe(true)
    }
  })
})

describe('demo login', () => {
  it('signs in the demo owner with a real session that owns a kos', async () => {
    const response = await request('/api/auth/demo-login', { body: { as: 'owner' } })
    expect(response.status).toBe(200)
    expect(cookieFrom(response)).toContain('session_token=')

    const session = requireValue(await me(cookieFrom(response)), 'demo owner session')
    expect(session.user.email).toBe('ratna.hendrawan@kobo.test')
    expect(session.user.isDemo).toBe(true)
    expect(session.isOwner).toBe(true)
    expect(session.ownerProfileId).toBeTruthy()
    expect(await prisma.session.count({ where: { userId: session.user.id } })).toBe(1)
  })

  it('signs in the campus-verified demo student, who is not an owner', async () => {
    const session = await me(await demoCookie('student'))

    expect(session?.user.email).toBe('dimas.pratama@kobo.test')
    expect(session?.isOwner).toBe(false)
    expect(session?.ownerProfileId).toBeNull()
    expect(session?.campusVerified).toBe(true)
  })

  it('signs in the two pre-paired Teman Sekamar demo students', async () => {
    const personas = [
      ['temanA', 'nadia.putri@kobo.test'],
      ['temanB', 'clara.wijaya@kobo.test'],
    ] as const

    for (const [persona, email] of personas) {
      const session = await me(await demoCookie(persona))
      expect(session?.user.email).toBe(email)
      expect(session?.user.isDemo).toBe(true)
      expect(session?.isOwner).toBe(false)
      expect(session?.ownerProfileId).toBeNull()
      expect(session?.campusVerified).toBe(true)
    }
  })

  it('rejects an unknown persona', async () => {
    const response = await request('/api/auth/demo-login', { body: { as: 'admin' } })
    expect(response.status).toBe(400)
  })

  it('sign-out ends the session', async () => {
    const cookie = await demoCookie('owner')

    const signOutResponse = await request('/api/auth/sign-out', { cookie, body: {} })

    expect(signOutResponse.status).toBe(200)
    expect(await me(cookie)).toBeNull()
  })
})

describe('demo guards', () => {
  it('blocks a demo user from changing their password', async () => {
    const cookie = await demoCookie('owner')

    const response = await request('/api/auth/change-password', {
      cookie,
      body: {
        currentPassword: 'apa-saja-123',
        newPassword: 'Sandi-baru-12345',
        revokeOtherSessions: false,
      },
    })

    expect(response.status).toBe(403)
    expect(((await response.json()) as { code: string }).code).toBe('DEMO_ACCOUNT_READONLY')
    const accounts = await prisma.account.count({
      where: { user: { email: 'ratna.hendrawan@kobo.test' } },
    })
    expect(accounts).toBe(0)
  })

  it('blocks email change, account deletion and campus-email changes for demo users', async () => {
    const cookie = await demoCookie('student')
    const blockedRequests = [
      ['/api/auth/change-email', { newEmail: 'baru@example.com' }],
      ['/api/auth/delete-user', {}],
      ['/api/auth/campus-email/request', { email: 'x@binus.ac.id' }],
      ['/api/auth/campus-email/confirm', { code: '123456' }],
    ] as const

    for (const [path, body] of blockedRequests) {
      const response = await request(path, { cookie, body })
      expect(response.status, path).toBe(403)
      expect(((await response.json()) as { code: string }).code, path).toBe(
        'DEMO_ACCOUNT_READONLY',
      )
    }

    expect(await prisma.user.count({ where: { email: 'dimas.pratama@kobo.test' } })).toBe(1)
  })

  it('blocks campus-account verification start for demo users', async () => {
    const cookie = await demoCookie('student')

    const response = await request('/api/auth/campus-idp/start?provider=google', { cookie })

    expect(response.status).toBe(403)
    expect(((await response.json()) as { code: string }).code).toBe('DEMO_ACCOUNT_READONLY')
  })

  it('does not email password-reset links for demo accounts', async () => {
    const response = await request('/api/auth/request-password-reset', {
      body: { email: 'ratna.hendrawan@kobo.test', redirectTo: '/' },
    })

    expect(response.status).toBe(403)
    expect(await prisma.emailOutbox.count()).toBe(0)
  })

  it('does not stop ordinary users from changing their password', async () => {
    const cookie = await registerAndSignIn('sari@example.com')

    const response = await request('/api/auth/change-password', {
      cookie,
      ip: nextIp(),
      body: {
        currentPassword: PASSWORD,
        newPassword: 'Sandi-baru-12345',
        revokeOtherSessions: false,
      },
    })

    expect(response.status).toBe(200)
  })
})

describe('server-controlled verification fields', () => {
  it('/update-user cannot set campusVerifiedVia, campusVerifiedUntil or the campus-account identity', async () => {
    const cookie = await registerAndSignIn('sari@example.com')

    const response = await request('/api/auth/update-user', {
      cookie,
      body: {
        name: 'Sari',
        campusVerifiedVia: 'KTM',
        campusVerifiedUntil: new Date(Date.now() + 86_400_000).toISOString(),
        campusIdpTenant: 'x',
        campusIdpSubject: 'y',
      },
    })

    expect(response.status).toBeLessThan(500)
    const row = await prisma.user.findUniqueOrThrow({ where: { email: 'sari@example.com' } })
    expect([
      row.campusVerifiedVia,
      row.campusVerifiedUntil,
      row.campusIdpTenant,
      row.campusIdpSubject,
    ]).toEqual([null, null, null, null])
  })
})

describe('password reset link', () => {
  it('lands on the SPA /reset-password page with the token, and the token sets a new password', async () => {
    await registerAndSignIn('sari@example.com')
    await request('/api/auth/request-password-reset', {
      body: { email: 'sari@example.com', redirectTo: '/reset-password' },
    })
    const row = requireValue(
      await lastEmail('reset-password', 'sari@example.com'),
      'reset-password email',
    )

    const clickResponse = await request(pathOf(row.payload.url))
    expect(clickResponse.status).toBe(302)
    const locationHeader = requireValue(clickResponse.headers.get('location'), 'redirect location')
    const location = new URL(locationHeader, baseURL)
    expect(location.pathname).toBe('/reset-password')
    const token = location.searchParams.get('token')
    expect(token).toBeTruthy()

    const resetResponse = await request('/api/auth/reset-password', {
      body: { newPassword: 'Sandi-baru-456', token },
    })
    expect(resetResponse.status).toBe(200)
    const signInResponse = await request('/api/auth/sign-in/email', {
      body: { email: 'sari@example.com', password: 'Sandi-baru-456' },
    })
    expect(signInResponse.status).toBe(200)
  })

  it('redirects a bad token to /reset-password?error=INVALID_TOKEN', async () => {
    const clickResponse = await request(
      '/api/auth/reset-password/not-a-token?callbackURL=%2Freset-password',
    )

    expect(clickResponse.status).toBe(302)
    expect(clickResponse.headers.get('location')).toContain('error=INVALID_TOKEN')
  })
})
