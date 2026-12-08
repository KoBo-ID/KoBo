import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import {
  expect,
  test as base,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test'

const DEFAULT_AUDIT_DB_URL = 'postgresql://kobo:kobo@127.0.0.1:5433/kobo_e2e_flow_audit'
const DEFAULT_AUDIT_PORT = '3110'
const OUTBOX_POLL_ATTEMPTS = 40
const OUTBOX_POLL_INTERVAL_MS = 200
const MS_PER_DAY = 86_400_000
const DEFAULT_VIEWPORT = { width: 1280, height: 650 }
const DEFAULT_AUDIT_PASSWORD = 'Sandi-audit-123'

export const REPO_ROOT = path.resolve(__dirname, '../../..')
export const EVIDENCE_DIR = path.join(REPO_ROOT, 'notes/analysis/2026-11-23-flow-audit/evidence')
export const SCREENSHOT_DIR = path.join(EVIDENCE_DIR, 'screenshots')
export const TELEMETRY_CSV = path.join(EVIDENCE_DIR, 'flow-telemetry.csv')
export const OBSERVATIONS_JSONL = path.join(EVIDENCE_DIR, 'observed-behaviors.jsonl')

export const AUDIT_DB_URL = process.env.E2E_DATABASE_URL ?? DEFAULT_AUDIT_DB_URL

if (!AUDIT_DB_URL.includes('kobo_e2e_flow_audit')) {
  throw new Error(`[AUDIT GUARD] Refusing non-isolated DB URL: ${AUDIT_DB_URL}`)
}

export const BASE_URL = `http://127.0.0.1:${process.env.AUDIT_PORT ?? DEFAULT_AUDIT_PORT}`
export const E2E_CALLBACK_TOKEN = 'e2e-callback-token'
export const E2E_BUSINESS_ID = 'kobo-e2e-business'

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })

const CSV_HEADER = [
  'case_id',
  'flow_id',
  'domain',
  'persona',
  'viewport',
  'gate_profile',
  'status',
  'assertions_passed',
  'assertions_failed',
  'dead_end_hit',
  'state_sync_mismatch',
  'optimal_steps',
  'actual_steps',
  'efficiency_ratio',
  'click_count',
  'duration_ms',
  'max_interaction_latency_ms',
  'console_error_count',
  'page_error_count',
  'unexpected_http_4xx_5xx_count',
  'lcp_ms',
  'cls_score',
  'horizontal_overflow_px',
  'min_interactive_target_px',
  'keyboard_completable',
  'focus_visible_ok',
  'aria_status_announced',
  'broken_img_count',
  'unnamed_icon_btn_count',
  'nested_interactive_count',
  'screenshot_paths',
  'notes',
].join(',')

export function ensureTelemetryHeader() {
  if (!fs.existsSync(TELEMETRY_CSV)) {
    fs.writeFileSync(TELEMETRY_CSV, CSV_HEADER + '\n', 'utf8')
  }
}

function escapeCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export interface TelemetryRow {
  case_id: string
  flow_id: string
  domain: string
  persona: string
  viewport: string
  gate_profile: 'P1' | 'P2' | 'P3'
  status: 'PASS' | 'PARTIAL' | 'FAIL' | 'BLOCKED'
  assertions_passed: number
  assertions_failed: number
  dead_end_hit: number
  state_sync_mismatch: number
  optimal_steps: number
  actual_steps: number
  click_count: number
  duration_ms: number
  max_interaction_latency_ms: number
  console_error_count: number
  page_error_count: number
  unexpected_http_4xx_5xx_count: number
  lcp_ms: number | null
  cls_score: number | null
  horizontal_overflow_px: number
  min_interactive_target_px: number | null
  keyboard_completable: 'yes' | 'partial' | 'no' | 'n/a'
  focus_visible_ok: 'yes' | 'no' | 'n/a'
  aria_status_announced: 'yes' | 'no' | 'n/a'
  broken_img_count: number
  unnamed_icon_btn_count: number
  nested_interactive_count: number
  screenshot_paths: string[]
  notes: string
}

export function appendTelemetry(row: TelemetryRow) {
  ensureTelemetryHeader()

  const ratio = row.optimal_steps > 0 ? +(row.actual_steps / row.optimal_steps).toFixed(2) : 1
  const columns = [
    row.case_id,
    row.flow_id,
    row.domain,
    row.persona,
    row.viewport,
    row.gate_profile,
    row.status,
    row.assertions_passed,
    row.assertions_failed,
    row.dead_end_hit,
    row.state_sync_mismatch,
    row.optimal_steps,
    row.actual_steps,
    ratio,
    row.click_count,
    Math.round(row.duration_ms),
    Math.round(row.max_interaction_latency_ms),
    row.console_error_count,
    row.page_error_count,
    row.unexpected_http_4xx_5xx_count,
    row.lcp_ms === null ? '' : Math.round(row.lcp_ms),
    row.cls_score === null ? '' : Number(row.cls_score.toFixed(4)),
    Math.round(row.horizontal_overflow_px),
    row.min_interactive_target_px === null ? '' : Math.round(row.min_interactive_target_px),
    row.keyboard_completable,
    row.focus_visible_ok,
    row.aria_status_announced,
    row.broken_img_count,
    row.unnamed_icon_btn_count,
    row.nested_interactive_count,
    row.screenshot_paths.join(';'),
    row.notes,
  ]
  const csvRow = columns.map(escapeCsvCell).join(',')

  fs.appendFileSync(TELEMETRY_CSV, csvRow + '\n', 'utf8')
}

export function logObservation(entry: Record<string, unknown>) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry })
  fs.appendFileSync(OBSERVATIONS_JSONL, line + '\n', 'utf8')
}

export interface PageProbe {
  consoleErrors: string[]
  pageErrors: string[]
  httpErrors: { status: number; url: string }[]
  allowedHttpPatterns: RegExp[]
  allowHttp: (pattern: RegExp) => void
  unexpectedHttpErrors: () => { status: number; url: string }[]
  unexpectedConsoleErrors: () => string[]
  measureDom: () => Promise<DomAuditMetrics>
  snap: (name: string, fullPage?: boolean) => Promise<string>
  measureAction: <T>(action: () => Promise<T>) => Promise<{ result: T; latencyMs: number }>
  maxLatencyMs: number
  clicks: number
  screenshots: string[]
}

export interface DomAuditMetrics {
  lcpMs: number | null
  cls: number | null
  horizontalOverflowPx: number
  minInteractiveTargetPx: number | null
  brokenImgCount: number
  unnamedIconBtnCount: number
  nestedInteractiveCount: number
  h1Count: number
  mainCount: number
  duplicateIdCount: number
}

const PERF_INIT_SCRIPT = () => {
  const perfWindow = window as unknown as { __auditPerf?: { lcp: number | null; cls: number } }
  const auditPerf: { lcp: number | null; cls: number } = { lcp: null, cls: 0 }
  perfWindow.__auditPerf = auditPerf

  try {
    new PerformanceObserver((list) => {
      const entries = list.getEntries()
      const lastEntry = entries[entries.length - 1]

      if (lastEntry) {
        auditPerf.lcp = lastEntry.startTime
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true })
  } catch {}

  try {
    new PerformanceObserver((list) => {
      const entries = list.getEntries() as unknown as {
        hadRecentInput?: boolean
        value?: number
      }[]

      for (const entry of entries) {
        if (!entry.hadRecentInput && typeof entry.value === 'number') {
          auditPerf.cls += entry.value
        }
      }
    }).observe({ type: 'layout-shift', buffered: true })
  } catch {}
}

export async function attachProbe(page: Page): Promise<PageProbe> {
  await page.addInitScript(PERF_INIT_SCRIPT)

  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const httpErrors: { status: number; url: string }[] = []
  const allowedHttpPatterns: RegExp[] = []
  const screenshots: string[] = []

  const probe: PageProbe = {
    consoleErrors,
    pageErrors,
    httpErrors,
    allowedHttpPatterns,
    maxLatencyMs: 0,
    clicks: 0,
    screenshots,
    allowHttp(pattern: RegExp) {
      allowedHttpPatterns.push(pattern)
    },
    unexpectedHttpErrors() {
      return httpErrors.filter(
        (httpError) =>
          !allowedHttpPatterns.some((pattern) =>
            pattern.test(`${httpError.status} ${httpError.url}`),
          ),
      )
    },
    unexpectedConsoleErrors() {
      return consoleErrors.filter((message) => {
        if (!message.includes('Failed to load resource')) {
          return true
        }

        const statusMatch = message.match(/status of (\d{3})/)

        if (!statusMatch) {
          return true
        }

        const statusCode = Number(statusMatch[1])
        const isAllowedStatus = httpErrors.some(
          (httpError) =>
            httpError.status === statusCode
            && allowedHttpPatterns.some((pattern) =>
              pattern.test(`${httpError.status} ${httpError.url}`),
            ),
        )

        return !isAllowedStatus
      })
    },
    async measureAction<T>(action: () => Promise<T>) {
      const startedAtMs = Date.now()
      const result = await action()
      const latencyMs = Date.now() - startedAtMs

      if (latencyMs > probe.maxLatencyMs) {
        probe.maxLatencyMs = latencyMs
      }

      probe.clicks += 1

      return { result, latencyMs }
    },
    async snap(name: string, fullPage = false) {
      const safeFilename = name.replace(/[^a-zA-Z0-9_-]/g, '_') + '.png'
      const absolutePath = path.join(SCREENSHOT_DIR, safeFilename)
      await page.screenshot({ path: absolutePath, fullPage })

      const relativePath = `evidence/screenshots/${safeFilename}`
      screenshots.push(relativePath)

      return relativePath
    },
    async measureDom(): Promise<DomAuditMetrics> {
      return page.evaluate(() => {
        const perfWindow = window as unknown as {
          __auditPerf?: { lcp: number | null; cls: number }
        }
        const horizontalOverflowPx = Math.max(
          0,
          document.documentElement.scrollWidth - window.innerWidth,
        )
        const allImages = Array.from(document.querySelectorAll('img'))
        const visibleImages = allImages.filter((image) => {
          const rect = image.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        const brokenImgCount = visibleImages.filter(
          (image) => image.complete && image.naturalWidth === 0,
        ).length

        const interactiveSelector =
          'a, button, input, select, textarea, [role="button"], [role="tab"]'
        const allInteractives = Array.from(
          document.querySelectorAll<HTMLElement>(interactiveSelector),
        )
        const visibleInteractives = allInteractives.filter((element) => {
          const style = getComputedStyle(element)
          const isHidden =
            style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0'

          if (isHidden) {
            return false
          }

          const rect = element.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0 && !element.classList.contains('skip-link')
        })

        let minInteractiveTargetPx: number | null = null
        let unnamedIconBtnCount = 0

        for (const element of visibleInteractives) {
          const rect = element.getBoundingClientRect()
          const minDimension = Math.min(rect.width, rect.height)
          const isButtonOrLink =
            element.tagName === 'BUTTON'
            || element.getAttribute('role') === 'button'
            || element.tagName === 'A'

          if (isButtonOrLink) {
            if (minInteractiveTargetPx === null || minDimension < minInteractiveTargetPx) {
              minInteractiveTargetPx = minDimension
            }
          }

          const isButton =
            element.tagName === 'BUTTON' || element.getAttribute('role') === 'button'

          if (isButton) {
            const text = (element.innerText || '').trim()
            const aria = (
              element.getAttribute('aria-label')
              || element.getAttribute('aria-labelledby')
              || element.getAttribute('title')
              || ''
            ).trim()

            if (!text && !aria) {
              unnamedIconBtnCount += 1
            }
          }
        }

        const nestedInteractiveCount = document.querySelectorAll(
          'a button, button a, a a, button button',
        ).length
        const h1Count = document.querySelectorAll('h1').length
        const mainCount = document.querySelectorAll('main').length
        const elementsWithId = Array.from(document.querySelectorAll('[id]'))
        const rawIds = elementsWithId.map((element) => element.id)
        const ids = rawIds.filter(Boolean)
        const duplicateIdCount = ids.length - new Set(ids).size

        return {
          lcpMs: perfWindow.__auditPerf?.lcp ?? null,
          cls: perfWindow.__auditPerf?.cls ?? null,
          horizontalOverflowPx,
          minInteractiveTargetPx,
          brokenImgCount,
          unnamedIconBtnCount,
          nestedInteractiveCount,
          h1Count,
          mainCount,
          duplicateIdCount,
        }
      })
    },
  }

  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text())
    }
  })
  page.on('pageerror', (error) => {
    pageErrors.push(error.message)
  })
  page.on('response', (response) => {
    if (response.status() >= 400) {
      const url = response.url()

      if (url.includes('127.0.0.1')) {
        httpErrors.push({ status: response.status(), url })
      }
    }
  })

  return probe
}

let ipCounter = 1

export const uniqueIp = () =>
  `10.99.${Math.floor(Math.random() * 240) + 1}.${(ipCounter++ % 240) + 1}`

export async function ownIp(page: Page) {
  const ip = uniqueIp()
  await page.route('**/api/auth/**', (route) =>
    route.continue({ headers: { ...route.request().headers(), 'cf-connecting-ip': ip } }),
  )
}

export async function sql<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const { default: pg } = await import('pg')
  const client = new pg.Client({ connectionString: AUDIT_DB_URL })

  await client.connect()

  try {
    return (await client.query(text, params)).rows as T[]
  } finally {
    await client.end()
  }
}

export async function outboxCode(
  to: string,
  template: string,
  notCode?: string,
): Promise<string> {
  const query =
    'SELECT payload FROM "EmailOutbox" WHERE "to" = $1 AND template = $2 '
    + 'ORDER BY "createdAt" DESC LIMIT 1'

  for (let i = 0; i < OUTBOX_POLL_ATTEMPTS; i++) {
    const rows = await sql<{ payload: { code?: string } }>(query, [to, template])
    const code = rows[0]?.payload?.code

    if (code && code !== notCode) {
      return code
    }

    await new Promise((resolve) => setTimeout(resolve, OUTBOX_POLL_INTERVAL_MS))
  }

  throw new Error(`No ${template} code in EmailOutbox for ${to}`)
}

export async function outboxLink(to: string, template: string): Promise<string> {
  const query =
    'SELECT payload FROM "EmailOutbox" WHERE "to" = $1 AND template = $2 '
    + 'ORDER BY "createdAt" DESC LIMIT 1'

  for (let i = 0; i < OUTBOX_POLL_ATTEMPTS; i++) {
    const rows = await sql<{ payload: { url?: string } }>(query, [to, template])
    const url = rows[0]?.payload?.url

    if (url) {
      return url
    }

    await new Promise((resolve) => setTimeout(resolve, OUTBOX_POLL_INTERVAL_MS))
  }

  throw new Error(`No ${template} link in EmailOutbox for ${to}`)
}

type Requester = APIRequestContext | Page | BrowserContext

const requestOf = (requester: Requester): APIRequestContext =>
  'request' in requester ? requester.request : requester

export async function trpcPost<T>(
  requester: Requester,
  procedure: string,
  data: unknown,
): Promise<T> {
  const response = await requestOf(requester).post(`${BASE_URL}/api/trpc/${procedure}`, {
    data,
    headers: { origin: BASE_URL },
  })
  const responseText = await response.text()
  expect(
    response.ok(),
    `trpcPost ${procedure} failed (${response.status()}): ${responseText}`,
  ).toBe(true)

  const body = JSON.parse(responseText) as { result: { data: { json?: T } & T } }

  return (body.result.data.json ?? body.result.data) as T
}

export async function trpcGet<T>(
  requester: Requester,
  procedure: string,
  input?: unknown,
): Promise<T> {
  const queryString =
    input !== undefined ? `?input=${encodeURIComponent(JSON.stringify(input))}` : ''
  const response = await requestOf(requester).get(`${BASE_URL}/api/trpc/${procedure}${queryString}`)
  const responseText = await response.text()
  expect(
    response.ok(),
    `trpcGet ${procedure} failed (${response.status()}): ${responseText}`,
  ).toBe(true)

  const body = JSON.parse(responseText) as { result: { data: { json?: T } & T } }

  return (body.result.data.json ?? body.result.data) as T
}

export async function trpcRaw(
  requester: Requester,
  procedure: string,
  data: unknown,
  method: 'POST' | 'GET' = 'POST',
) {
  const queryString =
    data !== undefined ? `?input=${encodeURIComponent(JSON.stringify(data))}` : ''
  const response =
    method === 'POST'
      ? await requestOf(requester).post(`${BASE_URL}/api/trpc/${procedure}`, {
        data,
        headers: { origin: BASE_URL },
      })
      : await requestOf(requester).get(`${BASE_URL}/api/trpc/${procedure}${queryString}`)

  let body: {
    error?: { message?: string; data?: { code?: string } }
    result?: { data: { json?: unknown } & Record<string, unknown> }
  } = {}

  try {
    body = (await response.json()) as typeof body
  } catch {}

  return {
    status: response.status(),
    message: body.error?.message,
    code: body.error?.data?.code,
    data: body.result ? (body.result.data.json ?? body.result.data) : undefined,
  }
}

export async function loginDemo(page: Page, persona: 'student' | 'owner') {
  const response = await page.context().request.post(`${BASE_URL}/api/auth/demo-login`, {
    data: { as: persona },
    headers: { origin: BASE_URL, 'cf-connecting-ip': uniqueIp() },
  })
  expect(response.ok(), `demo-login ${persona}`).toBe(true)
}

export async function signUpVerified(page: Page, label: string, name = 'Mahasiswa Audit') {
  const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1e5)}@example.com`
  const headers = { origin: BASE_URL, 'cf-connecting-ip': uniqueIp() }

  const signUpResponse = await page.context().request.post(`${BASE_URL}/api/auth/sign-up/email`, {
    data: { name, email, password: DEFAULT_AUDIT_PASSWORD },
    headers,
  })
  expect(signUpResponse.ok(), `sign-up ${email}: ${await signUpResponse.text()}`).toBe(true)

  const otp = await outboxCode(email, 'verify-email')
  const verifyResponse = await page.context().request.post(
    `${BASE_URL}/api/auth/email-otp/verify-email`,
    {
      data: { email, otp },
      headers,
    },
  )
  expect(verifyResponse.ok(), `verify-email ${email}`).toBe(true)

  const [{ id: userId }] = await sql<{ id: string }>(
    'SELECT id FROM "User" WHERE email = $1',
    [email],
  )

  return { email, userId, password: DEFAULT_AUDIT_PASSWORD }
}

export async function newAuditContext(browser: Browser, viewport = DEFAULT_VIEWPORT) {
  const ctx = await browser.newContext({ baseURL: BASE_URL, viewport, reducedMotion: 'reduce' })
  const page = await ctx.newPage()

  await ownIp(page)
  const probe = await attachProbe(page)

  return { ctx, page, probe }
}

export async function grantStudentVerified(
  userId: string,
  campusId: string | null = 'binus-syahdan',
  campus = 'BINUS',
  days = 365,
) {
  const query =
    'UPDATE "User" SET campus = $2, "campusEmail" = $3, "campusEmailVerifiedAt" = now(), '
    + '"campusVerifiedVia" = \'EMAIL\', "campusVerifiedUntil" = now() + make_interval(days => $4), '
    + '"verifiedCampusId" = $5 WHERE id = $1'
  await sql(query, [
    userId,
    campus,
    `ver-${userId.slice(0, 8)}-${Date.now()}@binus.ac.id`,
    days,
    campusId,
  ])
}

export async function grantConsents(page: Page) {
  await trpcPost(page, 'auth.updateEmergencyContact', {
    name: 'Ibu Wali Audit',
    relation: 'Ibu',
    phone: '081234567890',
    consent: true,
  })
  await trpcPost(page, 'auth.acceptTerms', { version: '2026-10-28-draf' })
}

export async function newVerifiedStudent(
  browser: Browser,
  options: {
    label: string
    campusId?: string | null
    campus?: string
    consents?: boolean
    viewport?: { width: number; height: number }
  },
) {
  const { ctx, page, probe } = await newAuditContext(browser, options.viewport)
  const { email, userId, password } = await signUpVerified(page, options.label)

  if (options.campusId !== undefined) {
    await grantStudentVerified(userId, options.campusId, options.campus ?? 'BINUS')
  }

  if (options.consents) {
    await grantConsents(page)
  }

  return { ctx, page, probe, email, userId, password }
}

interface OwnerKosRoom {
  id: string
  roomNumber: string
  floor: number
  type: string
  size: string
  bedType: string
  priceMonthly: number
}

export async function newApprovedOwner(
  browser: Browser,
  options: {
    label: string
    rooms?: number
    price?: number
    discount?: number
    maxOccupants?: number
    approve?: boolean
  },
) {
  const { ctx, page, probe } = await newAuditContext(browser)
  const { email, userId } = await signUpVerified(page, options.label, `Pemilik ${options.label}`)

  await trpcPost(page, 'owner.becomeOwner', { phone: '081234567890', ownershipType: 'PEMILIK' })

  if (options.approve !== false) {
    await sql(
      'UPDATE "OwnerProfile" SET "approvedAt" = now(), "verificationStatus" = \'DISETUJUI\' WHERE "userId" = $1',
      [userId],
    )
  }

  let kosId = ''
  let kosName = ''
  let rooms: { id: string; roomNumber: string }[] = []

  if (options.approve !== false && (options.rooms ?? 2) > 0) {
    kosName = `Kos Audit ${options.label} ${Date.now()}`
    const created = await trpcPost<{ id: string }>(page, 'owner.kos.create', {
      name: kosName,
      gender: 'CAMPUR',
      address: 'Jl. Audit Flow No. 10',
      district: 'Kemanggisan',
      city: 'Jakarta Barat',
      lat: -6.2015,
      lng: 106.7825,
      electricityType: 'INCLUDED',
      privateAmenities: [],
      sharedAmenities: [],
      studentDiscountAmount: options.discount ?? 100_000,
      initialRooms: { count: options.rooms ?? 2, priceMonthly: options.price ?? 1_500_000 },
    })
    kosId = created.id

    const myKosList = await trpcGet<{ id: string; rooms: OwnerKosRoom[] }[]>(page, 'owner.myKos')
    const createdKos = myKosList.find((kos) => kos.id === kosId)

    if (!createdKos) {
      throw new Error(`Expected newly created kos ${kosId} in owner.myKos response`)
    }

    const fullRooms = createdKos.rooms
    rooms = fullRooms.map((room) => ({ id: room.id, roomNumber: room.roomNumber }))

    if (options.maxOccupants && options.maxOccupants > 1) {
      for (const room of fullRooms) {
        await trpcPost(page, 'owner.room.update', {
          kosId,
          roomId: room.id,
          roomNumber: room.roomNumber,
          floor: room.floor,
          type: room.type,
          size: room.size,
          bedType: room.bedType,
          priceMonthly: room.priceMonthly,
          maxOccupants: options.maxOccupants,
        })
      }
    }
  }

  return { ctx, page, probe, email, userId, kosId, kosName, rooms }
}

export function wibDate(plusDays = 0): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + plusDays * MS_PER_DAY))
}

export async function hook<T = unknown>(
  requester: Requester,
  endpointPath: string,
  body: unknown,
): Promise<T> {
  const response = await requestOf(requester).post(`${BASE_URL}/api/__e2e/${endpointPath}`, {
    data: body,
  })
  const json = (await response.json()) as { ok: boolean; result?: T; error?: string }
  expect(response.ok() && json.ok, `hook ${endpointPath}: ${JSON.stringify(json)}`).toBe(true)

  return json.result as T
}

export const tick = (
  requester: Requester,
  worker: 'sweep' | 'refunds' | 'waitlist' | 'outbox' | 'notify',
  now?: string | Date,
) => hook(requester, 'tick', { worker, ...(now ? { now: new Date(now).toISOString() } : {}) })

export const xendit = {
  session: (
    requester: Requester,
    paymentId: string,
    state: 'ACTIVE' | 'COMPLETED' | 'EXPIRED',
  ) => hook(requester, 'xendit/session', { paymentId, state }),
  refundMode: (
    requester: Requester,
    paymentId: string,
    mode: 'SUCCEEDED' | 'PENDING' | 'FAILED' | 'ERROR',
  ) => hook(requester, 'xendit/refund', { paymentId, mode }),
  outage: (requester: Requester, invoiceId: string) =>
    hook(requester, 'xendit/outage', { invoiceId }),
}

export async function webhook(
  requester: Requester,
  body: unknown,
  token: string | null = E2E_CALLBACK_TOKEN,
) {
  const response = await requestOf(requester).post(`${BASE_URL}/api/webhooks/xendit`, {
    data: body,
    headers: token === null ? {} : { 'x-callback-token': token },
  })
  const json = (await response.json()) as { ok: boolean; result?: string; error?: string }

  return { status: response.status(), json }
}

export function sessionCompleted(paymentId: string, amount: number, at?: string | Date) {
  const timestampIso = new Date(at ?? Date.now()).toISOString()
  return {
    event: 'payment_session.completed',
    business_id: E2E_BUSINESS_ID,
    created: timestampIso,
    data: {
      payment_session_id: `ps_e2e_${paymentId}`,
      reference_id: paymentId,
      amount,
      currency: 'IDR',
      status: 'COMPLETED',
      updated: timestampIso,
      payment_request_id: `pr_e2e_${paymentId}`,
      payment_id: `py_e2e_${paymentId}`,
    },
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

export async function stubXenditCheckout(context: BrowserContext) {
  await context.route('https://checkout-staging.xendit.co/**', async (route) => {
    const url = new URL(route.request().url())
    const successUrl = escapeHtml(url.searchParams.get('success') ?? '/')
    const failureUrl = escapeHtml(url.searchParams.get('failure') ?? '/')
    await route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Checkout simulasi</title></head><body>
<h1>Checkout simulasi</h1>
<a href="${successUrl}">Bayar (simulasi)</a>
<a href="${failureUrl}">Batalkan</a>
</body></html>`,
    })
  })
}

export function runBackendCli(scriptRelativePath: string, args: string[]) {
  const backendDir = path.join(REPO_ROOT, 'backend')
  const tsxCliPath = path.join(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs')
  const result = spawnSync(process.execPath, [tsxCliPath, scriptRelativePath, ...args], {
    cwd: backendDir,
    env: {
      ...process.env,
      DATABASE_URL: AUDIT_DB_URL,
      ALLOW_FAKE_STORAGE: '1',
      ALLOW_CONSOLE_EMAIL: '1',
      RESEND_API_KEY: '',
    },
    encoding: 'utf8',
  })

  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

export const MINIMAL_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
  0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
  0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20,
  0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27,
  0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x1f, 0x00, 0x00, 0x01, 0x05, 0x01, 0x01,
  0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04,
  0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f,
  0x00, 0x7f, 0x00, 0xff, 0xd9,
])

export const MINIMAL_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8')

export const test = base
export { expect }
