import '../src/env.ts'

import { randomUUID } from 'node:crypto'

import { addDays, todayWIB } from '@kobo/shared/domain'

import { createApp } from '../src/app.ts'
import { createAuth } from '../src/auth.ts'
import { createPrisma } from '../src/db/client.ts'
import { NoGeocoder, type Geocoder } from '../src/geocode.ts'
import { MOCK_BUSINESS_ID, mockCompletedEvent, MockPaymentProvider } from '../src/payment/mock.ts'
import { PaymentService } from '../src/payment/service.ts'
import { applyPaymentEventTx } from '../src/payment/settlement.ts'
import type { RateLimiter } from '../src/rateLimit.ts'
import type { SheerIdService } from '../src/sheerid.ts'
import { createFakeStorage } from '../src/storage.ts'
import { appRouter } from '../src/trpc/router.ts'
import { createCallerFactory, type Context } from '../src/trpc/trpc.ts'

export const TEST_CALLBACK_TOKEN = 'test-callback-token-0123456789'
export const TEST_BUSINESS_ID = 'biz_test'

const IP_BYTE_MASK = 255
const DEFAULT_START_OFFSET_DAYS = 3
const DEFAULT_DURATION_MONTHS = 3
const LAPSED_OFFSET_MS = 1000
const DEFAULT_PASSWORD = 'Sandi-rahasia-123'
const DEFAULT_NAME = 'Penguji'
const SESSION_WEBHOOK_TIMESTAMP = '2026-10-14T03:00:00.000Z'

export const prisma = createPrisma(process.env.TEST_DATABASE_URL ?? '')
export const baseURL = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'
export const secret = process.env.BETTER_AUTH_SECRET ?? ''
export const auth = createAuth({ prisma, baseURL, secret })
export const storage = createFakeStorage()
export const paymentService = new PaymentService({
  defaultProvider: new MockPaymentProvider(),
  xenditWebhook: { callbackToken: TEST_CALLBACK_TOKEN, businessId: TEST_BUSINESS_ID },
})
export const app = createApp({ prisma, auth, storage, paymentService })

const makeCaller = createCallerFactory(appRouter)

interface CallerOptions {
  isDemo?: boolean
  paymentService?: PaymentService
  geocoder?: Geocoder
  limiter?: RateLimiter
  sheerid?: SheerIdService | null
}

function contextFor(userId: string | null, options: CallerOptions = {}): Context {
  const session = userId
    ? ({ user: { id: userId, isDemo: options.isDemo ?? false }, session: { userId } } as never)
    : null
  return {
    prisma,
    auth,
    storage,
    paymentService: options.paymentService ?? paymentService,
    geocoder: options.geocoder ?? new NoGeocoder(),
    limiter: options.limiter,
    sheerid: options.sheerid ?? null,
    headers: new Headers(),
    resHeaders: new Headers(),
    getSession: async () => session,
  }
}

export const caller = makeCaller(contextFor(null))

export function callerFor(userId: string, options: CallerOptions = {}) {
  return makeCaller(contextFor(userId, options))
}

let ipCounter = 0
export const nextIp = () => {
  const high = (ipCounter >> 16) & IP_BYTE_MASK
  const middle = (ipCounter >> 8) & IP_BYTE_MASK
  const low = ipCounter++ & IP_BYTE_MASK
  return `10.${high}.${middle}.${low}`
}

export interface ReqOptions {
  method?: string
  body?: unknown
  ip?: string
  cookie?: string
  headers?: Record<string, string>
}

export function request(path: string, options: ReqOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {
    origin: baseURL,
    'cf-connecting-ip': options.ip ?? nextIp(),
    ...options.headers,
  }
  if (options.cookie) {
    headers.cookie = options.cookie
  }
  const body = options.body === undefined ? undefined : JSON.stringify(options.body)
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
  }
  const defaultMethod = body === undefined ? 'GET' : 'POST'
  const method = options.method ?? defaultMethod
  return Promise.resolve(app.request(path, { method, headers, body }))
}

export function cookieFrom(response: Response): string {
  const pairs = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0])
  return pairs.filter((pair) => !pair.endsWith('=')).join('; ')
}

export function pathOf(url: string): string {
  const parsed = new URL(url)
  return parsed.pathname + parsed.search
}

export async function lastEmail(template: string, to?: string) {
  const rows = await prisma.emailOutbox.findMany({
    where: { template, ...(to ? { to } : {}) },
    orderBy: { createdAt: 'desc' },
    take: 1,
  })
  return rows[0]
    ? { ...rows[0], payload: rows[0].payload as { url: string; name: string; code: string } }
    : undefined
}

export async function verifyEmailWithCode(email: string, ip = nextIp()) {
  const mail = await lastEmail('verify-email', email)
  if (!mail) {
    throw new Error('no verification email queued')
  }
  return request('/api/auth/email-otp/verify-email', {
    ip,
    body: { email, otp: mail.payload.code },
  })
}

export async function registerAndSignIn(
  email: string,
  password = DEFAULT_PASSWORD,
  name = DEFAULT_NAME,
) {
  const signUp = await request('/api/auth/sign-up/email', { body: { name, email, password } })
  if (signUp.status !== 200) {
    throw new Error(`sign-up failed: ${signUp.status} ${await signUp.text()}`)
  }
  const verify = await verifyEmailWithCode(email)
  if (verify.status >= 400) {
    throw new Error(`verify failed: ${verify.status} ${await verify.text()}`)
  }
  const signIn = await request('/api/auth/sign-in/email', { body: { email, password } })
  if (signIn.status !== 200) {
    throw new Error(`sign-in failed: ${signIn.status} ${await signIn.text()}`)
  }
  return cookieFrom(signIn)
}

export async function demoCookie(as: 'student' | 'owner' | 'temanA' | 'temanB') {
  const response = await request('/api/auth/demo-login', { body: { as } })
  if (response.status !== 200) {
    throw new Error(`demo login failed: ${response.status} ${await response.text()}`)
  }
  return cookieFrom(response)
}

export async function me(cookie?: string) {
  const response = await request('/api/trpc/auth.me', { cookie })
  return ((await response.json()) as { result: { data: unknown } }).result.data as null | {
    user: { id: string; email: string; isDemo: boolean }
    isOwner: boolean
    ownerProfileId: string | null
    ownerApproved: boolean | null
    campusVerified: boolean
  }
}

export async function postXenditWebhook(
  body: unknown,
  options: { token?: string | null } = {},
): Promise<Response> {
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  const token = options.token === undefined ? TEST_CALLBACK_TOKEN : options.token
  if (token !== null) {
    headers['x-callback-token'] = token
  }
  return Promise.resolve(
    app.request('/api/webhooks/xendit', { method: 'POST', headers, body: raw }),
  )
}

export function sessionWebhook(
  type: 'completed' | 'expired',
  payment: { id: string; amount: number; providerSessionId: string | null },
  overrides: { data?: Record<string, unknown>; businessId?: string; updated?: string } = {},
) {
  const updated = overrides.updated ?? SESSION_WEBHOOK_TIMESTAMP
  const completedFields =
    type === 'completed'
      ? { payment_request_id: `pr_${payment.id}`, payment_id: `py_${payment.id}` }
      : {}
  return {
    event: `payment_session.${type}`,
    business_id: overrides.businessId ?? TEST_BUSINESS_ID,
    created: updated,
    data: {
      payment_session_id: payment.providerSessionId ?? `ps_${payment.id}`,
      reference_id: payment.id,
      amount: payment.amount,
      currency: 'IDR',
      status: type === 'completed' ? 'COMPLETED' : 'EXPIRED',
      updated,
      ...completedFields,
      ...overrides.data,
    },
  }
}

export const settleMock = async (paymentId: string) => {
  const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })
  return applyPaymentEventTx(
    prisma,
    { provider: 'MOCK', expectedBusinessId: MOCK_BUSINESS_ID },
    mockCompletedEvent(payment, new Date()),
  )
}

export const DEMO_STUDENT_ID = 'user-demo-student'
export const DEMO_TEMAN_A_ID = 'user-demo-teman-a'
export const DEMO_TEMAN_B_ID = 'user-demo-teman-b'

export async function vacantRoom(nth = 0) {
  const rooms = await prisma.room.findMany({
    where: { tenancies: { none: { status: { in: ['ACTIVE', 'PENDING'] } } } },
    orderBy: { id: 'asc' },
    include: { kos: true },
    take: nth + 1,
  })
  if (!rooms[nth]) {
    throw new Error('no vacant room in seed')
  }
  return rooms[nth]
}

let userSeq = 0
export async function newStudent() {
  const sequence = ++userSeq
  return prisma.user.create({
    data: {
      id: `test-student-${sequence}`,
      name: `Tester ${sequence}`,
      email: `tester-${sequence}@kobo.test`,
      emailVerified: true,
    },
  })
}

interface ApprovalFixtureOptions {
  startDate?: string
  durationMonths?: number
  note?: string
}

export async function approveApplication(
  userId: string,
  roomId: string,
  options: ApprovalFixtureOptions = {},
) {
  const room = await prisma.room.findUniqueOrThrow({
    where: { id: roomId },
    include: { kos: { include: { owner: { select: { userId: true } } } } },
  })
  const renter = callerFor(userId)
  const application = await renter.application.create({
    roomId,
    startDate: options.startDate ?? addDays(todayWIB(new Date()), DEFAULT_START_OFFSET_DAYS),
    durationMonths: options.durationMonths ?? DEFAULT_DURATION_MONTHS,
    note: options.note,
  })
  const decision = await callerFor(room.kos.owner.userId).application.decide({
    kosId: room.kosId,
    applicationId: application.id,
    decision: 'APPROVE',
  })
  if (!decision.tenancyId) {
    throw new Error('application approval did not create a tenancy')
  }
  const tenancy = await prisma.tenancy.findUniqueOrThrow({
    where: { id: decision.tenancyId },
    include: { invoices: { orderBy: [{ dueDate: 'asc' }, { id: 'asc' }] } },
  })
  const invoice = tenancy.invoices[0]
  if (!invoice) {
    throw new Error('application approval did not create an invoice')
  }
  return {
    applicationId: application.id,
    tenancyId: tenancy.id,
    invoiceId: invoice.id,
    tenancy,
    invoice,
    room,
  }
}

export async function createPendingMockPayment(invoiceId: string) {
  const invoice = await prisma.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: { amount: true },
  })
  const sessionId = `mock_session_${randomUUID()}`
  return prisma.payment.create({
    data: {
      invoiceId,
      provider: 'MOCK',
      providerSessionId: sessionId,
      providerBusinessId: MOCK_BUSINESS_ID,
      amount: invoice.amount,
      status: 'PENDING',
    },
  })
}

export async function cash(
  kosId: string,
  invoiceId: string,
  overrides: Record<string, unknown> = {},
) {
  const invoice = await prisma.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: { amount: true },
  })
  return {
    kosId,
    invoiceId,
    method: 'CASH' as const,
    confirmedAmount: invoice.amount,
    ...overrides,
  }
}

export const lapseAttempts = (invoiceId: string) =>
  prisma.payment.updateMany({
    where: { invoiceId, status: { in: ['CREATING', 'PENDING'] } },
    data: { expiresAt: new Date(Date.now() - LAPSED_OFFSET_MS) },
  })
