import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from '../../src/app.ts'
import {
  beat,
  buildHealth,
  configureHeartbeat,
  DAILY_STALE_MS,
  heartbeatJob,
  registerWorker,
  resetHealthRegistry,
  snapshot,
  staleAfter,
} from '../../src/health.ts'
import { paymentService, prisma } from '../helpers.ts'

const BASE_TIME_MS = Date.UTC(2026, 10, 19, 12, 0, 0)
const ONE_HOUR_MS = 3_600_000

beforeEach(() => resetHealthRegistry())

afterEach(() => resetHealthRegistry())

describe('worker heartbeats', () => {
  it('is fresh right after a beat and stale once 3x the interval has passed', () => {
    registerWorker('outbox', staleAfter(15_000), BASE_TIME_MS)
    beat('outbox', BASE_TIME_MS)

    expect(snapshot(BASE_TIME_MS + 45_000).outbox).toEqual({
      lastOkAt: new Date(BASE_TIME_MS).toISOString(),
      stale: false,
    })
    expect(snapshot(BASE_TIME_MS + 45_001).outbox.stale).toBe(true)

    beat('outbox', BASE_TIME_MS + 50_000)

    expect(snapshot(BASE_TIME_MS + 60_000).outbox.stale).toBe(false)
  })

  it('a worker that never beat has lastOkAt null and goes stale from its registration time', () => {
    registerWorker('refunds', 45_000, BASE_TIME_MS)
    expect(snapshot(BASE_TIME_MS + 1_000).refunds).toEqual({ lastOkAt: null, stale: false })
    expect(snapshot(BASE_TIME_MS + 46_000).refunds).toEqual({ lastOkAt: null, stale: true })
  })

  it('daily crons tolerate 26 hours', () => {
    registerWorker('demo-reset', DAILY_STALE_MS, BASE_TIME_MS)
    beat('demo-reset', BASE_TIME_MS)

    expect(snapshot(BASE_TIME_MS + 25 * ONE_HOUR_MS)['demo-reset'].stale).toBe(false)
    expect(snapshot(BASE_TIME_MS + 27 * ONE_HOUR_MS)['demo-reset'].stale).toBe(true)
  })

  it('heartbeatJob beats only when the job resolves', async () => {
    const successfulJob = heartbeatJob('good', 15_000, async () => 'done')
    const failingJob = heartbeatJob('bad', 15_000, async () => {
      throw new Error('boom')
    })

    expect(await successfulJob()).toBe('done')
    await expect(failingJob()).rejects.toThrow('boom')

    const workersSnapshot = snapshot()
    expect(workersSnapshot.good.lastOkAt).not.toBeNull()
    expect(workersSnapshot.bad.lastOkAt).toBeNull()
  })
})

describe('buildHealth', () => {
  it('ok / 200 with the documented shape and no worker problems', async () => {
    registerWorker('outbox', 45_000, BASE_TIME_MS)
    beat('outbox', BASE_TIME_MS)

    const { body, httpStatus } = await buildHealth({
      checkDb: async () => 1,
      now: () => BASE_TIME_MS + 1_000,
    })

    expect(httpStatus).toBe(200)
    expect(body).toMatchObject({
      status: 'ok',
      db: 'ok',
      workers: { outbox: { lastOkAt: new Date(BASE_TIME_MS).toISOString(), stale: false } },
    })
  })

  it('a stale worker degrades the status but stays 200', async () => {
    registerWorker('outbox', 45_000, BASE_TIME_MS)

    const { body, httpStatus } = await buildHealth({
      checkDb: async () => 1,
      now: () => BASE_TIME_MS + 600_000,
    })

    expect(httpStatus).toBe(200)
    expect(body.status).toBe('degraded')
    expect(body.db).toBe('ok')
    expect(body.workers.outbox.stale).toBe(true)
  })

  it('503 and no error details when the database check fails or hangs', async () => {
    const failed = await buildHealth({
      checkDb: async () => {
        throw new Error('password authentication failed for user kobo')
      },
    })

    expect(failed.httpStatus).toBe(503)
    expect(failed.body).toMatchObject({ status: 'degraded', db: 'down' })
    expect(JSON.stringify(failed.body)).not.toContain('password')

    const hung = await buildHealth({ checkDb: () => new Promise(() => {}), dbTimeoutMs: 20 })

    expect(hung.httpStatus).toBe(503)
  })
})

describe('GET /api/health', () => {
  it('serves the JSON over HTTP, 200 when the database answers', async () => {
    const response = await createApp({ prisma, paymentService }).request('/api/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'ok', db: 'ok', workers: {} })
  })

  it(
    'answers 503 on /api/health but keeps the plain /health probe, when the database is down',
    async () => {
    const app = createApp({
      prisma,
      paymentService,
      checkDb: () => Promise.reject(new Error('down')),
    })

    const apiResponse = await app.request('/api/health')
    const plainResponse = await app.request('/health')

    expect(apiResponse.status).toBe(503)
    expect(await apiResponse.json()).toMatchObject({ status: 'degraded', db: 'down' })
    expect(plainResponse.status).toBe(503)
    expect(await plainResponse.json()).toEqual({ ok: false })
  })
})

describe('Healthchecks pings', () => {
  it('pings ${base}/${worker} after a good tick, with a timeout signal', async () => {
    const fetchMock = vi.fn(async () => ({}))
    configureHeartbeat({ base: 'https://hc-ping.com/abc-key/', fetch: fetchMock })
    registerWorker('outbox', 45_000, BASE_TIME_MS)

    beat('outbox', BASE_TIME_MS)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { signal: AbortSignal }]
    expect(url).toBe('https://hc-ping.com/abc-key/outbox')
    expect(init.signal).toBeInstanceOf(AbortSignal)

    beat('outbox', BASE_TIME_MS + 15_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    beat('outbox', BASE_TIME_MS + 61_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('never pings when HEALTHCHECKS_PING_BASE is unset', () => {
    const fetchMock = vi.fn(async () => ({}))
    vi.stubEnv('HEALTHCHECKS_PING_BASE', '')
    configureHeartbeat({ fetch: fetchMock })
    registerWorker('outbox', 45_000, BASE_TIME_MS)

    beat('outbox', BASE_TIME_MS)

    expect(fetchMock).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })

  it('swallows ping failures and warns once', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    configureHeartbeat({
      base: 'https://hc-ping.com/k',
      fetch: () => Promise.reject(new Error('network')),
    })
    registerWorker('a', 45_000, BASE_TIME_MS)

    beat('a', BASE_TIME_MS)
    beat('a', BASE_TIME_MS + 120_000)
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(warnSpy).toHaveBeenCalledTimes(1)
    warnSpy.mockRestore()
  })
})
