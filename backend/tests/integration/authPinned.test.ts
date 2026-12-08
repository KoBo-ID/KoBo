import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import {
  cookieFrom,
  lastEmail,
  me,
  pathOf,
  prisma,
  registerAndSignIn,
  request,
} from '../helpers.ts'

beforeEach(() => resetDb(prisma))

const EMAIL = 'pinned@example.com'
const OLD_PASSWORD = 'Sandi-rahasia-123'
const NEW_PASSWORD = 'Sandi-baru-98765'

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }
  return value
}

describe('a password reset revokes every session', () => {
  it('signs out the sessions that existed before the reset and accepts only the new password', async () => {
    const firstCookie = await registerAndSignIn(EMAIL, OLD_PASSWORD)
    const secondSignIn = await request('/api/auth/sign-in/email', {
      body: { email: EMAIL, password: OLD_PASSWORD },
    })
    const secondCookie = cookieFrom(secondSignIn)
    expect((await me(firstCookie))?.user.email).toBe(EMAIL)
    expect((await me(secondCookie))?.user.email).toBe(EMAIL)
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } })
    expect(await prisma.session.count({ where: { userId: user.id } })).toBeGreaterThanOrEqual(2)

    await request('/api/auth/request-password-reset', {
      body: { email: EMAIL, redirectTo: '/reset-password' },
    })
    const mail = requireValue(await lastEmail('reset-password', EMAIL), 'reset-password email')
    const clickResponse = await request(pathOf(mail.payload.url))
    const locationHeader = requireValue(clickResponse.headers.get('location'), 'redirect location')
    const token = new URL(locationHeader, 'http://localhost').searchParams.get('token')
    expect(token).toBeTruthy()
    const resetResponse = await request('/api/auth/reset-password', {
      body: { newPassword: NEW_PASSWORD, token },
    })
    expect(resetResponse.status).toBe(200)

    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0)
    expect(await me(firstCookie)).toBeNull()
    expect(await me(secondCookie)).toBeNull()
    const oldLogin = await request('/api/auth/sign-in/email', {
      body: { email: EMAIL, password: OLD_PASSWORD },
    })
    const newLogin = await request('/api/auth/sign-in/email', {
      body: { email: EMAIL, password: NEW_PASSWORD },
    })
    expect(oldLogin.status).toBe(401)
    expect(newLogin.status).toBe(200)
  })
})

describe('/api/auth/update-user applies the profile limits', () => {
  const update = (cookie: string, body: Record<string, unknown>) =>
    request('/api/auth/update-user', { cookie, body })

  it.each([
    ['a name over 80 characters', { name: 'A'.repeat(81) }],
    ['an empty name', { name: '   ' }],
    ['a malformed phone number', { phone: 'abc-not-a-phone' }],
    ['a phone number that is too long', { phone: '0'.repeat(40) }],
    ['a campus over 80 characters', { campus: 'K'.repeat(81) }],
  ])('refuses %s and leaves the profile untouched', async (label, body) => {
    const cookie = await registerAndSignIn(EMAIL, OLD_PASSWORD, 'Nama Asli')
    const before = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } })

    const response = await update(cookie, body)
    const after = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } })

    expect(response.status, label).toBeGreaterThanOrEqual(400)
    expect(response.status, label).toBeLessThan(500)
    expect([after.name, after.phone, after.campus]).toEqual([
      before.name,
      before.phone,
      before.campus,
    ])
  })

  it('accepts values at the limits, trims them, and stores them', async () => {
    const cookie = await registerAndSignIn(EMAIL, OLD_PASSWORD)

    const response = await update(cookie, {
      name: `  ${'B'.repeat(80)}  `,
      phone: ' +62 812-3456-7890 ',
      campus: 'K'.repeat(80),
    })
    const row = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } })

    expect(response.status).toBe(200)
    expect(row).toMatchObject({
      name: 'B'.repeat(80),
      phone: '+62 812-3456-7890',
      campus: 'K'.repeat(80),
    })
  })
})
