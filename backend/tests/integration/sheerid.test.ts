import { createHmac } from 'node:crypto'

import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../../src/app.ts'
import { resetDb } from '../../src/db/seed.ts'
import {
  HttpSheerIdClient,
  SHEERID_CONSENT_VERSION,
  outcomeOf,
  settleSheerId,
  sheerIdEnv,
  verifySheerIdSignature,
  type SheerIdClient,
  type SheerIdService,
  type SheerIdVerificationState,
} from '../../src/sheerid.ts'
import {
  DEMO_STUDENT_ID,
  auth,
  callerFor,
  newStudent,
  paymentService,
  prisma,
  storage,
} from '../helpers.ts'

const WEBHOOK_SECRET = 'whsec-test'
const DAY_MS = 86_400_000
const YEAR_MS = 365 * DAY_MS
const CLOCK_SKEW_MS = 5_000

beforeEach(() => resetDb(prisma))

async function catchTrpcError(promise: Promise<unknown>): Promise<TRPCError | null> {
  try {
    await promise
    return null
  } catch (error: unknown) {
    return error as TRPCError
  }
}

async function getErrorCode(promise: Promise<unknown>) {
  const error = await catchTrpcError(promise)
  return error?.code
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be defined`)
  }
  return value
}

class FakeSheerId implements SheerIdClient {
  steps = new Map<string, SheerIdVerificationState>()
  purgedIds: string[] = []
  createdCount = 0
  shouldFailCreate = false
  shouldFailPurge = false

  async createVerification() {
    if (this.shouldFailCreate) {
      throw new Error('down')
    }

    this.createdCount += 1
    const verificationId = `v${this.createdCount.toString().padStart(24, '0')}`
    this.steps.set(verificationId, { currentStep: 'collectStudentPersonalInfo', errorIds: [] })

    return { verificationId }
  }

  async getVerification(id: string) {
    return this.steps.get(id) ?? { currentStep: 'error', errorIds: ['notFound'] }
  }

  async purgePersonData(id: string) {
    if (this.shouldFailPurge) {
      throw new Error('down')
    }
    this.purgedIds.push(id)
  }

  formUrl(id: string) {
    return `https://services.sheerid.com/verify/prog-test/?verificationId=${id}`
  }
}

function createSheerIdSetup(webhookSecret: string | null = WEBHOOK_SECRET) {
  const fakeClient = new FakeSheerId()
  const service: SheerIdService = { client: fakeClient, webhookSecret }
  return { fakeClient, service }
}

async function getFirstCampusId() {
  const campus = await prisma.campus.findFirstOrThrow({ orderBy: { id: 'asc' } })
  return campus.id
}

describe('sheerIdEnv (dev/test only fence)', () => {
  const fullEnv = {
    SHEERID_ENABLED: '1',
    SHEERID_PROGRAM_ID: 'p',
    SHEERID_CLIENT_ID: 'c',
    SHEERID_CLIENT_SECRET: 's',
  }

  it('is off unless SHEERID_ENABLED=1', () => {
    expect(sheerIdEnv({})).toBeNull()
    expect(sheerIdEnv({ ...fullEnv, SHEERID_ENABLED: 'true' })).toBeNull()
  })

  it('refuses to start in production, whatever else is set', () => {
    expect(
      () => sheerIdEnv({ ...fullEnv, NODE_ENV: 'production' }),
    ).toThrow(/refused in production/)
  })

  it('refuses a half configuration and names what is missing', () => {
    expect(
      () => sheerIdEnv({ SHEERID_ENABLED: '1', SHEERID_PROGRAM_ID: 'p' }),
    ).toThrow(/SHEERID_CLIENT_ID, SHEERID_CLIENT_SECRET/)
  })

  it('returns the config; the webhook secret is optional', () => {
    expect(sheerIdEnv({ ...fullEnv, NODE_ENV: 'development' })).toEqual(
      { programId: 'p', clientId: 'c', clientSecret: 's', webhookSecret: null },
    )
    expect(sheerIdEnv({ ...fullEnv, SHEERID_WEBHOOK_SECRET: 'w' })?.webhookSecret).toBe('w')
  })
})

describe('HttpSheerIdClient', () => {
  it('caches the OAuth token, sends only the programId, and builds the hosted form URL', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const mockFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init })

      if (url.startsWith('https://auth.sheerid.com/')) {
        return Response.json({ access_token: 'tok', expires_in: 2_592_000 })
      }
      if (url.endsWith('/verification')) {
        return Response.json({
          verificationId: 'abc123',
          currentStep: 'collectStudentPersonalInfo',
        })
      }
      if (url.endsWith('/purgePersonData')) {
        return new Response('', { status: 200 })
      }

      return Response.json({ currentStep: 'success', errorIds: [] })
    }) as typeof fetch
    const client = new HttpSheerIdClient(
      { programId: 'prog', clientId: 'id', clientSecret: 'sec', webhookSecret: null },
      mockFetch,
    )

    expect(await client.createVerification()).toEqual({ verificationId: 'abc123' })
    expect(await client.getVerification('abc123')).toEqual({ currentStep: 'success', errorIds: [] })
    await client.purgePersonData('abc123')

    const authCalls = calls.filter((call) => call.url.startsWith('https://auth.sheerid.com/'))
    const createCall = requireValue(
      calls.find((call) => call.url.endsWith('/verification')),
      'create verification call',
    )
    const purgeUrl = 'https://services.sheerid.com/rest/v2/verification/abc123/purgePersonData'
    const hasPurgeCall = calls.some(
      (call) => call.url === purgeUrl && call.init.method === 'POST',
    )

    expect(authCalls).toHaveLength(1)
    expect(JSON.parse(String(createCall.init.body))).toEqual({ programId: 'prog' })
    expect((createCall.init.headers as Record<string, string>).authorization).toBe('Bearer tok')
    expect(hasPurgeCall).toBe(true)
    expect(client.formUrl('abc123')).toBe(
      'https://services.sheerid.com/verify/prog/?verificationId=abc123',
    )
  })

  it('throws on a non-2xx answer', async () => {
    const mockFetch = (async (url: string) => {
      if (url.startsWith('https://auth')) {
        return Response.json({ access_token: 't' })
      }
      return new Response('no', { status: 500 })
    }) as typeof fetch
    const client = new HttpSheerIdClient(
      { programId: 'p', clientId: 'i', clientSecret: 's', webhookSecret: null },
      mockFetch,
    )

    await expect(client.createVerification()).rejects.toThrow(/500/)
  })
})

describe('verifySheerIdSignature / outcomeOf', () => {
  it('accepts only the lowercase-hex HMAC-SHA256 of the raw body', () => {
    const body = '{"verificationId":"v1","notifierEventType":"SUCCESS"}'
    const signature = createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex')

    expect(verifySheerIdSignature(body, signature, WEBHOOK_SECRET)).toBe(true)
    expect(verifySheerIdSignature(body, signature.toUpperCase(), WEBHOOK_SECRET)).toBe(true)
    expect(verifySheerIdSignature(body + ' ', signature, WEBHOOK_SECRET)).toBe(false)
    expect(verifySheerIdSignature(body, signature, 'other')).toBe(false)
    expect(verifySheerIdSignature(body, undefined, WEBHOOK_SECRET)).toBe(false)
    expect(verifySheerIdSignature(body, 'short', WEBHOOK_SECRET)).toBe(false)
  })

  it('maps steps to outcomes', () => {
    expect(outcomeOf('success')).toBe('SUCCESS')
    expect(outcomeOf('error')).toBe('FAILED')
    expect(outcomeOf('docUpload')).toBe('PENDING')
    expect(outcomeOf('pending')).toBe('PENDING')
  })
})

describe('studentVerification.sheeridStart', () => {
  it('is NOT_FOUND when SheerID is off', async () => {
    const student = await newStudent()
    expect(
      await getErrorCode(
        callerFor(student.id).studentVerification.sheeridStart(
          { campusId: await getFirstCampusId(), consent: true },
        ),
      ),
    ).toBe('NOT_FOUND')
  })

  it('refuses demo accounts, verified students, a missing consent and an unknown campus', async () => {
    const { service } = createSheerIdSetup()

    expect(
      await getErrorCode(
        callerFor(
          DEMO_STUDENT_ID,
          { isDemo: true, sheerid: service },
        ).studentVerification.sheeridStart({ campusId: await getFirstCampusId(), consent: true }),
      ),
    ).toBe('FORBIDDEN')

    const verifiedStudent = await newStudent()
    await prisma.user.update(
      {
        where: { id: verifiedStudent.id },
        data: {
          campusEmailVerifiedAt: new Date(),
          campusVerifiedVia: 'EMAIL',
          campusVerifiedUntil: new Date(Date.now() + DAY_MS),
        },
      },
    )

    expect(
      await getErrorCode(
        callerFor(verifiedStudent.id, { sheerid: service }).studentVerification.sheeridStart(
          { campusId: await getFirstCampusId(), consent: true },
        ),
      ),
    ).toBe('PRECONDITION_FAILED')

    const student = await newStudent()

    expect(
      await getErrorCode(
        callerFor(student.id, { sheerid: service }).studentVerification.sheeridStart(
          { campusId: await getFirstCampusId(), consent: false as never },
        ),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(
        callerFor(student.id, { sheerid: service }).studentVerification.sheeridStart(
          { campusId: 'nope', consent: true },
        ),
      ),
    ).toBe('BAD_REQUEST')
    expect(await prisma.sheerIdVerification.count()).toBe(0)
  })

  it('records the consent and returns the hosted form, storing no personal data', async () => {
    const { fakeClient, service } = createSheerIdSetup()
    const student = await newStudent()
    const campusId = await getFirstCampusId()

    const studentCaller = callerFor(student.id, { sheerid: service })
    const result = await studentCaller.studentVerification.sheeridStart(
      { campusId, consent: true },
    )

    const verificationRow = await prisma.sheerIdVerification.findFirstOrThrow(
      { where: { userId: student.id } },
    )
    expect(result.url).toBe(fakeClient.formUrl(verificationRow.verificationId))
    expect(verificationRow).toMatchObject(
      {
        status: 'PENDING',
        campusId,
        consentVersion: SHEERID_CONSENT_VERSION,
        purgedAt: null,
      },
    )
    expect(verificationRow.consentAt).toBeInstanceOf(Date)
  })

  it('is BAD_GATEWAY when SheerID is down, and writes nothing', async () => {
    const { fakeClient, service } = createSheerIdSetup()
    fakeClient.shouldFailCreate = true
    const student = await newStudent()

    expect(
      await getErrorCode(
        callerFor(student.id, { sheerid: service }).studentVerification.sheeridStart(
          { campusId: await getFirstCampusId(), consent: true },
        ),
      ),
    ).toBe('BAD_GATEWAY')
    expect(await prisma.sheerIdVerification.count()).toBe(0)
  })
})

async function startVerificationFlow() {
  const { fakeClient, service } = createSheerIdSetup()
  const student = await newStudent()

  await callerFor(student.id, { sheerid: service }).studentVerification.sheeridStart(
    { campusId: await getFirstCampusId(), consent: true },
  )
  const verificationRow = await prisma.sheerIdVerification.findFirstOrThrow(
    { where: { userId: student.id } },
  )

  return {
    fakeClient,
    service,
    student,
    verificationRow,
    studentCaller: callerFor(student.id, { sheerid: service }),
  }
}

describe('studentVerification.sheeridRefresh / settleSheerId', () => {
  it('keeps an unfinished verification PENDING and does not verify', async () => {
    const { fakeClient, verificationRow, studentCaller, student } = await startVerificationFlow()
    fakeClient.steps.set(verificationRow.verificationId, { currentStep: 'docUpload', errorIds: [] })

    const status = await studentCaller.studentVerification.sheeridRefresh()

    expect(status.state).toBe('NONE')
    expect(status.providers.sheerid).toBe(true)
    const updatedRow = await prisma.sheerIdVerification.findUniqueOrThrow(
      { where: { id: verificationRow.id } },
    )
    expect(updatedRow.lastStep).toBe('docUpload')
    const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(user.campusEmailVerifiedAt).toBeNull()
    expect(fakeClient.purgedIds).toEqual([])
  })

  it('on success verifies via SHEERID for at most 12 months, then purges the person at SheerID', async () => {
    const { fakeClient, verificationRow, studentCaller, student } = await startVerificationFlow()
    fakeClient.steps.set(verificationRow.verificationId, { currentStep: 'success', errorIds: [] })

    const status = await studentCaller.studentVerification.sheeridRefresh()

    expect(status).toMatchObject({ state: 'VERIFIED', via: 'SHEERID' })
    const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(user.campusVerifiedVia).toBe('SHEERID')
    const verifiedUntil = requireValue(user.campusVerifiedUntil, 'campusVerifiedUntil')
    expect(verifiedUntil.getTime() - Date.now()).toBeLessThanOrEqual(YEAR_MS + CLOCK_SKEW_MS)
    const updatedRow = await prisma.sheerIdVerification.findUniqueOrThrow(
      { where: { id: verificationRow.id } },
    )
    expect(updatedRow.status).toBe('SUCCESS')
    expect(updatedRow.purgedAt).not.toBeNull()
    expect(fakeClient.purgedIds).toEqual([verificationRow.verificationId])
  })

  it('on error records FAILED with the error ids, does not verify, and still purges', async () => {
    const { fakeClient, verificationRow, studentCaller, student } = await startVerificationFlow()
    fakeClient.steps.set(
      verificationRow.verificationId,
      { currentStep: 'error', errorIds: ['docReviewLimitExceeded'] },
    )

    await studentCaller.studentVerification.sheeridRefresh()

    const updatedRow = await prisma.sheerIdVerification.findUniqueOrThrow(
      { where: { id: verificationRow.id } },
    )
    expect(updatedRow).toMatchObject({ status: 'FAILED', errorIds: ['docReviewLimitExceeded'] })
    const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(user.campusEmailVerifiedAt).toBeNull()
    expect(fakeClient.purgedIds).toEqual([verificationRow.verificationId])
  })

  it('applies a result once even when the webhook and the refresh race, and retries a failed purge later', async () => {
    const { fakeClient, verificationRow } = await startVerificationFlow()
    fakeClient.steps.set(verificationRow.verificationId, { currentStep: 'success', errorIds: [] })
    fakeClient.shouldFailPurge = true

    const results = await Promise.all(
      [
        settleSheerId(prisma, fakeClient, verificationRow.verificationId),
        settleSheerId(prisma, fakeClient, verificationRow.verificationId),
      ],
    )

    expect(results).toEqual(['SUCCESS', 'SUCCESS'])
    const unpurgedRow = await prisma.sheerIdVerification.findUniqueOrThrow(
      { where: { id: verificationRow.id } },
    )
    expect(unpurgedRow.purgedAt).toBeNull()

    fakeClient.shouldFailPurge = false
    expect(await settleSheerId(prisma, fakeClient, verificationRow.verificationId)).toBe('SUCCESS')
    expect(fakeClient.purgedIds).toEqual([verificationRow.verificationId])
    const purgedRow = await prisma.sheerIdVerification.findUniqueOrThrow(
      { where: { id: verificationRow.id } },
    )
    expect(purgedRow.purgedAt).not.toBeNull()
  })

  it('ignores an unknown verificationId', async () => {
    const { fakeClient } = createSheerIdSetup()
    expect(await settleSheerId(prisma, fakeClient, 'unknown')).toBe('UNKNOWN')
  })
})

describe('POST /api/webhooks/sheerid', () => {
  function postWebhook(
    app: ReturnType<typeof createApp>,
    body: string,
    signature?: string,
  ) {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (signature) {
      headers['x-sheerid-signature'] = signature
    }
    return app.request('/api/webhooks/sheerid', { method: 'POST', body, headers })
  }

  function signBody(body: string) {
    return createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex')
  }

  it('is 404 when SheerID or its webhook secret is not configured', async () => {
    const disabledApp = createApp({ prisma, auth, storage, paymentService, sheerid: null })
    const noSecretApp = createApp(
      { prisma, auth, storage, paymentService, sheerid: createSheerIdSetup(null).service },
    )

    expect((await postWebhook(disabledApp, '{}')).status).toBe(404)
    expect((await postWebhook(noSecretApp, '{}')).status).toBe(404)
  })

  it('rejects a bad signature and a malformed body', async () => {
    const app = createApp(
      { prisma, auth, storage, paymentService, sheerid: createSheerIdSetup().service },
    )

    expect((await postWebhook(app, '{"verificationId":"v1"}', 'bad')).status).toBe(401)
    expect((await postWebhook(app, '{"verificationId":"v1"}')).status).toBe(401)
    expect((await postWebhook(app, 'not json', signBody('not json'))).status).toBe(400)
    expect(
      (await postWebhook(app, '{"verificationId":5}', signBody('{"verificationId":5}'))).status,
    ).toBe(400)
  })

  it('re-reads SheerID and verifies the student on a signed callback', async () => {
    const { fakeClient, service, verificationRow, student } = await startVerificationFlow()
    const app = createApp({ prisma, auth, storage, paymentService, sheerid: service })
    fakeClient.steps.set(verificationRow.verificationId, { currentStep: 'success', errorIds: [] })
    const body = JSON.stringify(
      { verificationId: verificationRow.verificationId, notifierEventType: 'SUCCESS' },
    )

    const response = await postWebhook(app, body, signBody(body))

    expect(response.status).toBe(200)
    const user = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(user.campusVerifiedVia).toBe('SHEERID')
    expect((await postWebhook(app, body, signBody(body))).status).toBe(200)
  })
})
