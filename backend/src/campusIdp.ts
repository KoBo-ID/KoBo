import { createHash } from 'node:crypto'

import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose'

export type CampusIdpProvider = 'microsoft' | 'google'

export type IdClaims =
  | { provider: 'microsoft'; tid: string; oid: string; iss: string }
  | { provider: 'google'; sub: string; hd: string }

export interface CampusIdp {
  authorizationUrl(input: {
    provider: CampusIdpProvider
    state: string
    nonce: string
    codeVerifier: string
    redirectUri: string
  }): Promise<string>
  exchange(input: {
    provider: CampusIdpProvider
    code: string
    codeVerifier: string
    redirectUri: string
  }): Promise<{ idToken: string }>
  verifyIdToken(input: {
    provider: CampusIdpProvider
    idToken: string
    nonce: string
  }): Promise<IdClaims>
}

export const MICROSOFT_CONSUMER_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad'

const MS_AUTHORITY = 'https://login.microsoftonline.com/organizations'
const ENDPOINTS = {
  microsoft: {
    authorize: `${MS_AUTHORITY}/oauth2/v2.0/authorize`,
    token: `${MS_AUTHORITY}/oauth2/v2.0/token`,
    jwks: `${MS_AUTHORITY}/discovery/v2.0/keys`,
    scope: 'openid',
  },
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    jwks: 'https://www.googleapis.com/oauth2/v3/certs',
    scope: 'openid email',
  },
} as const

const GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com'])
const MS_PER_SECOND = 1000
const JWKS_TIMEOUT_MS = 5000
const DEFAULT_JWKS_COOLDOWN_MS = 30_000
const TOKEN_EXCHANGE_TIMEOUT_MS = 8000

export class CampusIdpError extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(`campus idp: ${reason}`)
    this.reason = reason
  }
}

export interface ClaimContext {
  clientId: string
  nonce: string
  now: Date
}

const nonEmptyString = (value: unknown) =>
  typeof value === 'string' && value.length > 0 ? value : null

export function validateClaims(
  provider: CampusIdpProvider,
  payload: Record<string, unknown>,
  ctx: ClaimContext,
): IdClaims {
  const audience = payload.aud
  const isAudienceMatching =
    audience === ctx.clientId || (Array.isArray(audience) && audience.includes(ctx.clientId))
  if (!isAudienceMatching) {
    throw new CampusIdpError('aud')
  }

  const expiresAt = payload.exp
  if (typeof expiresAt !== 'number' || expiresAt <= Math.floor(ctx.now.getTime() / MS_PER_SECOND)) {
    throw new CampusIdpError('expired')
  }
  if (nonEmptyString(payload.nonce) !== ctx.nonce) {
    throw new CampusIdpError('nonce')
  }

  const issuer = nonEmptyString(payload.iss)
  if (provider === 'microsoft') {
    return validateMicrosoftClaims(payload, issuer)
  }

  if (!issuer || !GOOGLE_ISSUERS.has(issuer)) {
    throw new CampusIdpError('iss')
  }

  const subject = nonEmptyString(payload.sub)
  const hostedDomain = nonEmptyString(payload.hd)
  if (!subject) {
    throw new CampusIdpError('missing sub')
  }
  if (!hostedDomain) {
    throw new CampusIdpError('missing hd')
  }
  return { provider: 'google', sub: subject, hd: hostedDomain.toLowerCase() }
}

function validateMicrosoftClaims(
  payload: Record<string, unknown>,
  issuer: string | null,
): IdClaims {
  const tenantId = nonEmptyString(payload.tid)
  const objectId = nonEmptyString(payload.oid)
  if (!tenantId || !objectId) {
    throw new CampusIdpError('missing tid/oid')
  }
  if (issuer !== `https://login.microsoftonline.com/${tenantId}/v2.0`) {
    throw new CampusIdpError('iss')
  }
  if (tenantId.toLowerCase() === MICROSOFT_CONSUMER_TENANT) {
    throw new CampusIdpError('consumer tenant')
  }
  return { provider: 'microsoft', tid: tenantId.toLowerCase(), oid: objectId, iss: issuer }
}

export interface CampusIdpConfig {
  microsoft?: { clientId: string; clientSecret: string } | null
  google?: { clientId: string; clientSecret: string } | null
  jwksUrls?: Partial<Record<CampusIdpProvider, string>>
  jwksCooldownMs?: number
  fetch?: typeof fetch
  now?: () => Date
}

export function createCampusIdp(config: CampusIdpConfig): CampusIdp {
  const doFetch = config.fetch ?? fetch
  const now = config.now ?? (() => new Date())
  const credentialsFor = (provider: CampusIdpProvider) => {
    const credentials = config[provider]
    if (!credentials) {
      throw new CampusIdpError('provider not configured')
    }
    return credentials
  }

  const keySets = new Map<CampusIdpProvider, ReturnType<typeof createRemoteJWKSet>>()
  const keySetFor = (provider: CampusIdpProvider) => {
    let keySet = keySets.get(provider)
    if (!keySet) {
      keySet = createRemoteJWKSet(
        new URL(config.jwksUrls?.[provider] ?? ENDPOINTS[provider].jwks),
        {
          timeoutDuration: JWKS_TIMEOUT_MS,
          cooldownDuration: config.jwksCooldownMs ?? DEFAULT_JWKS_COOLDOWN_MS,
        },
      )
      keySets.set(provider, keySet)
    }
    return keySet
  }

  return {
    async authorizationUrl({ provider, state, nonce, codeVerifier, redirectUri }) {
      const endpoints = ENDPOINTS[provider]
      const url = new URL(endpoints.authorize)
      const params = url.searchParams
      params.set('client_id', credentialsFor(provider).clientId)
      params.set('response_type', 'code')
      params.set('redirect_uri', redirectUri)
      params.set('scope', endpoints.scope)
      params.set('state', state)
      params.set('nonce', nonce)
      params.set('code_challenge', createHash('sha256').update(codeVerifier).digest('base64url'))
      params.set('code_challenge_method', 'S256')
      params.set('prompt', 'select_account')
      if (provider === 'microsoft') {
        params.set('response_mode', 'query')
      }
      return url.toString()
    },

    async exchange({ provider, code, codeVerifier, redirectUri }) {
      const credentials = credentialsFor(provider)
      const response = await doFetch(ENDPOINTS[provider].token, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          code_verifier: codeVerifier,
        }),
        signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
      })
      if (!response.ok) {
        throw new CampusIdpError(`token ${response.status}`)
      }

      const idToken = nonEmptyString(((await response.json()) as { id_token?: unknown }).id_token)
      if (!idToken) {
        throw new CampusIdpError('no id_token')
      }
      return { idToken }
    },

    async verifyIdToken({ provider, idToken, nonce }) {
      const credentials = credentialsFor(provider)
      let payload: JWTPayload
      try {
        ;({ payload } = await jwtVerify(idToken, keySetFor(provider), {
          algorithms: ['RS256'],
          audience: credentials.clientId,
          currentDate: now(),
          ...(provider === 'google' ? { issuer: [...GOOGLE_ISSUERS] } : {}),
        }))
      } catch (error) {
        const code = (error as { code?: string }).code ?? ''
        const isMalformed = code === 'ERR_JWT_MALFORMED' || code === 'ERR_JWS_INVALID'
        throw new CampusIdpError(isMalformed ? 'malformed' : `token ${code || 'invalid'}`)
      }
      return validateClaims(provider, payload, {
        clientId: credentials.clientId,
        nonce,
        now: now(),
      })
    },
  }
}
