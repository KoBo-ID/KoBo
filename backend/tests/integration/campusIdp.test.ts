import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from '../../src/app.ts'
import { createAuth } from '../../src/auth.ts'
import { createCampusIdp, MICROSOFT_CONSUMER_TENANT, validateClaims } from '../../src/campusIdp.ts'
import { resetDb } from '../../src/db/seed.ts'
import {
  baseURL,
  cookieFrom,
  demoCookie,
  nextIp,
  paymentService,
  prisma,
  registerAndSignIn,
  secret,
  storage,
} from '../helpers.ts'

let jwksKeys: Record<string, unknown>[] = []
let jwksHits = 0
let jwksServer: Server
let jwksUrl = ''

const MICROSOFT_CONFIG = { clientId: 'ms-client-id', clientSecret: 'ms-secret' }
const GOOGLE_CONFIG = { clientId: 'google-client-id', clientSecret: 'google-secret' }
const TEST_KEY_ID = 'test-key-1'
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey']
let jwk: Record<string, unknown>

const issued = new Map<string, string>()
const verifiers = new Map<string, string>()

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }
  return value
}

const fakeFetch = (async (url: string, init: RequestInit) => {
  void url
  const form = new URLSearchParams(init.body as URLSearchParams)
  const code = form.get('code') ?? ''
  verifiers.set(code, form.get('code_verifier') ?? '')
  const idToken = issued.get(code)
  return idToken
    ? new Response(JSON.stringify({ id_token: idToken }), { status: 200 })
    : new Response('{}', { status: 400 })
}) as unknown as typeof fetch

let idp: ReturnType<typeof createCampusIdp>
let app: ReturnType<typeof createApp>

function sendRequest(
  targetApp: ReturnType<typeof createApp>,
  path: string,
  options: { cookie?: string; ip?: string } = {},
) {
  const headers: Record<string, string> = {
    origin: baseURL,
    'cf-connecting-ip': options.ip ?? nextIp(),
    ...(options.cookie ? { cookie: options.cookie } : {}),
  }
  return Promise.resolve(targetApp.request(path, { method: 'GET', headers }))
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000)
}

let codeSequence = 0

async function mintIdToken(
  provider: 'microsoft' | 'google',
  nonce: string,
  overrides: Record<string, unknown> = {},
  options: { kid?: string } = {},
) {
  const base =
    provider === 'microsoft'
      ? {
          iss: `https://login.microsoftonline.com/${overrides.tid ?? 'tid-x'}/v2.0`,
          aud: MICROSOFT_CONFIG.clientId,
          tid: 'tid-x',
          oid: 'oid-1',
          email: 'someone@elsewhere.example',
          preferred_username: 'someone@elsewhere.example',
        }
      : {
          iss: 'https://accounts.google.com',
          aud: GOOGLE_CONFIG.clientId,
          sub: 'sub-1',
          hd: 'binus.ac.id',
          email: 'someone@elsewhere.example',
        }
  const payload: Record<string, unknown> = {
    ...base,
    nonce,
    exp: nowSeconds() + 3600,
    iat: nowSeconds(),
    ...overrides,
  }

  for (const key of Object.keys(payload)) {
    if (payload[key] === undefined) {
      delete payload[key]
    }
  }

  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: options.kid ?? TEST_KEY_ID })
    .sign(privateKey)
}

interface Flow {
  state: string
  nonce: string
  cookie: string
  location: URL
  startResponse: Response
}

async function startFlow(
  sessionCookie: string,
  provider: 'microsoft' | 'google',
  targetApp = app,
): Promise<Flow> {
  const response = await sendRequest(
    targetApp,
    `/api/auth/campus-idp/start?provider=${provider}`,
    { cookie: sessionCookie },
  )
  expect(response.status, 'start').toBe(302)
  const locationHeader = requireValue(response.headers.get('location'), 'start redirect location')
  const location = new URL(locationHeader)
  const state = requireValue(location.searchParams.get('state'), 'oauth state')
  const nonce = requireValue(location.searchParams.get('nonce'), 'oauth nonce')

  return {
    state,
    nonce,
    cookie: `${sessionCookie}; ${cookieFrom(response)}`,
    location,
    startResponse: response,
  }
}

async function runFlow(
  sessionCookie: string,
  provider: 'microsoft' | 'google',
  overrides: Record<string, unknown> = {},
  mintNonce?: (nonce: string) => string,
) {
  const flowState = await startFlow(sessionCookie, provider)
  const code = `code-${++codeSequence}`
  const tokenNonce = mintNonce ? mintNonce(flowState.nonce) : flowState.nonce
  issued.set(code, await mintIdToken(provider, tokenNonce, overrides))
  const encodedState = encodeURIComponent(flowState.state)
  const callbackPath = `/api/auth/campus-idp/callback?code=${code}&state=${encodedState}`
  const response = await sendRequest(app, callbackPath, { cookie: flowState.cookie })

  return {
    response,
    flowState,
    code,
    redirectLocation: response.headers.get('location') ?? '',
  }
}

const findUserByEmail = (email: string) => prisma.user.findUniqueOrThrow({ where: { email } })

function findCampusWithTenant(shortNamePart: string) {
  return prisma.campus.findFirstOrThrow({
    where: { shortName: { contains: shortNamePart }, entraTenantIds: { isEmpty: false } },
  })
}

beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true })
  privateKey = pair.privateKey
  jwk = { ...(await exportJWK(pair.publicKey)), kid: TEST_KEY_ID, alg: 'RS256', use: 'sig' }
  jwksKeys = [jwk]
  jwksServer = createServer((req, res) => {
    void req
    jwksHits++
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ keys: jwksKeys }))
  })
  await new Promise<void>((resolve) => jwksServer.listen(0, '127.0.0.1', resolve))
  jwksUrl = `http://127.0.0.1:${(jwksServer.address() as AddressInfo).port}/keys`
  idp = createCampusIdp({
    microsoft: MICROSOFT_CONFIG,
    google: GOOGLE_CONFIG,
    jwksUrls: { microsoft: jwksUrl, google: jwksUrl },
    fetch: fakeFetch,
  })
  app = createApp({
    prisma,
    auth: createAuth({
      prisma,
      baseURL,
      secret,
      campusIdp: idp,
      campusIdpProviders: { microsoft: true, google: true },
    }),
    storage,
    paymentService,
  })
})

afterAll(() => new Promise<void>((resolve) => jwksServer.close(() => resolve())))

beforeEach(async () => {
  issued.clear()
  verifiers.clear()
  await resetDb(prisma)
})

afterEach(() => vi.restoreAllMocks())

describe('validateClaims (pure)', () => {
  const validationContext = {
    clientId: MICROSOFT_CONFIG.clientId,
    nonce: 'n1',
    now: new Date(2026, 10, 18),
  }
  const microsoftClaims = (overrides: Record<string, unknown> = {}) => ({
    iss: 'https://login.microsoftonline.com/t1/v2.0',
    aud: MICROSOFT_CONFIG.clientId,
    tid: 't1',
    oid: 'o1',
    nonce: 'n1',
    exp: Math.floor(validationContext.now.getTime() / 1000) + 600,
    ...overrides,
  })
  const googleClaims = (overrides: Record<string, unknown> = {}) => ({
    iss: 'accounts.google.com',
    aud: MICROSOFT_CONFIG.clientId,
    sub: 's1',
    hd: 'Binus.ac.id',
    nonce: 'n1',
    exp: Math.floor(validationContext.now.getTime() / 1000) + 600,
    ...overrides,
  })

  it('accepts good Microsoft and Google claims and returns only the identity fields', () => {
    expect(validateClaims('microsoft', microsoftClaims(), validationContext)).toEqual({
      provider: 'microsoft',
      tid: 't1',
      oid: 'o1',
      iss: 'https://login.microsoftonline.com/t1/v2.0',
    })
    expect(validateClaims('google', googleClaims(), validationContext)).toEqual({
      provider: 'google',
      sub: 's1',
      hd: 'binus.ac.id',
    })
    expect(
      validateClaims(
        'google',
        googleClaims({ iss: 'https://accounts.google.com' }),
        validationContext,
      ).provider,
    ).toBe('google')
  })

  it('rejects every broken claim', () => {
    const expiredAt = Math.floor(validationContext.now.getTime() / 1000) - 1
    const consumerIss = `https://login.microsoftonline.com/${MICROSOFT_CONSUMER_TENANT}/v2.0`
    const brokenCases: [string, () => unknown][] = [
      [
        'ms iss',
        () =>
          validateClaims(
            'microsoft',
            microsoftClaims({ iss: 'https://login.microsoftonline.com/other/v2.0' }),
            validationContext,
          ),
      ],
      [
        'ms v1 iss',
        () =>
          validateClaims(
            'microsoft',
            microsoftClaims({ iss: 'https://sts.windows.net/t1/' }),
            validationContext,
          ),
      ],
      [
        'ms aud',
        () =>
          validateClaims('microsoft', microsoftClaims({ aud: 'someone-else' }), validationContext),
      ],
      [
        'ms expired',
        () => validateClaims('microsoft', microsoftClaims({ exp: expiredAt }), validationContext),
      ],
      [
        'ms no exp',
        () => validateClaims('microsoft', microsoftClaims({ exp: undefined }), validationContext),
      ],
      [
        'ms nonce',
        () => validateClaims('microsoft', microsoftClaims({ nonce: 'n2' }), validationContext),
      ],
      [
        'ms no tid',
        () => validateClaims('microsoft', microsoftClaims({ tid: undefined }), validationContext),
      ],
      [
        'ms no oid',
        () => validateClaims('microsoft', microsoftClaims({ oid: undefined }), validationContext),
      ],
      [
        'ms consumer',
        () =>
          validateClaims(
            'microsoft',
            microsoftClaims({ tid: MICROSOFT_CONSUMER_TENANT, iss: consumerIss }),
            validationContext,
          ),
      ],
      [
        'g iss',
        () =>
          validateClaims(
            'google',
            googleClaims({ iss: 'https://evil.example' }),
            validationContext,
          ),
      ],
      [
        'g no hd',
        () => validateClaims('google', googleClaims({ hd: undefined }), validationContext),
      ],
      [
        'g no sub',
        () => validateClaims('google', googleClaims({ sub: undefined }), validationContext),
      ],
      [
        'g nonce',
        () => validateClaims('google', googleClaims({ nonce: 'x' }), validationContext),
      ],
    ]

    for (const [name, runCheck] of brokenCases) {
      expect(runCheck, name).toThrow(/campus idp/)
    }
  })

  it('never reads email or preferred_username', () => {
    const wrapForbiddenEmailClaims = (base: Record<string, unknown>) =>
      new Proxy(base, {
        get(target, key) {
          if (key === 'email' || key === 'preferred_username') {
            throw new Error(`read ${String(key)}`)
          }
          return target[key as string]
        },
      })

    expect(() =>
      validateClaims(
        'microsoft',
        wrapForbiddenEmailClaims(
          microsoftClaims({ email: 'a@b', preferred_username: 'a@b' }),
        ),
        validationContext,
      ),
    ).not.toThrow()
    expect(() =>
      validateClaims(
        'google',
        wrapForbiddenEmailClaims(googleClaims({ email: 'a@b' })),
        validationContext,
      ),
    ).not.toThrow()
  })
})

describe('verifyIdToken through the real JWKS path', () => {
  const makeClaims = (overrides: Record<string, unknown> = {}) => ({
    iss: 'https://login.microsoftonline.com/t1/v2.0',
    aud: MICROSOFT_CONFIG.clientId,
    tid: 't1',
    oid: 'o1',
    nonce: 'n1',
    exp: nowSeconds() + 600,
    ...overrides,
  })
  const signToken = (
    payload: Record<string, unknown>,
    key = privateKey,
    header: Record<string, unknown> = { alg: 'RS256', kid: TEST_KEY_ID },
  ) => new SignJWT(payload).setProtectedHeader(header as never).sign(key)
  const verifyToken = (
    campusIdp: ReturnType<typeof createCampusIdp>,
    idToken: string,
    provider: 'microsoft' | 'google' = 'microsoft',
  ) => campusIdp.verifyIdToken({ provider, idToken, nonce: 'n1' })
  const createFreshIdp = (cooldown = 0) =>
    createCampusIdp({
      microsoft: MICROSOFT_CONFIG,
      google: GOOGLE_CONFIG,
      jwksUrls: { microsoft: jwksUrl, google: jwksUrl },
      jwksCooldownMs: cooldown,
    })

  it('accepts a valid token and fetches the JWKS over HTTP', async () => {
    const before = jwksHits

    const verified = await verifyToken(createFreshIdp(), await signToken(makeClaims()))

    expect(verified).toEqual({
      provider: 'microsoft',
      tid: 't1',
      oid: 'o1',
      iss: 'https://login.microsoftonline.com/t1/v2.0',
    })
    expect(jwksHits).toBeGreaterThan(before)
  })

  it('refetches on an unknown kid, so a rotated key works without waiting out a cache', async () => {
    const campusIdp = createFreshIdp()
    await verifyToken(campusIdp, await signToken(makeClaims()))
    const next = await generateKeyPair('RS256', { extractable: true })
    jwksKeys = [
      jwk,
      { ...(await exportJWK(next.publicKey)), kid: 'rotated', alg: 'RS256', use: 'sig' },
    ]
    try {
      const token = await signToken(makeClaims(), next.privateKey, {
        alg: 'RS256',
        kid: 'rotated',
      })
      expect((await verifyToken(campusIdp, token)).provider).toBe('microsoft')
    } finally {
      jwksKeys = [jwk]
    }
  })

  it('refuses a kid that is still unknown after the refetch', async () => {
    const token = await signToken(makeClaims(), privateKey, { alg: 'RS256', kid: 'nope' })
    await expect(verifyToken(createFreshIdp(), token)).rejects.toThrow(/campus idp/)
  })

  it('refuses alg none and HS256 (including an HMAC keyed with the public key)', async () => {
    const campusIdp = createFreshIdp()
    const encodeBase64Url = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url')
    const headerSegment = encodeBase64Url({ alg: 'none', kid: TEST_KEY_ID })
    const payloadSegment = encodeBase64Url(makeClaims())
    const unsignedToken = `${headerSegment}.${payloadSegment}.`

    await expect(verifyToken(campusIdp, unsignedToken)).rejects.toThrow(/campus idp/)

    const hmacToken = await new SignJWT(makeClaims())
      .setProtectedHeader({ alg: 'HS256', kid: TEST_KEY_ID })
      .sign(new TextEncoder().encode(JSON.stringify(jwk)))
    await expect(verifyToken(campusIdp, hmacToken)).rejects.toThrow(/campus idp/)
  })

  it('refuses expired, wrong audience, wrong issuer, tid mismatch and wrong google issuer', async () => {
    const campusIdp = createFreshIdp()

    await expect(
      verifyToken(campusIdp, await signToken(makeClaims({ exp: nowSeconds() - 10 }))),
    ).rejects.toThrow(/campus idp/)
    await expect(
      verifyToken(campusIdp, await signToken(makeClaims({ aud: 'other' }))),
    ).rejects.toThrow(/campus idp/)
    await expect(
      verifyToken(
        campusIdp,
        await signToken(makeClaims({ iss: 'https://evil.example/t1/v2.0' })),
      ),
    ).rejects.toThrow(/campus idp: iss/)
    await expect(
      verifyToken(campusIdp, await signToken(makeClaims({ tid: 't2' }))),
    ).rejects.toThrow(/campus idp: iss/)

    const googlePayload = {
      iss: 'https://evil.example',
      aud: GOOGLE_CONFIG.clientId,
      sub: 's',
      hd: 'binus.ac.id',
      nonce: 'n1',
      exp: nowSeconds() + 600,
    }
    await expect(
      verifyToken(campusIdp, await signToken(googlePayload), 'google'),
    ).rejects.toThrow(/campus idp/)
    const validGoogleToken = await signToken({ ...googlePayload, iss: 'accounts.google.com' })
    expect((await verifyToken(campusIdp, validGoogleToken, 'google')).provider).toBe('google')
  })

  it('refuses malformed tokens', async () => {
    const campusIdp = createFreshIdp()

    for (const malformedToken of ['', 'abc', 'a.b', 'a.b.c', 'a.b.c.d']) {
      await expect(verifyToken(campusIdp, malformedToken), malformedToken).rejects.toThrow(
        /campus idp/,
      )
    }
  })

  it('maps an unreachable JWKS to a CampusIdpError', async () => {
    const unreachableIdp = createCampusIdp({
      microsoft: MICROSOFT_CONFIG,
      jwksUrls: { microsoft: 'http://127.0.0.1:1/keys' },
    })
    await expect(
      verifyToken(unreachableIdp, await signToken(makeClaims())),
    ).rejects.toThrow(/campus idp/)
  })
})

describe('authorizationUrl', () => {
  it('builds a PKCE + state + nonce code flow with minimal scopes', async () => {
    const flowState = await startFlow(await registerAndSignIn('sari@example.com'), 'microsoft')
    const queryParams = flowState.location.searchParams
    const setCookie = flowState.startResponse.headers.getSetCookie().join('\n')

    expect(flowState.location.origin + flowState.location.pathname).toBe(
      'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize',
    )
    expect([
      queryParams.get('client_id'),
      queryParams.get('response_type'),
      queryParams.get('scope'),
      queryParams.get('code_challenge_method'),
    ]).toEqual([MICROSOFT_CONFIG.clientId, 'code', 'openid', 'S256'])
    expect(queryParams.get('redirect_uri')).toBe(`${baseURL}/api/auth/campus-idp/callback`)
    expect(setCookie).toMatch(/kobo_campus_idp=/)
    expect(setCookie).toMatch(/HttpOnly/i)
    expect(setCookie).toMatch(/SameSite=Lax/i)
    expect(setCookie).toMatch(/Path=\/api\/auth\/campus-idp/)

    const googleFlow = await startFlow(await registerAndSignIn('budi@example.com'), 'google')
    expect(googleFlow.location.origin + googleFlow.location.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    )
  })
})

describe('campus account callback', () => {
  it('Microsoft success: tid+oid recorded, 365 days, campus mapped by tenant, no Account row', async () => {
    const itbCampus = await findCampusWithTenant('ITB')
    const cookie = await registerAndSignIn('sari@example.com')

    const { redirectLocation, response, flowState, code } = await runFlow(cookie, 'microsoft', {
      tid: itbCampus.entraTenantIds[0],
      oid: 'oid-sari',
    })
    const verifier = requireValue(verifiers.get(code), 'pkce verifier')

    expect(redirectLocation).toContain('campus=verified')
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      flowState.location.searchParams.get('code_challenge'),
    )
    expect(response.headers.getSetCookie().join('\n')).toMatch(/kobo_campus_idp=;[^]*Max-Age=0/i)

    const user = await findUserByEmail('sari@example.com')
    const verifiedUntil = requireValue(user.campusVerifiedUntil, 'campusVerifiedUntil')
    const days = (verifiedUntil.getTime() - Date.now()) / 86_400_000

    expect([
      user.campusIdpTenant,
      user.campusIdpSubject,
      user.campusVerifiedVia,
      user.campus,
    ]).toEqual([itbCampus.entraTenantIds[0], 'oid-sari', 'MICROSOFT', itbCampus.shortName])
    expect(user.campusEmailVerifiedAt).not.toBeNull()
    expect(days).toBeGreaterThan(364)
    expect(
      await prisma.account.count({
        where: { userId: user.id, providerId: { not: 'credential' } },
      }),
    ).toBe(0)
  })

  it('Google success: hd mapped through studentEmailDomains, tenant stored as google:<hd>', async () => {
    const cookie = await registerAndSignIn('sari@example.com')

    const { redirectLocation } = await runFlow(cookie, 'google', {
      hd: 'binus.ac.id',
      sub: 'sub-sari',
    })
    const user = await findUserByEmail('sari@example.com')

    expect(redirectLocation).toContain('campus=verified')
    expect([user.campusIdpTenant, user.campusIdpSubject, user.campusVerifiedVia]).toEqual([
      'google:binus.ac.id',
      'sub-sari',
      'GOOGLE',
    ])
    expect(user.campus).toBe('BINUS University')
    expect(user.verifiedCampusId).toBe('binus')
    expect(
      await prisma.account.count({
        where: { userId: user.id, providerId: { not: 'credential' } },
      }),
    ).toBe(0)
  })

  it('unknown tid and unknown hd are refused and logged with only the tenant', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cookie = await registerAndSignIn('sari@example.com')

    const microsoftResult = await runFlow(cookie, 'microsoft', {
      tid: 'aaaaaaaa-0000-0000-0000-000000000000',
      oid: 'o9',
    })
    const googleResult = await runFlow(cookie, 'google', { hd: 'unknown.ac.id' })
    const user = await findUserByEmail('sari@example.com')

    expect(microsoftResult.redirectLocation).toContain('campus=idp-unknown')
    expect(warn).toHaveBeenCalledWith('[campus-idp] unknown', {
      provider: 'microsoft',
      tid: 'aaaaaaaa-0000-0000-0000-000000000000',
    })
    expect(googleResult.redirectLocation).toContain('campus=idp-unknown')
    expect(warn).toHaveBeenCalledWith('[campus-idp] unknown', {
      provider: 'google',
      hd: 'unknown.ac.id',
    })
    expect(JSON.stringify(warn.mock.calls)).not.toContain('someone@elsewhere')
    expect([user.campusVerifiedVia, user.campusIdpTenant, user.campusEmailVerifiedAt]).toEqual([
      null,
      null,
      null,
    ])
  })

  it('refuses the consumer tenant, wrong iss, wrong aud, expired, bad nonce, bad signature and unknown kid', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const itbCampus = await findCampusWithTenant('ITB')
    const tenantId = itbCampus.entraTenantIds[0]
    const cookie = await registerAndSignIn('sari@example.com')
    const consumerIss = `https://login.microsoftonline.com/${MICROSOFT_CONSUMER_TENANT}/v2.0`
    const invalidCases: [string, Record<string, unknown>, ((nonce: string) => string)?][] = [
      ['consumer', { tid: MICROSOFT_CONSUMER_TENANT, iss: consumerIss }],
      ['iss', { tid: tenantId, iss: 'https://login.microsoftonline.com/other/v2.0' }],
      ['aud', { tid: tenantId, aud: 'another-app' }],
      ['expired', { tid: tenantId, exp: nowSeconds() - 10 }],
      ['nonce', { tid: tenantId }, () => 'not-the-nonce'],
    ]

    for (const [name, overrides, nonce] of invalidCases) {
      const result = await runFlow(cookie, 'microsoft', overrides, nonce)
      expect(result.redirectLocation, name).toContain('campus=idp-invalid')
    }

    const firstFlow = await startFlow(cookie, 'microsoft')
    const goodToken = await mintIdToken('microsoft', firstFlow.nonce, { tid: tenantId })
    const [headerPart, payloadPart, signaturePart] = goodToken.split('.')
    const flippedChar = signaturePart[5] === 'A' ? 'B' : 'A'
    const tamperedSignature = `${signaturePart.slice(0, 5)}${flippedChar}${signaturePart.slice(6)}`
    issued.set('c-sig', `${headerPart}.${payloadPart}.${tamperedSignature}`)
    const firstState = encodeURIComponent(firstFlow.state)
    const signatureCallback = `/api/auth/campus-idp/callback?code=c-sig&state=${firstState}`
    const signatureResponse = await sendRequest(app, signatureCallback, {
      cookie: firstFlow.cookie,
    })
    expect(signatureResponse.headers.get('location')).toContain('idp-invalid')

    const secondFlow = await startFlow(cookie, 'microsoft')
    const otherKeyToken = await mintIdToken(
      'microsoft',
      secondFlow.nonce,
      { tid: tenantId },
      { kid: 'other-key' },
    )
    issued.set('c-kid', otherKeyToken)
    const secondState = encodeURIComponent(secondFlow.state)
    const unknownKeyCallback = `/api/auth/campus-idp/callback?code=c-kid&state=${secondState}`
    const unknownKeyResponse = await sendRequest(app, unknownKeyCallback, {
      cookie: secondFlow.cookie,
    })
    expect(unknownKeyResponse.headers.get('location')).toContain('idp-invalid')
    expect((await findUserByEmail('sari@example.com')).campusVerifiedVia).toBeNull()
  })

  it('Google without hd (a personal account) and with a foreign hd are refused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cookie = await registerAndSignIn('sari@example.com')

    expect((await runFlow(cookie, 'google', { hd: undefined })).redirectLocation).toContain(
      'campus=idp-invalid',
    )
    expect((await runFlow(cookie, 'google', { hd: 'gmail.com' })).redirectLocation).toContain(
      'campus=idp-unknown',
    )
    expect((await findUserByEmail('sari@example.com')).campusVerifiedVia).toBeNull()
  })

  it('ignores the email claim: a token claiming another campus by email still maps by tid', async () => {
    const itbCampus = await findCampusWithTenant('ITB')
    const cookie = await registerAndSignIn('sari@example.com')

    const { redirectLocation } = await runFlow(cookie, 'microsoft', {
      tid: itbCampus.entraTenantIds[0],
      oid: 'o-e',
      email: 'mhs@binus.ac.id',
      preferred_username: 'mhs@binus.ac.id',
    })

    expect(redirectLocation).toContain('campus=verified')
    expect((await findUserByEmail('sari@example.com')).campus).toBe(itbCampus.shortName)
  })

  it('a replayed callback is refused (state is single use, even with the captured cookie)', async () => {
    const itbCampus = await findCampusWithTenant('ITB')
    const cookie = await registerAndSignIn('sari@example.com')
    const first = await runFlow(cookie, 'microsoft', {
      tid: itbCampus.entraTenantIds[0],
      oid: 'o-r',
    })
    expect(first.redirectLocation).toContain('campus=verified')

    await prisma.user.update({
      where: { email: 'sari@example.com' },
      data: {
        campusVerifiedVia: null,
        campusEmailVerifiedAt: null,
        campusVerifiedUntil: null,
        campusIdpTenant: null,
        campusIdpSubject: null,
      },
    })
    const replayState = encodeURIComponent(first.flowState.state)
    const replayPath = `/api/auth/campus-idp/callback?code=${first.code}&state=${replayState}`
    const again = await sendRequest(app, replayPath, { cookie: first.flowState.cookie })
    const cleared = await sendRequest(app, replayPath, { cookie })

    expect(again.headers.get('location')).toContain('campus=idp-invalid')
    expect(cleared.headers.get('location')).toContain('campus=idp-invalid')
    expect((await findUserByEmail('sari@example.com')).campusVerifiedVia).toBeNull()
  })

  it('refuses a wrong state, a missing flow cookie, a cancelled login and a signed-out caller', async () => {
    const cookie = await registerAndSignIn('sari@example.com')
    const firstFlow = await startFlow(cookie, 'google')
    issued.set('c1', await mintIdToken('google', firstFlow.nonce))

    const wrongStateResponse = await sendRequest(
      app,
      '/api/auth/campus-idp/callback?code=c1&state=wrong',
      { cookie: firstFlow.cookie },
    )
    expect(wrongStateResponse.headers.get('location')).toContain('idp-invalid')

    const secondFlow = await startFlow(cookie, 'google')
    const missingCookieResponse = await sendRequest(
      app,
      `/api/auth/campus-idp/callback?code=c1&state=${secondFlow.state}`,
      { cookie },
    )
    expect(missingCookieResponse.headers.get('location')).toContain('idp-invalid')

    const thirdFlow = await startFlow(cookie, 'google')
    const cancelledResponse = await sendRequest(
      app,
      `/api/auth/campus-idp/callback?error=access_denied&state=${thirdFlow.state}`,
      { cookie: thirdFlow.cookie },
    )
    expect(cancelledResponse.headers.get('location')).toContain('idp-cancelled')

    const fourthFlow = await startFlow(cookie, 'google')
    const flowOnly = cookieFrom(fourthFlow.startResponse)
    const signedOutResponse = await sendRequest(
      app,
      `/api/auth/campus-idp/callback?code=c1&state=${fourthFlow.state}`,
      { cookie: flowOnly },
    )
    expect(signedOutResponse.headers.get('location')).toContain('idp-invalid')
    expect((await findUserByEmail('sari@example.com')).campusVerifiedVia).toBeNull()
  })

  it('refuses a callback from a different signed-in user than the one who started', async () => {
    const itbCampus = await findCampusWithTenant('ITB')
    const firstCookie = await registerAndSignIn('a@example.com')
    const secondCookie = await registerAndSignIn('b@example.com')
    const flowState = await startFlow(firstCookie, 'microsoft')
    issued.set(
      'cx',
      await mintIdToken('microsoft', flowState.nonce, {
        tid: itbCampus.entraTenantIds[0],
        oid: 'o-a',
      }),
    )
    const flowCookie = cookieFrom(flowState.startResponse)

    const response = await sendRequest(
      app,
      `/api/auth/campus-idp/callback?code=cx&state=${encodeURIComponent(flowState.state)}`,
      { cookie: `${secondCookie}; ${flowCookie}` },
    )

    expect(response.headers.get('location')).toContain('campus=idp-invalid')
    expect((await findUserByEmail('a@example.com')).campusVerifiedVia).toBeNull()
    expect((await findUserByEmail('b@example.com')).campusVerifiedVia).toBeNull()
  })

  it('a (tenant, subject) already used by another account is refused', async () => {
    const itbCampus = await findCampusWithTenant('ITB')
    const firstCookie = await registerAndSignIn('a@example.com')
    const secondCookie = await registerAndSignIn('b@example.com')
    const identity = { tid: itbCampus.entraTenantIds[0], oid: 'same-oid' }

    const firstResult = await runFlow(firstCookie, 'microsoft', identity)
    const secondResult = await runFlow(secondCookie, 'microsoft', identity)
    const repeatResult = await runFlow(firstCookie, 'microsoft', identity)

    expect(firstResult.redirectLocation).toContain('campus=verified')
    expect(secondResult.redirectLocation).toContain('campus=idp-taken')
    expect((await findUserByEmail('b@example.com')).campusVerifiedVia).toBeNull()
    expect(repeatResult.redirectLocation).toContain('campus=verified')
  })
})

describe('campus-idp start', () => {
  it('requires a session and is blocked for demo accounts', async () => {
    const unauthenticatedResponse = await sendRequest(
      app,
      '/api/auth/campus-idp/start?provider=google',
    )
    const demoResponse = await sendRequest(app, '/api/auth/campus-idp/start?provider=google', {
      cookie: await demoCookie('student'),
    })

    expect(unauthenticatedResponse.status).toBe(401)
    expect(demoResponse.status).toBe(403)
  })

  it('refuses a provider that is not configured and sets no flow cookie', async () => {
    const onlyGoogle = createApp({
      prisma,
      auth: createAuth({
        prisma,
        baseURL,
        secret,
        campusIdp: idp,
        campusIdpProviders: { microsoft: false, google: true },
      }),
      storage,
      paymentService,
    })
    const cookie = await registerAndSignIn('sari@example.com')

    const microsoftResponse = await sendRequest(
      onlyGoogle,
      '/api/auth/campus-idp/start?provider=microsoft',
      { cookie },
    )
    expect(microsoftResponse.status).toBe(302)
    expect(microsoftResponse.headers.get('location')).toContain('campus=idp-unavailable')
    expect(microsoftResponse.headers.getSetCookie().join('')).not.toContain('kobo_campus_idp')

    const googleResponse = await sendRequest(
      onlyGoogle,
      '/api/auth/campus-idp/start?provider=google',
      { cookie },
    )
    expect(googleResponse.headers.get('location')).toContain('accounts.google.com')

    const googleOnlyIdp = createCampusIdp({ google: GOOGLE_CONFIG })
    await expect(
      googleOnlyIdp.authorizationUrl({
        provider: 'microsoft',
        state: 's',
        nonce: 'n',
        codeVerifier: 'v',
        redirectUri: 'r',
      }),
    ).rejects.toThrow(/not configured/)
  })

  it('exposes which providers are available on the auth object, without credentials', () => {
    expect(createAuth({ prisma, baseURL, secret }).campusIdpProviders).toEqual({
      microsoft: false,
      google: false,
    })
    const configuredAuth = createAuth({
      prisma,
      baseURL,
      secret,
      google: GOOGLE_CONFIG,
      campusMs: MICROSOFT_CONFIG,
    })
    expect(configuredAuth.campusIdpProviders).toEqual({ microsoft: true, google: true })
  })

  it('is rate-limited: start and callback allow 10 per minute per client', async () => {
    const cookie = await registerAndSignIn('sari@example.com')
    const startIp = nextIp()
    const startStatuses: number[] = []

    for (let i = 0; i < 11; i++) {
      const response = await sendRequest(app, '/api/auth/campus-idp/start?provider=google', {
        cookie,
        ip: startIp,
      })
      startStatuses.push(response.status)
    }

    const allowedStarts = startStatuses.slice(0, 10)
    expect(allowedStarts.every((status) => status === 302)).toBe(true)
    expect(startStatuses[10]).toBe(429)

    const callbackIp = nextIp()
    const callbackStatuses: number[] = []
    for (let i = 0; i < 11; i++) {
      const response = await sendRequest(
        app,
        '/api/auth/campus-idp/callback?code=x&state=y',
        { cookie, ip: callbackIp },
      )
      callbackStatuses.push(response.status)
    }

    const allowedCallbacks = callbackStatuses.slice(0, 10)
    expect(allowedCallbacks.every((status) => status === 302)).toBe(true)
    expect(callbackStatuses[10]).toBe(429)
  })
})
