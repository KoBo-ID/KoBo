import type { Context } from 'hono'

export interface WorkerHealth {
  lastOkAt: string | null
  stale: boolean
}

export interface HealthSnapshot {
  status: 'ok' | 'degraded'
  db: 'ok' | 'down'
  workers: Record<string, WorkerHealth>
  version?: string
}

export const staleAfter = (intervalMs: number): number => intervalMs * 3
export const DAILY_STALE_MS = 26 * 3_600_000
const PING_MIN_GAP_MS = 60_000
const PING_TIMEOUT_MS = 5_000
const DB_TIMEOUT_MS = 2_000

interface WorkerState {
  thresholdMs: number
  registeredAt: number
  lastOk: number | null
  lastPing: number
}

const workers = new Map<string, WorkerState>()

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<unknown>
let pingBaseOverride: string | null | undefined
let fetchOverride: FetchLike | undefined
let hasWarned = false

export function configureHeartbeat(
  options: { base?: string | null; fetch?: FetchLike } = {},
): void {
  pingBaseOverride = options.base
  fetchOverride = options.fetch
  hasWarned = false
}

export function registerWorker(
  name: string,
  thresholdMs: number,
  now: number = Date.now(),
): void {
  const existing = workers.get(name)
  workers.set(name, {
    thresholdMs,
    registeredAt: now,
    lastOk: existing?.lastOk ?? null,
    lastPing: existing?.lastPing ?? 0,
  })
}

export function beat(name: string, now: number = Date.now()): void {
  const worker = workers.get(name)
  if (!worker) {
    return
  }

  worker.lastOk = now
  const rawBase =
    pingBaseOverride !== undefined ? pingBaseOverride : process.env.HEALTHCHECKS_PING_BASE
  const base = rawBase?.trim().replace(/\/+$/, '')
  if (!base || now - worker.lastPing < PING_MIN_GAP_MS) {
    return
  }

  worker.lastPing = now
  try {
    const fetchFn: FetchLike = fetchOverride ?? ((url, init) => fetch(url, init))
    const pingUrl = `${base}/${encodeURIComponent(name)}`
    const init = { signal: AbortSignal.timeout(PING_TIMEOUT_MS) }
    void Promise.resolve(fetchFn(pingUrl, init)).catch(warnOnce)
  } catch (error) {
    warnOnce(error)
  }
}

function warnOnce(error: unknown): void {
  if (hasWarned) {
    return
  }
  hasWarned = true
  const message = error instanceof Error ? error.message : error
  console.warn('[health] healthcheck ping failed (further failures not logged):', message)
}

export function heartbeatJob<T>(
  name: string,
  intervalMs: number,
  job: () => Promise<T>,
): () => Promise<T> {
  registerWorker(name, staleAfter(intervalMs))
  return async () => {
    const result = await job()
    beat(name)
    return result
  }
}

export function snapshot(now: number = Date.now()): Record<string, WorkerHealth> {
  const result: Record<string, WorkerHealth> = {}
  for (const [name, worker] of workers) {
    result[name] = {
      lastOkAt: worker.lastOk === null ? null : new Date(worker.lastOk).toISOString(),
      stale: now - (worker.lastOk ?? worker.registeredAt) > worker.thresholdMs,
    }
  }
  return result
}

export function resetHealthRegistry(): void {
  workers.clear()
  configureHeartbeat()
}

export interface HealthOptions {
  checkDb: () => Promise<unknown>
  now?: () => number
  dbTimeoutMs?: number
}

export async function buildHealth({
  checkDb,
  now = Date.now,
  dbTimeoutMs = DB_TIMEOUT_MS,
}: HealthOptions): Promise<{ body: HealthSnapshot & { ok: boolean }; httpStatus: 200 | 503 }> {
  let db: 'ok' | 'down' = 'ok'
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('db timeout')), dbTimeoutMs)
    })
    await Promise.race([checkDb(), timeout])
  } catch {
    db = 'down'
  } finally {
    clearTimeout(timer)
  }

  const workerSnapshots = snapshot(now())
  const isDegraded =
    db === 'down' || Object.values(workerSnapshots).some((worker) => worker.stale)
  const version = process.env.APP_VERSION?.trim()
  const body = {
    ok: db === 'ok',
    status: isDegraded ? 'degraded' : 'ok',
    db,
    workers: workerSnapshots,
    ...(version ? { version } : {}),
  } as HealthSnapshot & { ok: boolean }

  return { body, httpStatus: db === 'ok' ? 200 : 503 }
}

export function healthHandler(options: HealthOptions) {
  return async (ctx: Context) => {
    const { body, httpStatus } = await buildHealth(options)
    return ctx.json(body, httpStatus)
  }
}
