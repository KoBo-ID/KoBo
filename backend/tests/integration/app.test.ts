import { fileURLToPath } from 'node:url'

import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../../src/app.ts'
import { createPrisma } from '../../src/db/client.ts'
import { resetDb } from '../../src/db/seed.ts'
import { paymentService, prisma } from '../helpers.ts'

const UNREACHABLE_DATABASE_URL = 'postgresql://kobo:kobo@127.0.0.1:1/none'

const distDir = fileURLToPath(new URL('../fixtures/spa', import.meta.url))
const app = createApp({ prisma, distDir, paymentService })

beforeEach(() => resetDb(prisma))

describe('GET /health', () => {
  it('reports ok when the database answers SELECT 1', async () => {
    const response = await app.request('/health')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })

  it('returns 503 when the database is unreachable', async () => {
    const unreachableApp = createApp({
      prisma: createPrisma(UNREACHABLE_DATABASE_URL),
      paymentService,
    })

    const response = await unreachableApp.request('/health')

    expect(response.status).toBe(503)
  })
})

describe('/api', () => {
  it('serves tRPC over HTTP at /api/trpc', async () => {
    const input = encodeURIComponent(JSON.stringify({ limit: 1 }))

    const response = await app.request(`/api/trpc/kos.list?input=${input}`)

    expect(response.status).toBe(200)
    const body = (await response.json()) as { result: { data: { id: string }[] } }
    expect(body.result.data).toHaveLength(1)
  })

  it('answers unknown /api paths with a JSON 404', async () => {
    for (const path of ['/api/nope', '/api/auth/anything']) {
      const response = await app.request(path)
      expect(response.status).toBe(404)
      expect(response.headers.get('content-type')).toContain('application/json')
    }
  })
})

describe('SPA serving', () => {
  it('falls back to index.html (no-cache) for non-api paths', async () => {
    for (const path of ['/', '/search', '/kos/kos-1']) {
      const response = await app.request(path)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      expect(response.headers.get('cache-control')).toBe('no-cache')
      expect(await response.text()).toContain('KoBo fixture shell')
    }
  })

  it('serves hashed assets as immutable', async () => {
    const response = await app.request('/assets/app-abc123.js')

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(response.headers.get('content-type')).toContain('javascript')
  })

  it('404s a missing asset instead of returning the HTML shell', async () => {
    const response = await app.request('/assets/gone-deadbeef.js')

    expect(response.status).toBe(404)
  })

  it('does not escape the dist directory', async () => {
    const response = await app.request('/..%2f..%2fpackage.json')

    expect(await response.text()).not.toContain('"workspaces"')
  })
})
