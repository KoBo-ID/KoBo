import { createHmac, timingSafeEqual } from 'node:crypto'

import { STUDENT_VERIFICATION_MAX_DAYS } from '@kobo/shared/domain'

import type { PrismaClient } from './db/client.ts'
import { applyVerification } from './studentVerification/verifier.ts'

export const SHEERID_CONSENT_VERSION = 'sheerid-dev-2026-11-18'

const API_BASE = 'https://services.sheerid.com/rest/v2'
const AUTH_URL = 'https://auth.sheerid.com/oauth/token'
const FORM_BASE = 'https://services.sheerid.com/verify'
const TIMEOUT_MS = 10_000
const DEFAULT_TOKEN_TTL_SECONDS = 3600
const TOKEN_REFRESH_BUFFER_SECONDS = 300
const MIN_TOKEN_CACHE_SECONDS = 60
const MS_PER_SECOND = 1000
const MS_PER_DAY = 86_400_000
const MAX_LAST_STEP_LENGTH = 40
const MAX_ERROR_IDS = 10
const MAX_ERROR_ID_LENGTH = 60

export interface SheerIdConfig {
  programId: string
  clientId: string
  clientSecret: string
  webhookSecret: string | null
}

export function sheerIdEnv(env: NodeJS.ProcessEnv = process.env): SheerIdConfig | null {
  if (env.SHEERID_ENABLED !== '1') {
    return null
  }

  if (env.NODE_ENV === 'production') {
    throw new Error(
      '[sheerid] SHEERID_ENABLED=1 is refused in production: SheerID is dev/test only until legal compliance is verified (PP 33/2026 Pasal 173; SheerID VSA §3.1(b), §3.2(e)).',
    )
  }

  const programId = env.SHEERID_PROGRAM_ID?.trim() ?? ''
  const clientId = env.SHEERID_CLIENT_ID?.trim() ?? ''
  const clientSecret = env.SHEERID_CLIENT_SECRET?.trim() ?? ''
  const missing = [
    !programId && 'SHEERID_PROGRAM_ID',
    !clientId && 'SHEERID_CLIENT_ID',
    !clientSecret && 'SHEERID_CLIENT_SECRET',
  ].filter(Boolean)
  if (missing.length > 0) {
    throw new Error(`[sheerid] SHEERID_ENABLED=1 needs ${missing.join(', ')}.`)
  }

  return {
    programId,
    clientId,
    clientSecret,
    webhookSecret: env.SHEERID_WEBHOOK_SECRET?.trim() || null,
  }
}

export interface SheerIdVerificationState {
  currentStep: string
  errorIds: string[]
}

export interface SheerIdClient {
  createVerification(): Promise<{ verificationId: string }>
  getVerification(verificationId: string): Promise<SheerIdVerificationState>
  purgePersonData(verificationId: string): Promise<void>
  formUrl(verificationId: string): string
}

export interface SheerIdService {
  client: SheerIdClient
  webhookSecret: string | null
}

export class SheerIdError extends Error {}

type FetchClient = typeof fetch

export class HttpSheerIdClient implements SheerIdClient {
  private token: { value: string; expiresAt: number } | null = null
  private readonly config: SheerIdConfig
  private readonly fetchClient: FetchClient
  private readonly now: () => number

  constructor(
    config: SheerIdConfig,
    fetchClient: FetchClient = fetch,
    now: () => number = Date.now,
  ) {
    this.config = config
    this.fetchClient = fetchClient
    this.now = now
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now()) {
      return this.token.value
    }

    const response = await this.fetchClient(AUTH_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        audience: 'https://services.sheerid.com/rest/',
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) {
      throw new SheerIdError(`token ${response.status}`)
    }

    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown }
    if (typeof body.access_token !== 'string') {
      throw new SheerIdError('token missing')
    }

    const ttlSeconds =
      typeof body.expires_in === 'number' ? body.expires_in : DEFAULT_TOKEN_TTL_SECONDS
    const cacheSeconds = Math.max(
      MIN_TOKEN_CACHE_SECONDS,
      ttlSeconds - TOKEN_REFRESH_BUFFER_SECONDS,
    )
    this.token = {
      value: body.access_token,
      expiresAt: this.now() + cacheSeconds * MS_PER_SECOND,
    }

    return this.token.value
  }

  private async call(
    path: string,
    init: { method: 'GET' | 'POST'; body?: unknown },
  ): Promise<unknown> {
    const response = await this.fetchClient(`${API_BASE}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${await this.accessToken()}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) {
      const redactedPath = path.replace(/[^/]{20,}/g, ':id')
      throw new SheerIdError(`${init.method} ${redactedPath} ${response.status}`)
    }

    const text = await response.text()
    return text ? (JSON.parse(text) as unknown) : null
  }

  async createVerification(): Promise<{ verificationId: string }> {
    const body = (await this.call('/verification', {
      method: 'POST',
      body: { programId: this.config.programId },
    })) as { verificationId?: unknown } | null
    if (!body || typeof body.verificationId !== 'string') {
      throw new SheerIdError('verificationId missing')
    }

    return { verificationId: body.verificationId }
  }

  async getVerification(verificationId: string): Promise<SheerIdVerificationState> {
    const encodedId = encodeURIComponent(verificationId)
    const body = (await this.call(`/verification/${encodedId}`, {
      method: 'GET',
    })) as { currentStep?: unknown; errorIds?: unknown } | null
    const errorIds = Array.isArray(body?.errorIds)
      ? body.errorIds.filter((item): item is string => typeof item === 'string')
      : []

    return {
      currentStep: typeof body?.currentStep === 'string' ? body.currentStep : 'unknown',
      errorIds,
    }
  }

  async purgePersonData(verificationId: string): Promise<void> {
    const encodedId = encodeURIComponent(verificationId)
    await this.call(`/verification/${encodedId}/purgePersonData`, { method: 'POST' })
  }

  formUrl(verificationId: string): string {
    const encodedProgramId = encodeURIComponent(this.config.programId)
    const encodedVerificationId = encodeURIComponent(verificationId)
    return `${FORM_BASE}/${encodedProgramId}/?verificationId=${encodedVerificationId}`
  }
}

export function sheerIdServiceFromEnv(env: NodeJS.ProcessEnv = process.env): SheerIdService | null {
  const config = sheerIdEnv(env)
  return config
    ? { client: new HttpSheerIdClient(config), webhookSecret: config.webhookSecret }
    : null
}

export function verifySheerIdSignature(
  rawBody: string,
  header: string | undefined,
  secret: string,
): boolean {
  if (!header) {
    return false
  }

  const expectedHex = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')
  const expected = Buffer.from(expectedHex, 'utf8')
  const given = Buffer.from(header.trim().toLowerCase(), 'utf8')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export type SheerIdOutcome = 'SUCCESS' | 'FAILED' | 'PENDING' | 'UNKNOWN'

export function outcomeOf(step: string): Exclude<SheerIdOutcome, 'UNKNOWN'> {
  if (step === 'success') {
    return 'SUCCESS'
  }

  if (step === 'error' || step === 'consolation') {
    return 'FAILED'
  }

  return 'PENDING'
}

export async function settleSheerId(
  prisma: PrismaClient,
  client: SheerIdClient,
  verificationId: string,
  now: Date = new Date(),
): Promise<SheerIdOutcome> {
  const verification = await prisma.sheerIdVerification.findUnique({
    where: { verificationId },
    select: { id: true, userId: true, campusId: true, status: true, purgedAt: true },
  })
  if (!verification) {
    return 'UNKNOWN'
  }

  if (verification.status !== 'PENDING') {
    if (verification.purgedAt === null) {
      await purgeVerificationData(prisma, client, {
        id: verification.id,
        verificationId,
        now,
      })
    }

    return verification.status
  }

  const state = await client.getVerification(verificationId)
  const outcome = outcomeOf(state.currentStep)
  if (outcome === 'PENDING') {
    await prisma.sheerIdVerification.update({
      where: { id: verification.id },
      data: { lastStep: state.currentStep.slice(0, MAX_LAST_STEP_LENGTH) },
    })
    return 'PENDING'
  }

  const limitedErrorIds = state.errorIds.slice(0, MAX_ERROR_IDS)
  const truncatedErrorIds = limitedErrorIds.map((errorId) =>
    errorId.slice(0, MAX_ERROR_ID_LENGTH),
  )
  const wasUpdated = await prisma.$transaction(async (tx) => {
    const updated = await tx.sheerIdVerification.updateMany({
      where: { id: verification.id, status: 'PENDING' },
      data: {
        status: outcome,
        lastStep: state.currentStep.slice(0, MAX_LAST_STEP_LENGTH),
        errorIds: truncatedErrorIds,
        decidedAt: now,
      },
    })
    if (updated.count !== 1) {
      return false
    }

    if (outcome === 'SUCCESS') {
      const campus = verification.campusId
        ? await tx.campus.findUnique({
            where: { id: verification.campusId },
            select: { id: true, shortName: true },
          })
        : null
      const until = new Date(now.getTime() + STUDENT_VERIFICATION_MAX_DAYS * MS_PER_DAY)
      await applyVerification(
        tx,
        verification.userId,
        { via: 'SHEERID', until, campusShortName: campus?.shortName, campusId: campus?.id },
        now,
      )
    }

    return true
  })

  if (wasUpdated) {
    await purgeVerificationData(prisma, client, {
      id: verification.id,
      verificationId,
      now,
    })
  }

  return outcome
}

async function purgeVerificationData(
  prisma: PrismaClient,
  client: SheerIdClient,
  options: { id: string; verificationId: string; now: Date },
): Promise<void> {
  try {
    await client.purgePersonData(options.verificationId)
    await prisma.sheerIdVerification.update({
      where: { id: options.id },
      data: { purgedAt: options.now },
    })
  } catch (error) {
    console.warn('[sheerid] purge failed; retried on the next settle', {
      reason: error instanceof SheerIdError ? error.message : 'error',
    })
  }
}
