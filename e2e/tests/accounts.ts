import type { Page } from '@playwright/test'

import { test, expect } from './fixtures'

const OUTBOX_POLL_ATTEMPTS = 40
const OUTBOX_POLL_INTERVAL_MS = 250
const DEFAULT_DATABASE_URL = 'postgresql://kobo:kobo@localhost:5433/kobo_e2e'
const LATEST_OUTBOX_PAYLOAD_SQL =
  'SELECT payload FROM "EmailOutbox" WHERE "to" = $1 AND template = $2 ORDER BY "createdAt" DESC LIMIT 1'

let ipCounter = 0

export const uniqueIp = () => `10.77.${Math.floor(Math.random() * 250)}.${(ipCounter++ % 250) + 1}`

async function connectOutboxClient() {
  const { default: pg } = await import('pg')
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? DEFAULT_DATABASE_URL,
  })
  await client.connect()
  return client
}

function pause(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export async function outboxLink(to: string, template: string): Promise<string> {
  const client = await connectOutboxClient()
  try {
    for (let attempt = 0; attempt < OUTBOX_POLL_ATTEMPTS; attempt++) {
      const result = await client.query(LATEST_OUTBOX_PAYLOAD_SQL, [to, template])
      if (result.rows[0]) {
        return (result.rows[0].payload as { url: string }).url
      }
      await pause(OUTBOX_POLL_INTERVAL_MS)
    }
  } finally {
    await client.end()
  }
  throw new Error(`no ${template} email queued for ${to}`)
}

export async function outboxCode(to: string, template: string, notCode?: string): Promise<string> {
  const client = await connectOutboxClient()
  try {
    for (let attempt = 0; attempt < OUTBOX_POLL_ATTEMPTS; attempt++) {
      const result = await client.query(LATEST_OUTBOX_PAYLOAD_SQL, [to, template])
      const code = (result.rows[0]?.payload as { code?: string } | undefined)?.code
      if (code && code !== notCode) {
        return code
      }
      await pause(OUTBOX_POLL_INTERVAL_MS)
    }
  } finally {
    await client.end()
  }
  throw new Error(`no ${template} code queued for ${to}`)
}

export async function outboxCount(to: string, template: string): Promise<number> {
  const client = await connectOutboxClient()
  try {
    const result = await client.query(
      'SELECT count(*)::int AS n FROM "EmailOutbox" WHERE "to" = $1 AND template = $2',
      [to, template],
    )
    return result.rows[0].n as number
  } finally {
    await client.end()
  }
}

export async function signUpVerified(page: Page, label: string) {
  const baseURL = test.info().project.use.baseURL as string
  const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`
  const headers = { origin: new URL(baseURL).origin, 'cf-connecting-ip': uniqueIp() }
  const signUp = await page.context().request.post('/api/auth/sign-up/email', {
    data: { name: 'Penguji E2E', email, password: 'Sandi-rahasia-123' },
    headers,
  })
  expect(signUp.ok(), 'sign-up').toBe(true)

  const otp = await outboxCode(email, 'verify-email')
  const verify = await page.context().request.post('/api/auth/email-otp/verify-email', {
    data: { email, otp },
    headers,
  })
  expect(verify.ok(), 'verify email code').toBe(true)
  return email
}

export async function ownIp(page: Page) {
  const ip = uniqueIp()
  await page.route('**/api/auth/**', (route) =>
    route.continue({ headers: { ...route.request().headers(), 'cf-connecting-ip': ip } }),
  )
}
