import { existsSync } from 'node:fs'

for (const envPath of ['.env']) {
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath)
    break
  }
}

export function requireEnv(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = env[name]
  if (!value) {
    throw new Error(`Missing required env var ${name}`)
  }
  return value
}

export const parseList = (value: string | undefined): string[] => {
  const trimmed = (value ?? '').split(',').map((item) => item.trim())
  return trimmed.filter(Boolean)
}

const MIN_AUTH_SECRET_LENGTH = 32
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0'])
const DEV_FRONTEND_ORIGIN = 'http://localhost:5173'
const DEFAULT_XENDIT_API_BASE_URL = 'https://api.xendit.co'

export function authEnv(env: NodeJS.ProcessEnv = process.env) {
  const baseURL = requireEnv('BETTER_AUTH_URL', env).trim().replace(/\/+$/, '')
  const isProduction = env.NODE_ENV === 'production'

  if (isProduction && env.ALLOW_INSECURE_AUTH_URL !== '1') {
    let url: URL | null = null
    try {
      url = new URL(baseURL)
    } catch {}
    const isPublicHttpsOrigin =
      url && url.protocol === 'https:' && !LOCAL_HOSTS.has(url.hostname) && url.pathname === '/'
    if (!isPublicHttpsOrigin) {
      throw new Error(
        `[auth] BETTER_AUTH_URL="${baseURL}" is not a public https origin. In production it must be the public site origin ` +
          'the browser uses (the frontend, e.g. https://<project>.vercel.app or your custom domain), with no trailing slash and no /api path.',
      )
    }
  }

  const secret = requireEnv('BETTER_AUTH_SECRET', env)
  if (isProduction && secret.length < MIN_AUTH_SECRET_LENGTH) {
    throw new Error(
      `[auth] BETTER_AUTH_SECRET must be at least ${MIN_AUTH_SECRET_LENGTH} characters in production (generate one with: openssl rand -base64 32).`,
    )
  }

  const ipHeaders = parseList(env.AUTH_IP_HEADERS).map((header) => header.toLowerCase())
  const google = googleEnv(env)
  const campusMs = campusMsEnv(env)
  const extraOrigins = parseList(env.TRUSTED_ORIGINS).map((origin) => origin.replace(/\/+$/, ''))
  const devOrigins = isProduction ? [] : [DEV_FRONTEND_ORIGIN]

  return {
    baseURL,
    secret,
    trustedOrigins: [...new Set([...devOrigins, ...extraOrigins])],
    ipAddressHeaders: ipHeaders.length > 0 ? ipHeaders : undefined,
    google: google ?? undefined,
    campusMs: campusMs ?? undefined,
    campusIdpProviders: { microsoft: campusMs !== null, google: google !== null },
  }
}

export function googleEnv(
  env: NodeJS.ProcessEnv = process.env,
): { clientId: string; clientSecret: string } | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim() ?? ''
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim() ?? ''
  if (!clientId && !clientSecret) {
    return null
  }
  if (!clientId || !clientSecret) {
    const setName = clientId ? 'GOOGLE_CLIENT_ID' : 'GOOGLE_CLIENT_SECRET'
    throw new Error(
      `[auth] Google sign-in needs both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET; only ${setName} is set.`,
    )
  }
  return { clientId, clientSecret }
}

export function campusMsEnv(
  env: NodeJS.ProcessEnv = process.env,
): { clientId: string; clientSecret: string } | null {
  const clientId = env.CAMPUS_MS_CLIENT_ID?.trim() ?? ''
  const clientSecret = env.CAMPUS_MS_CLIENT_SECRET?.trim() ?? ''
  if (!clientId && !clientSecret) {
    return null
  }
  if (!clientId || !clientSecret) {
    const setName = clientId ? 'CAMPUS_MS_CLIENT_ID' : 'CAMPUS_MS_CLIENT_SECRET'
    throw new Error(
      `[auth] Microsoft campus verification needs both CAMPUS_MS_CLIENT_ID and CAMPUS_MS_CLIENT_SECRET; only ${setName} is set.`,
    )
  }
  return { clientId, clientSecret }
}

type XenditBaseConfig = {
  mode: 'test' | 'live'
  apiBaseUrl: string
}

export type PaymentConfig =
  | {
      provider: 'mock'
      xendit: XenditBaseConfig
    }
  | {
      provider: 'xendit'
      xendit: XenditBaseConfig & {
        secretApiKey: string
        callbackToken: string
        businessId: string
      }
    }

const requireTrimmedEnv = (name: string, env: NodeJS.ProcessEnv): string => {
  const value = env[name]?.trim()
  if (!value) {
    throw new Error(`Missing required env var ${name}`)
  }
  return value
}

const oneOf = <T extends string>(
  name: string,
  value: string | undefined,
  allowed: readonly T[],
  fallback: T,
): T => {
  const resolved = value === undefined ? fallback : value.trim().toLowerCase()
  if (!allowed.includes(resolved as T)) {
    throw new Error(`${name} must be one of: ${allowed.join(', ')}`)
  }
  return resolved as T
}

function assertXenditReturnOrigin(env: NodeJS.ProcessEnv): void {
  const returnOrigin = env.PAYMENT_RETURN_ORIGIN?.trim()
  const fallbackOrigin = env.BETTER_AUTH_URL?.trim()
  const originValue = returnOrigin || fallbackOrigin
  if (!originValue) {
    return
  }

  let origin: URL | null = null
  try {
    origin = new URL(originValue)
  } catch {}
  if (!origin || origin.protocol !== 'https:') {
    throw new Error(
      returnOrigin
        ? 'PAYMENT_RETURN_ORIGIN must be an https origin (Xendit rejects other return URLs)'
        : 'PAYMENT_RETURN_ORIGIN must be set to an https origin when BETTER_AUTH_URL is not https (Xendit rejects other return URLs)',
    )
  }
}

export function paymentEnv(env: NodeJS.ProcessEnv = process.env): PaymentConfig {
  const provider = oneOf(
    'PAYMENT_PROVIDER',
    env.PAYMENT_PROVIDER,
    ['mock', 'xendit'] as const,
    'mock',
  )
  const mode = oneOf('XENDIT_MODE', env.XENDIT_MODE, ['test', 'live'] as const, 'test')
  const customApiBaseUrl = env.XENDIT_API_BASE_URL?.trim()
  if (customApiBaseUrl && env.NODE_ENV !== 'test') {
    throw new Error('XENDIT_API_BASE_URL may only be overridden when NODE_ENV=test')
  }

  if (provider === 'xendit') {
    assertXenditReturnOrigin(env)
  }

  const apiBaseUrl = (customApiBaseUrl || DEFAULT_XENDIT_API_BASE_URL).replace(/\/+$/, '')
  let parsedApiBaseUrl: URL
  try {
    parsedApiBaseUrl = new URL(apiBaseUrl)
  } catch {
    throw new Error('XENDIT_API_BASE_URL must be an absolute http(s) URL')
  }
  if (!['http:', 'https:'].includes(parsedApiBaseUrl.protocol)) {
    throw new Error('XENDIT_API_BASE_URL must be an absolute http(s) URL')
  }
  if (customApiBaseUrl && !LOCAL_HOSTS.has(parsedApiBaseUrl.hostname)) {
    throw new Error('XENDIT_API_BASE_URL override must use a loopback host')
  }
  if (mode === 'live' && env.ENABLE_XENDIT_LIVE !== '1') {
    throw new Error('XENDIT_MODE=live requires ENABLE_XENDIT_LIVE=1')
  }
  if (provider === 'mock' && env.NODE_ENV === 'production' && env.ALLOW_MOCK_PAYMENTS !== '1') {
    throw new Error('PAYMENT_PROVIDER=mock in production requires ALLOW_MOCK_PAYMENTS=1 (test/e2e only)')
  }

  const xendit: XenditBaseConfig = { mode, apiBaseUrl }
  if (provider === 'xendit') {
    const expectedPrefix = mode === 'test' ? 'xnd_development_' : 'xnd_production_'
    const secretApiKey = requireTrimmedEnv('XENDIT_SECRET_API_KEY', env)
    const callbackToken = requireTrimmedEnv('XENDIT_CALLBACK_TOKEN', env)
    const businessId = requireTrimmedEnv('XENDIT_BUSINESS_ID', env)
    if (!secretApiKey.startsWith(expectedPrefix)) {
      throw new Error(
        `XENDIT_SECRET_API_KEY must start with ${expectedPrefix} when XENDIT_MODE=${mode}`,
      )
    }
    return { provider, xendit: { ...xendit, secretApiKey, callbackToken, businessId } }
  }
  return { provider, xendit }
}

function autoReviewSeconds(name: string, raw: string | undefined): number | null {
  const trimmed = raw?.trim()
  if (!trimmed) {
    return null
  }

  const seconds = Number(trimmed)
  if (!Number.isInteger(seconds) || seconds <= 0) {
    throw new Error(`${name} must be a positive whole number of seconds (or unset)`)
  }
  return seconds
}

export function ownerAutoReviewSeconds(env: NodeJS.ProcessEnv = process.env): number | null {
  return autoReviewSeconds('OWNER_AUTO_REVIEW_SECONDS', env.OWNER_AUTO_REVIEW_SECONDS)
}

export function ktmAutoReviewSeconds(env: NodeJS.ProcessEnv = process.env): number | null {
  return autoReviewSeconds('KTM_AUTO_REVIEW_SECONDS', env.KTM_AUTO_REVIEW_SECONDS)
}

export function e2eHooksEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.ALLOW_E2E_HOOKS !== '1') {
    return false
  }
  if (paymentEnv(env).provider !== 'mock') {
    throw new Error('ALLOW_E2E_HOOKS=1 requires PAYMENT_PROVIDER=mock (test/e2e only)')
  }
  if (env.NODE_ENV === 'production' && env.ALLOW_MOCK_PAYMENTS !== '1') {
    throw new Error('ALLOW_E2E_HOOKS=1 in production requires ALLOW_MOCK_PAYMENTS=1 (e2e only)')
  }

  const host = new URL(requireEnv('DATABASE_URL', env)).hostname
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error('ALLOW_E2E_HOOKS=1 requires a loopback DATABASE_URL')
  }
  return true
}
