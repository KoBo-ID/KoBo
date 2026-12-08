import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import {
  app,
  approveApplication,
  baseURL,
  caller,
  callerFor,
  newStudent,
  postXenditWebhook,
  prisma,
  registerAndSignIn,
  request,
  sessionWebhook,
  TEST_BUSINESS_ID,
  TEST_CALLBACK_TOKEN,
  vacantRoom,
} from '../helpers.ts'
import { pendingApplication, startIn, twoOwners } from './gap-helpers.ts'

const TEST_PASSWORD = 'Sandi-rahasia-123'
const STREAM_CHUNK_BYTES = 64 * 1024
const STREAM_CHUNK_COUNT = 32
const CREDENTIAL_KEY_PATTERN =
  /"(password|passwordHash|hash|salt|accessToken|refreshToken|idToken|callbackToken|callback_token|apiKey|secret)"\s*:/i

beforeEach(() => resetDb(prisma))

function requireFirst<T>(items: T[], label: string): T {
  const first = items[0]

  if (first === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }

  return first
}

async function createPendingXenditAttempt() {
  const room = await vacantRoom()
  const student = await newStudent()
  const approved = await approveApplication(student.id, room.id, { durationMonths: 3 })
  const payment = await prisma.payment.create({
    data: {
      invoiceId: approved.invoiceId,
      provider: 'XENDIT',
      status: 'PENDING',
      amount: approved.invoice.amount,
      providerSessionId: `ps_${approved.invoiceId}`,
      providerBusinessId: TEST_BUSINESS_ID,
    },
  })

  return { approved, payment }
}

describe('a callback that is only almost right never credits', () => {
  it(
    'ignores GET, a token in the query string, and a token in the wrong header; the exact request does credit',
    async () => {
    const { approved, payment } = await createPendingXenditAttempt()
    const body = JSON.stringify(sessionWebhook('completed', payment))
    const readSettlementState = async () => ({
      payment: (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status,
      invoice: (await prisma.invoice.findUniqueOrThrow({ where: { id: approved.invoiceId } }))
        .status,
      tenancy: (await prisma.tenancy.findUniqueOrThrow({ where: { id: approved.tenancyId } }))
        .status,
    })

    const attempts: Response[] = [
      await app.request('/api/webhooks/xendit', {
        method: 'GET',
        headers: { 'x-callback-token': TEST_CALLBACK_TOKEN },
      }),
      await app.request(`/api/webhooks/xendit?x-callback-token=${TEST_CALLBACK_TOKEN}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }),
      await app.request('/api/webhooks/xendit', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: TEST_CALLBACK_TOKEN,
          'x-token': TEST_CALLBACK_TOKEN,
        },
        body,
      }),
    ]

    for (const attempt of attempts) {
      expect(attempt.status).toBeGreaterThanOrEqual(400)
    }

    expect(await readSettlementState()).toEqual({
      payment: 'PENDING',
      invoice: 'UNPAID',
      tenancy: 'PENDING',
    })
    expect(await prisma.paymentWebhookEvent.count()).toBe(0)

    const validResponse = await postXenditWebhook(JSON.parse(body))

    expect(validResponse.status).toBe(200)
    expect(await readSettlementState()).toEqual({
      payment: 'PAID',
      invoice: 'PAID',
      tenancy: 'ACTIVE',
    })
  })
})

describe('same origin, no CORS', () => {
  it(
    'sends no Access-Control-Allow-Origin to a foreign origin, on tRPC, on auth and on a preflight',
    async () => {
    const foreignOriginHeaders = { origin: 'https://evil.example' }

    const responses = [
      await request('/api/trpc/kos.list', { headers: foreignOriginHeaders }),
      await request('/api/auth/get-session', { headers: foreignOriginHeaders }),
      await app.request('/api/trpc/kos.list', {
        method: 'OPTIONS',
        headers: {
          ...foreignOriginHeaders,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      }),
    ]

    for (const response of responses) {
      expect(response.headers.get('access-control-allow-origin')).toBeNull()
      expect(response.headers.get('access-control-allow-credentials')).toBeNull()
    }
  })
})

describe(
  'session cookie flags (the foreign-origin check needs a production-mode server: see e2e/tests/gap-security.spec.ts)',
  () => {
  it('never sets a SameSite=None cookie', async () => {
    const email = `gap-cookie-${Date.now()}@kobo.test`
    await registerAndSignIn(email)

    const signInResponse = await request('/api/auth/sign-in/email', {
      body: { email, password: TEST_PASSWORD },
    })

    expect(signInResponse.status).toBe(200)
    const cookies = signInResponse.headers.getSetCookie()
    expect(cookies.length).toBeGreaterThan(0)

    for (const cookie of cookies) {
      expect(cookie).not.toMatch(/samesite=none/i)
    }
  })
})

describe('public and student-facing payloads leak nothing private', () => {
  it(
    'contains no credential field and no other account\'s email, nor a non-owner\'s phone',
    async () => {
    await prisma.user.updateMany({ where: { phone: null }, data: { phone: '0812999000' } })
    const { a: firstOwner } = await twoOwners()
    const kosId = requireFirst(firstOwner.kos, 'first owner kos').id
    const student = await newStudent()
    await prisma.user.update({ where: { id: student.id }, data: { phone: '0812111222' } })
    const otherUsers = await prisma.user.findMany({
      where: { id: { not: student.id } },
      select: { email: true, phone: true, ownerProfile: { select: { id: true } } },
    })

    const payloads: Record<string, unknown> = {
      'kos.list': await caller.kos.list(),
      'kos.detail': await caller.kos.detail({ id: kosId }),
      'kos.search': await caller.kos.search({}),
      'owner.publicProfile': await caller.owner.publicProfile({ id: firstOwner.id }),
      'waitlist.status': await caller.waitlist.status({ kosId }),
      'kos.detail (student)': await callerFor(student.id).kos.detail({ id: kosId }),
      'application.mine': await callerFor(student.id).application.mine(),
      'booking.mine': await callerFor(student.id).booking.mine(),
      'visit.mine': await callerFor(student.id).visit.mine(),
    }

    for (const [name, payload] of Object.entries(payloads)) {
      const json = JSON.stringify(payload)
      expect(CREDENTIAL_KEY_PATTERN.test(json), `${name} exposes a credential field`).toBe(false)

      for (const otherUser of otherUsers) {
        expect(json.includes(`"${otherUser.email}"`), `${name} exposes ${otherUser.email}`).toBe(
          false,
        )

        if (otherUser.phone && !otherUser.ownerProfile) {
          expect(
            json.includes(otherUser.phone),
            `${name} exposes a non-owner phone number`,
          ).toBe(false)
        }
      }
    }
  })
})

describe('the owner inbox never carries the emergency contact', () => {
  it(
    'keeps the emergency contact out of application.ownerList, owner.visits and owner.waitlistEntries before approval',
    async () => {
    const { a: firstOwner } = await twoOwners()
    const kosId = requireFirst(firstOwner.kos, 'first owner kos').id
    const room = await prisma.room.findFirstOrThrow({
      where: { kosId, tenancies: { none: { status: { in: ['ACTIVE', 'PENDING'] } } } },
    })
    const { renter } = await pendingApplication(room.id)
    await prisma.user.update({
      where: { id: renter.id },
      data: {
        phone: '0812777000',
        emergencyContactName: 'Bu Rahasia',
        emergencyContactRelation: 'Ibu',
        emergencyContactPhone: '0812888999',
        emergencyContactConsentAt: new Date(),
      },
    })
    await callerFor(renter.id).visit.create({ kosId, date: startIn(3), timeSlot: 'PAGI' })
    const ownerCaller = callerFor(firstOwner.userId)

    const payloads = [
      await ownerCaller.application.ownerList({ kosId }),
      await ownerCaller.owner.visits({ kosId }),
      await ownerCaller.owner.waitlistEntries({ kosId }),
    ]

    for (const payload of payloads) {
      const json = JSON.stringify(payload)
      expect(json).not.toContain('Bu Rahasia')
      expect(json).not.toContain('0812888999')
    }
  })
})

describe('sign-up input limits', () => {
  it('refuses a name over the 80-character profile limit and creates no account', async () => {
    const email = `gap-name-${Date.now()}@kobo.test`

    const response = await request('/api/auth/sign-up/email', {
      body: { name: 'x'.repeat(81), email, password: TEST_PASSWORD },
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      code: 'INVALID_PROFILE',
      message: 'Nama terlalu panjang (maksimal 80 karakter).',
    })
    expect(await prisma.user.count({ where: { email } })).toBe(0)
  })

  it('accepts a name of exactly 80 characters', async () => {
    const email = `gap-name80-${Date.now()}@kobo.test`

    const response = await request('/api/auth/sign-up/email', {
      body: { name: 'x'.repeat(80), email, password: TEST_PASSWORD },
    })

    expect(response.status).toBe(200)
    expect(await prisma.user.count({ where: { email } })).toBe(1)
  })

  it('answers a 2 MB body with a 413 and never a stored account', async () => {
    const email = `gap-big-${Date.now()}@kobo.test`

    const response = await request('/api/auth/sign-up/email', {
      body: { name: 'x'.repeat(2_000_000), email, password: TEST_PASSWORD },
    })

    expect(response.status).toBe(413)
    expect(await prisma.user.count({ where: { email } })).toBe(0)
  })

  it('answers a 2 MB streamed body without Content-Length with a 413 and no account', async () => {
    const email = `gap-stream-${Date.now()}@kobo.test`
    const encoder = new TextEncoder()
    const headChunk = encoder.encode(`{"email":"${email}","password":"${TEST_PASSWORD}","name":"`)
    const bodyChunk = encoder.encode('x'.repeat(STREAM_CHUNK_BYTES))
    let chunksSent = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksSent === 0) {
          controller.enqueue(headChunk)
        } else if (chunksSent <= STREAM_CHUNK_COUNT) {
          controller.enqueue(bodyChunk)
        } else {
          controller.enqueue(encoder.encode('"}'))
          controller.close()
        }

        chunksSent += 1
      },
    })

    const response = await app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        origin: baseURL,
        'content-type': 'application/json',
        'cf-connecting-ip': '10.77.0.9',
      },
      body: stream,
      duplex: 'half',
    } as RequestInit)

    expect(response.status).toBe(413)
    expect(await prisma.user.count({ where: { email } })).toBe(0)
  })
})

describe('origin and login CSRF on cookie-less auth routes', () => {
  function buildCredentials(tag: string) {
    return {
      email: `gap-origin-${tag}-${Date.now()}@kobo.test`,
      password: TEST_PASSWORD,
      name: 'Origin Test',
    }
  }

  function postBareAuth(path: string, headers: Record<string, string>, body: unknown) {
    const ipThirdOctet = Math.floor(Math.random() * 250)
    const ipFourthOctet = Math.floor(Math.random() * 250)

    return app.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': `10.88.${ipThirdOctet}.${ipFourthOctet}`,
        ...headers,
      },
      body: JSON.stringify(body),
    })
  }

  it('refuses a cookie-less sign-in and sign-up that carry a foreign Origin', async () => {
    const credentials = buildCredentials('evil')

    const signUpResponse = await postBareAuth(
      '/api/auth/sign-up/email',
      { origin: 'https://evil.example' },
      credentials,
    )

    expect(signUpResponse.status).toBe(403)
    expect(await prisma.user.count({ where: { email: credentials.email } })).toBe(0)

    const signInResponse = await postBareAuth(
      '/api/auth/sign-in/email',
      { origin: 'https://evil.example' },
      { email: credentials.email, password: credentials.password },
    )

    expect(signInResponse.status).toBe(403)
    expect(signInResponse.headers.getSetCookie()).toEqual([])
  })

  it('refuses a cross-site navigation by Fetch Metadata even without cookies', async () => {
    const credentials = buildCredentials('nav')

    const response = await postBareAuth(
      '/api/auth/sign-in/email',
      { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' },
      { email: credentials.email, password: credentials.password },
    )

    expect(response.status).toBe(403)
  })

  it(
    'accepts the app own Origin, and a request with neither Origin nor Referer (curl, native clients)',
    async () => {
    const ownOriginCredentials = buildCredentials('own')
    const noOriginCredentials = buildCredentials('none')

    const ownOriginResponse = await postBareAuth(
      '/api/auth/sign-up/email',
      { origin: baseURL },
      ownOriginCredentials,
    )
    const noOriginResponse = await postBareAuth(
      '/api/auth/sign-up/email',
      {},
      noOriginCredentials,
    )

    expect(ownOriginResponse.status).toBe(200)
    expect(noOriginResponse.status).toBe(200)
  })
})
