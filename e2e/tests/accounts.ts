import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'

let ipCounter = 0
export const uniqueIp = () => `10.77.${Math.floor(Math.random() * 250)}.${(ipCounter++ % 250) + 1}`

export async function outboxLink(to: string, template: string): Promise<string> {
  const { default: pg } = await import('pg')
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? 'postgresql://kobo:kobo@localhost:5433/kobo_e2e' })
  await client.connect()
  try {
    for (let i = 0; i < 40; i++) {
      const r = await client.query('SELECT payload FROM "EmailOutbox" WHERE "to" = $1 AND template = $2 ORDER BY "createdAt" DESC LIMIT 1', [to, template])
      if (r.rows[0]) return (r.rows[0].payload as { url: string }).url
      await new Promise((res) => setTimeout(res, 250))
    }
  } finally {
    await client.end()
  }
  throw new Error(`no ${template} email queued for ${to}`)
}

export async function outboxCode(to: string, template: string, notCode?: string): Promise<string> {
  const { default: pg } = await import('pg')
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? 'postgresql://kobo:kobo@localhost:5433/kobo_e2e' })
  await client.connect()
  try {
    for (let i = 0; i < 40; i++) {
      const r = await client.query('SELECT payload FROM "EmailOutbox" WHERE "to" = $1 AND template = $2 ORDER BY "createdAt" DESC LIMIT 1', [to, template])
      const code = (r.rows[0]?.payload as { code?: string } | undefined)?.code
      if (code && code !== notCode) return code
      await new Promise((res) => setTimeout(res, 250))
    }
  } finally {
    await client.end()
  }
  throw new Error(`no ${template} code queued for ${to}`)
}

export async function outboxCount(to: string, template: string): Promise<number> {
  const { default: pg } = await import('pg')
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? 'postgresql://kobo:kobo@localhost:5433/kobo_e2e' })
  await client.connect()
  try {
    const r = await client.query('SELECT count(*)::int AS n FROM "EmailOutbox" WHERE "to" = $1 AND template = $2', [to, template])
    return r.rows[0].n as number
  } finally {
    await client.end()
  }
}

export async function signUpVerified(page: Page, label: string) {
  const baseURL = test.info().project.use.baseURL as string
  const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`
  const headers = { origin: new URL(baseURL).origin, 'cf-connecting-ip': uniqueIp() }
  const up = await page.context().request.post('/api/auth/sign-up/email', { data: { name: 'Penguji E2E', email, password: 'Sandi-rahasia-123' }, headers })
  expect(up.ok(), 'sign-up').toBe(true)
  const otp = await outboxCode(email, 'verify-email')
  const verify = await page.context().request.post('/api/auth/email-otp/verify-email', { data: { email, otp }, headers })
  expect(verify.ok(), 'verify email code').toBe(true)
  return email
}

export async function ownIp(page: Page) {
  const ip = uniqueIp()
  await page.route('**/api/auth/**', (route) => route.continue({ headers: { ...route.request().headers(), 'cf-connecting-ip': ip } }))
}
