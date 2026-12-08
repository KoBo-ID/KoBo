import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

import { STUDENT_VERIFICATION_MAX_DAYS, TERMS_VERSION } from '@kobo/shared/domain'
import {
  campusEmailCodeInput,
  profileCampusField,
  profilePhoneField,
  profileUpdateInput,
} from '@kobo/shared/schemas'
import { betterAuth } from 'better-auth'
import type { BetterAuthPlugin } from 'better-auth'
import { prismaAdapter } from 'better-auth/adapters/prisma'
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
  sessionMiddleware,
} from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { emailOTP } from 'better-auth/plugins'
import { z } from 'zod'

import {
  CAMPUS_CHALLENGE_TTL_SECONDS,
  CAMPUS_CODE_MAX_ATTEMPTS,
  campusForDomain,
  codeMatches,
  defaultMxResolver,
  emailDomain,
  generateCampusCode,
  hashCampusCode,
  type CampusMxResolver,
} from './campusEmail.ts'
import {
  CampusIdpError,
  createCampusIdp,
  type CampusIdp,
  type CampusIdpProvider,
  type IdClaims,
} from './campusIdp.ts'
import type { PrismaClient } from './db/client.ts'
import { DEMO_EMAILS } from './demo.ts'
import { enqueueEmail } from './outbox.ts'
import { applyVerification } from './studentVerification/verifier.ts'

export interface AuthOptions {
  prisma: PrismaClient
  baseURL: string
  secret: string
  trustedOrigins?: string[]
  ipAddressHeaders?: string[]
  google?: { clientId: string; clientSecret: string }
  campusMs?: { clientId: string; clientSecret: string }
  campusIdpProviders?: { microsoft: boolean; google: boolean }
  campusIdp?: CampusIdp
  campusMx?: CampusMxResolver
}

interface IdpFlow {
  s: string
  n: string
  v: string
  u: string
  p: CampusIdpProvider
  x: number
}

interface PluginDeps {
  mx: CampusMxResolver
  idp: CampusIdp
  idpProviders: { microsoft: boolean; google: boolean }
}

const MAX_NAME = 80
const MIN_PASSWORD_LENGTH = 8
const MS_PER_SECOND = 1000
const MS_PER_DAY = 86_400_000
const RATE_LIMIT_WINDOW_SECONDS = 60
const OTP_LENGTH = 6
const OTP_EXPIRES_SECONDS = 600
const OTP_MAX_ATTEMPTS = 5
const OTP_RATE_LIMIT_MAX = 5
const UNIQUE_VIOLATION_CODE = 'P2002'
const CAMPUS_SCAN_CAP = 10_000
const IDP_COOKIE = 'kobo_campus_idp'
const IDP_FLOW_TTL_MS = 10 * 60 * MS_PER_SECOND
const IDP_STATE_BYTES = 24
const IDP_VERIFIER_BYTES = 48

const MSG_DOMAIN_UNKNOWN =
  'Domain email ini belum terdaftar sebagai email mahasiswa. Coba verifikasi dengan akun kampus atau unggah KTM.'
const MSG_CODE_DEAD = 'Kode sudah kedaluwarsa atau terlalu banyak salah. Minta kode baru.'

const DEMO_BLOCKED_PATHS = new Set([
  '/change-password',
  '/set-password',
  '/change-email',
  '/delete-user',
  '/campus-email/request',
  '/campus-email/confirm',
  '/campus-idp/start',
  '/link-social',
  '/unlink-account',
])
const DEMO_BLOCKED_BY_EMAIL = new Set([
  '/request-password-reset',
  '/send-verification-email',
  '/email-otp/send-verification-otp',
])

const OTP_ALLOWED_PATHS = new Set(['/email-otp/send-verification-otp', '/email-otp/verify-email'])

class ChallengeGone extends Error {}

function defaultIpHeaders() {
  return process.env.NODE_ENV === 'production'
    ? ['cf-connecting-ip']
    : ['cf-connecting-ip', 'x-forwarded-for']
}

function isOtpPath(path: string) {
  return (
    path.startsWith('/email-otp/') ||
    path === '/sign-in/email-otp' ||
    path === '/forget-password/email-otp'
  )
}

function demoForbidden() {
  return new APIError('FORBIDDEN', {
    message: 'Akun ini bersifat hanya-baca: kata sandi, email, dan penghapusan akun tidak dapat diubah.',
    code: 'DEMO_ACCOUNT_READONLY',
  })
}

function invalidCampusEmail() {
  return new APIError('BAD_REQUEST', {
    message: 'Masukkan alamat email kampus yang valid.',
    code: 'INVALID_CAMPUS_EMAIL',
  })
}

function isProvided(value: unknown) {
  const isEmptyString = typeof value === 'string' && value.trim() === ''
  return value !== undefined && value !== null && !isEmptyString
}

function checkSignUpExtras(
  extras: { phone?: unknown; campus?: unknown } | undefined,
): string | null {
  if (!extras) {
    return null
  }
  if (isProvided(extras.phone) && !profilePhoneField.safeParse(extras.phone).success) {
    return 'Nomor WhatsApp tidak valid. Contoh: 0812 3456 7890.'
  }
  if (isProvided(extras.campus) && !profileCampusField.safeParse(extras.campus).success) {
    return 'Nama kampus terlalu panjang (maksimal 80 karakter).'
  }
  return null
}

function checkSignUpBody(body: { name?: unknown; phone?: unknown; campus?: unknown } | undefined) {
  const extras = checkSignUpExtras(body)
  if (extras) {
    throw new APIError('BAD_REQUEST', { message: extras, code: 'INVALID_PROFILE' })
  }

  const name = body?.name
  if (typeof name !== 'string') {
    return
  }

  const trimmed = name.trim()
  if (trimmed.length === 0) {
    throw new APIError('BAD_REQUEST', {
      message: 'Nama lengkap wajib diisi.',
      code: 'INVALID_PROFILE',
    })
  }
  if (!profileUpdateInput.shape.name.safeParse(trimmed).success) {
    throw new APIError('BAD_REQUEST', {
      message: 'Nama terlalu panjang (maksimal 80 karakter).',
      code: 'INVALID_PROFILE',
    })
  }
}

function checkOtpRequest(path: string, body: { type?: unknown } | undefined) {
  if (!OTP_ALLOWED_PATHS.has(path)) {
    throw new APIError('NOT_FOUND', { message: 'Tidak ditemukan.', code: 'NOT_FOUND' })
  }

  const isVerificationOtpPath = path === '/email-otp/send-verification-otp'
  if (isVerificationOtpPath && body?.type !== 'email-verification') {
    throw new APIError('BAD_REQUEST', {
      message: 'Jenis kode tidak valid.',
      code: 'INVALID_OTP_TYPE',
    })
  }
}

function verificationUntil(now: Date) {
  return new Date(now.getTime() + STUDENT_VERIFICATION_MAX_DAYS * MS_PER_DAY)
}

function isUniqueViolation(error: unknown) {
  return (error as { code?: string } | null)?.code === UNIQUE_VIOLATION_CODE
}

function idpCookieOptions(baseURL: string, maxAgeSeconds: number) {
  const basePath = new URL(baseURL).pathname.replace(/\/+$/, '')
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: baseURL.startsWith('https:'),
    path: `${basePath}/campus-idp`,
    maxAge: maxAgeSeconds,
  }
}

function sortCampusesByPriority<T extends { kind: string | null; parentId: string | null }>(
  campuses: T[],
) {
  campuses.sort(
    (first, second) =>
      Number(second.kind === 'institution') - Number(first.kind === 'institution') ||
      Number(first.parentId !== null) - Number(second.parentId !== null),
  )
}

function findCampusForClaims<
  T extends { entraTenantIds: string[]; studentEmailDomains: string[] },
>(campuses: T[], claims: IdClaims): T | undefined {
  if (claims.provider === 'microsoft') {
    return campuses.find((campus) => hasLowerCaseMatch(campus.entraTenantIds, claims.tid))
  }
  return campuses.find((campus) => hasLowerCaseMatch(campus.studentEmailDomains, claims.hd))
}

function hasLowerCaseMatch(values: string[], target: string | undefined) {
  return values.some((value) => value.toLowerCase() === target)
}

function parseIdpFlow(raw: unknown): IdpFlow | null {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function koboPlugin(
  prisma: PrismaClient,
  secret: string,
  { mx, idp, idpProviders }: PluginDeps,
): BetterAuthPlugin {
  const usedStates = new Map<string, number>()
  const claimState = (state: string): boolean => {
    const now = Date.now()
    for (const [usedState, expiresAt] of usedStates) {
      if (expiresAt < now) {
        usedStates.delete(usedState)
      }
    }
    if (usedStates.has(state)) {
      return false
    }
    usedStates.set(state, now + IDP_FLOW_TTL_MS)
    return true
  }

  async function consumeChallenge(challengeId: string, userId: string): Promise<boolean> {
    const now = new Date()
    const challenge = await prisma.campusEmailChallenge.findUnique({ where: { id: challengeId } })
    const isChallengeUsable =
      challenge && !challenge.consumedAt && challenge.expiresAt > now && challenge.userId === userId
    if (!challenge || !isChallengeUsable) {
      return false
    }

    const taken = await prisma.user.findFirst({
      where: {
        campusEmail: challenge.email,
        campusEmailVerifiedAt: { not: null },
        id: { not: challenge.userId },
      },
      select: { id: true },
    })
    if (taken) {
      return false
    }

    const campuses = await prisma.campus.findMany({
      select: { id: true, shortName: true, kind: true, parentId: true, studentEmailDomains: true },
      take: CAMPUS_SCAN_CAP,
    })
    sortCampusesByPriority(campuses)
    const campus = campusForDomain(emailDomain(challenge.email) ?? '', campuses)
    try {
      await prisma.$transaction(async (tx) => {
        const claimed = await tx.campusEmailChallenge.updateMany({
          where: { id: challenge.id, consumedAt: null, expiresAt: { gt: now } },
          data: { consumedAt: now },
        })
        if (claimed.count !== 1) {
          throw new ChallengeGone()
        }

        await tx.user.update({
          where: { id: challenge.userId },
          data: { campusEmail: challenge.email },
        })
        await applyVerification(
          tx,
          challenge.userId,
          {
            via: 'EMAIL',
            until: verificationUntil(now),
            campusShortName: campus?.shortName,
            campusId: campus?.id,
          },
          now,
        )
      })
    } catch (error) {
      if (error instanceof ChallengeGone || isUniqueViolation(error)) {
        return false
      }
      throw error
    }
    return true
  }

  return {
    id: 'kobo',
    endpoints: {
      demoLogin: createAuthEndpoint(
        '/demo-login',
        {
          method: 'POST',
          body: z.object({ as: z.enum(['student', 'owner', 'temanA', 'temanB']) }),
        },
        async (ctx) => {
          const found = await ctx.context.internalAdapter.findUserByEmail(DEMO_EMAILS[ctx.body.as])
          const user = found?.user
          if (!user || !(user as { isDemo?: boolean }).isDemo) {
            throw new APIError('NOT_FOUND', {
              message: 'Masuk cepat belum tersedia.',
              code: 'DEMO_NOT_SEEDED',
            })
          }

          const session = await ctx.context.internalAdapter.createSession(user.id)
          await setSessionCookie(ctx, { session, user })
          return ctx.json({ ok: true })
        },
      ),

      requestCampusEmail: createAuthEndpoint(
        '/campus-email/request',
        {
          method: 'POST',
          body: z.object({ email: z.string().max(254) }),
          use: [sessionMiddleware],
        },
        async (ctx) => {
          const email = ctx.body.email.trim().toLowerCase()
          const domain = emailDomain(email)
          if (!z.email().safeParse(email).success || !domain) {
            throw invalidCampusEmail()
          }

          const campuses = await prisma.campus.findMany({
            select: { shortName: true, studentEmailDomains: true },
            take: CAMPUS_SCAN_CAP,
          })
          if (!campusForDomain(domain, campuses)) {
            throw new APIError('BAD_REQUEST', {
              message: MSG_DOMAIN_UNKNOWN,
              code: 'CAMPUS_EMAIL_DOMAIN_UNKNOWN',
            })
          }
          if (!(await mx(domain))) {
            throw new APIError('BAD_REQUEST', {
              message: 'Domain email ini tidak bisa menerima email.',
              code: 'CAMPUS_EMAIL_NO_MX',
            })
          }

          const user = ctx.context.session.user
          const taken = await prisma.user.findFirst({
            where: {
              campusEmail: email,
              campusEmailVerifiedAt: { not: null },
              id: { not: user.id },
            },
            select: { id: true },
          })
          if (taken) {
            throw new APIError('CONFLICT', {
              message: 'Email kampus ini sudah dipakai akun lain.',
              code: 'CAMPUS_EMAIL_TAKEN',
            })
          }

          const now = new Date()
          const code = generateCampusCode()
          const id = randomUUID()
          await prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`
            await tx.campusEmailChallenge.updateMany({
              where: { userId: user.id, consumedAt: null },
              data: { consumedAt: now },
            })
            await tx.campusEmailChallenge.create({
              data: {
                id,
                userId: user.id,
                email,
                codeHash: hashCampusCode(secret, id, code),
                expiresAt: new Date(now.getTime() + CAMPUS_CHALLENGE_TTL_SECONDS * MS_PER_SECOND),
              },
            })
            await enqueueEmail(tx, {
              to: email,
              template: 'campus-email',
              payload: { name: user.name, code },
            })
          })
          return ctx.json({ ok: true })
        },
      ),

      confirmCampusEmail: createAuthEndpoint(
        '/campus-email/confirm',
        { method: 'POST', body: campusEmailCodeInput, use: [sessionMiddleware] },
        async (ctx) => {
          const userId = ctx.context.session.user.id
          const now = new Date()
          const live = {
            consumedAt: null,
            expiresAt: { gt: now },
            attempts: { lt: CAMPUS_CODE_MAX_ATTEMPTS },
          }
          const challenge = await prisma.campusEmailChallenge.findFirst({
            where: { userId, ...live },
            orderBy: { createdAt: 'desc' },
          })
          if (!challenge) {
            throw new APIError('BAD_REQUEST', {
              message: MSG_CODE_DEAD,
              code: 'CAMPUS_CODE_EXPIRED',
            })
          }

          const counted = await prisma.campusEmailChallenge.updateMany({
            where: { id: challenge.id, ...live },
            data: { attempts: { increment: 1 } },
          })
          if (counted.count !== 1) {
            throw new APIError('BAD_REQUEST', {
              message: MSG_CODE_DEAD,
              code: 'CAMPUS_CODE_EXPIRED',
            })
          }
          if (!codeMatches(secret, challenge.id, ctx.body.code, challenge.codeHash)) {
            throw new APIError('BAD_REQUEST', {
              message: 'Kode salah. Periksa kembali kode di email Anda.',
              code: 'CAMPUS_CODE_INVALID',
            })
          }

          const isConsumed = await consumeChallenge(challenge.id, userId)
          if (!isConsumed) {
            throw new APIError('CONFLICT', {
              message: 'Email kampus ini sudah dipakai akun lain.',
              code: 'CAMPUS_EMAIL_TAKEN',
            })
          }
          return ctx.json({ ok: true })
        },
      ),

      campusIdpStart: createAuthEndpoint(
        '/campus-idp/start',
        {
          method: 'GET',
          query: z.object({ provider: z.enum(['microsoft', 'google']) }),
          use: [sessionMiddleware],
        },
        async (ctx) => {
          const provider = ctx.query.provider
          if (!idpProviders[provider]) {
            throw ctx.redirect('/profile?campus=idp-unavailable')
          }

          const state = randomBytes(IDP_STATE_BYTES).toString('base64url')
          const nonce = randomBytes(IDP_STATE_BYTES).toString('base64url')
          const codeVerifier = randomBytes(IDP_VERIFIER_BYTES).toString('base64url')
          const value = JSON.stringify({
            s: state,
            n: nonce,
            v: codeVerifier,
            u: ctx.context.session.user.id,
            p: provider,
            x: Date.now() + IDP_FLOW_TTL_MS,
          })
          await ctx.setSignedCookie(
            IDP_COOKIE,
            value,
            secret,
            idpCookieOptions(ctx.context.baseURL, IDP_FLOW_TTL_MS / MS_PER_SECOND),
          )

          const url = await idp.authorizationUrl({
            provider,
            state,
            nonce,
            codeVerifier,
            redirectUri: `${ctx.context.baseURL}/campus-idp/callback`,
          })
          throw ctx.redirect(url)
        },
      ),

      campusIdpCallback: createAuthEndpoint(
        '/campus-idp/callback',
        {
          method: 'GET',
          query: z.object({
            code: z.string().max(4096).optional(),
            state: z.string().max(512).optional(),
            error: z.string().max(200).optional(),
          }),
        },
        async (ctx) => {
          const raw = await ctx.getSignedCookie(IDP_COOKIE, secret)
          ctx.setCookie(IDP_COOKIE, '', idpCookieOptions(ctx.context.baseURL, 0))
          const session = await getSessionFromCtx(ctx)
          const flow = parseIdpFlow(raw)
          if (!flow || !session) {
            throw ctx.redirect('/profile?campus=idp-invalid')
          }

          const isStateMatching =
            typeof ctx.query.state === 'string' &&
            ctx.query.state.length === flow.s.length &&
            timingSafeEqual(Buffer.from(ctx.query.state), Buffer.from(flow.s))
          const isExpired = flow.x < Date.now()
          const isWrongUser = session.user.id !== flow.u
          const isKnownProvider = flow.p === 'microsoft' || flow.p === 'google'
          const isProviderAvailable = isKnownProvider && idpProviders[flow.p]
          if (!isStateMatching || isExpired || isWrongUser || !isProviderAvailable) {
            throw ctx.redirect('/profile?campus=idp-invalid')
          }
          if (!claimState(flow.s)) {
            throw ctx.redirect('/profile?campus=idp-invalid')
          }
          if (ctx.query.error || !ctx.query.code) {
            throw ctx.redirect('/profile?campus=idp-cancelled')
          }

          let claims: IdClaims
          try {
            const redirectUri = `${ctx.context.baseURL}/campus-idp/callback`
            const { idToken } = await idp.exchange({
              provider: flow.p,
              code: ctx.query.code,
              codeVerifier: flow.v,
              redirectUri,
            })
            claims = await idp.verifyIdToken({ provider: flow.p, idToken, nonce: flow.n })
          } catch (error) {
            console.warn('[campus-idp] verification failed', {
              provider: flow.p,
              reason: error instanceof CampusIdpError ? error.reason : 'error',
            })
            throw ctx.redirect('/profile?campus=idp-invalid')
          }

          const campuses = await prisma.campus.findMany({
            select: {
              id: true,
              shortName: true,
              kind: true,
              parentId: true,
              entraTenantIds: true,
              studentEmailDomains: true,
            },
            take: CAMPUS_SCAN_CAP,
          })
          sortCampusesByPriority(campuses)
          const campus = findCampusForClaims(campuses, claims)
          if (!campus) {
            console.warn(
              '[campus-idp] unknown',
              claims.provider === 'microsoft'
                ? { provider: 'microsoft', tid: claims.tid }
                : { provider: 'google', hd: claims.hd },
            )
            throw ctx.redirect('/profile?campus=idp-unknown')
          }

          const tenant = claims.provider === 'microsoft' ? claims.tid : `google:${claims.hd}`
          const subject = claims.provider === 'microsoft' ? claims.oid : claims.sub
          const userId = session.user.id
          const taken = await prisma.user.findFirst({
            where: { campusIdpTenant: tenant, campusIdpSubject: subject, id: { not: userId } },
            select: { id: true },
          })
          if (taken) {
            throw ctx.redirect('/profile?campus=idp-taken')
          }

          const now = new Date()
          try {
            await prisma.$transaction(async (tx) => {
              const via = claims.provider === 'microsoft' ? 'MICROSOFT' : 'GOOGLE'
              await applyVerification(
                tx,
                userId,
                {
                  via,
                  until: verificationUntil(now),
                  campusShortName: campus.shortName,
                  campusId: campus.id,
                },
                now,
              )

              const after = await tx.user.findUniqueOrThrow({
                where: { id: userId },
                select: { campusVerifiedVia: true },
              })
              if (after.campusVerifiedVia === via) {
                await tx.user.update({
                  where: { id: userId },
                  data: { campusIdpTenant: tenant, campusIdpSubject: subject },
                })
              }
            })
          } catch (error) {
            if (isUniqueViolation(error)) {
              throw ctx.redirect('/profile?campus=idp-taken')
            }
            throw error
          }
          throw ctx.redirect('/profile?campus=verified')
        },
      ),
    },
  }
}

export function createAuth({
  prisma,
  baseURL,
  secret,
  trustedOrigins = [],
  ipAddressHeaders = defaultIpHeaders(),
  google,
  campusMs,
  campusIdpProviders,
  campusIdp,
  campusMx,
}: AuthOptions) {
  const idpProviders = campusIdpProviders ?? { microsoft: !!campusMs, google: !!google }
  const auth = betterAuth({
    baseURL,
    secret,
    trustedOrigins,
    database: prismaAdapter(prisma, { provider: 'postgresql' }),

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await enqueueEmail(prisma, {
          to: user.email,
          template: 'reset-password',
          payload: { name: user.name, url },
        })
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendOnSignIn: true,
    },

    user: {
      additionalFields: {
        phone: { type: 'string', required: false },
        campus: { type: 'string', required: false },
        campusEmail: { type: 'string', required: false, input: false },
        campusEmailVerifiedAt: { type: 'date', required: false, input: false },
        campusVerifiedVia: { type: 'string', required: false, input: false },
        campusVerifiedUntil: { type: 'date', required: false, input: false },
        campusIdpTenant: { type: 'string', required: false, input: false },
        campusIdpSubject: { type: 'string', required: false, input: false },
        isDemo: { type: 'boolean', required: false, defaultValue: false, input: false },
        termsVersion: { type: 'string', required: false },
        termsAcceptedAt: { type: 'date', required: false, input: false },
      },
    },

    ...(google
      ? {
          socialProviders: {
            google: {
              clientId: google.clientId,
              clientSecret: google.clientSecret,
              prompt: 'select_account' as const,
            },
          },
        }
      : {}),
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ['google'],
        requireLocalEmailVerified: true,
      },
    },

    advanced: {
      ipAddress: { ipAddressHeaders },
      disableOriginCheck: false,
    },

    rateLimit: {
      enabled: true,
      storage: 'memory',
      customRules: {
        '/request-password-reset': { window: RATE_LIMIT_WINDOW_SECONDS, max: 3 },
        '/send-verification-email': { window: RATE_LIMIT_WINDOW_SECONDS, max: 3 },
        '/email-otp/verify-email': { window: RATE_LIMIT_WINDOW_SECONDS, max: 10 },
        '/campus-email/request': { window: RATE_LIMIT_WINDOW_SECONDS, max: 3 },
        '/campus-email/confirm': { window: RATE_LIMIT_WINDOW_SECONDS, max: 10 },
        '/campus-idp/start': { window: RATE_LIMIT_WINDOW_SECONDS, max: 10 },
        '/campus-idp/callback': { window: RATE_LIMIT_WINDOW_SECONDS, max: 10 },
        '/demo-login': { window: RATE_LIMIT_WINDOW_SECONDS, max: 60 },
      },
    },

    databaseHooks: {
      user: {
        update: {
          before: async (data) => {
            const fields = data as { name?: unknown; phone?: unknown; campus?: unknown }
            const checked = profileUpdateInput.partial().safeParse({
              ...(fields.name !== undefined ? { name: fields.name } : {}),
              ...(fields.phone !== undefined ? { phone: fields.phone } : {}),
              ...(fields.campus !== undefined ? { campus: fields.campus } : {}),
            })
            if (!checked.success) {
              throw new APIError('BAD_REQUEST', {
                message: checked.error.issues[0]?.message ?? 'Data profil tidak valid.',
                code: 'INVALID_PROFILE',
              })
            }

            const {
              termsVersion: _termsVersion,
              termsAcceptedAt: _termsAcceptedAt,
              ...rest
            } = data as Record<string, unknown>
            return { data: { ...rest, ...checked.data } }
          },
        },
        create: {
          before: async (user) => {
            const extras = checkSignUpExtras(user as { phone?: unknown; campus?: unknown })
            if (extras) {
              throw new APIError('BAD_REQUEST', { message: extras, code: 'INVALID_PROFILE' })
            }

            const claimed = (user as { termsVersion?: unknown }).termsVersion
            const accepted = claimed === TERMS_VERSION
            const raw = user as typeof user & { phone?: unknown; campus?: unknown }
            const name =
              typeof raw.name === 'string' ? raw.name.trim().slice(0, MAX_NAME) : raw.name
            const phone = typeof raw.phone === 'string' ? raw.phone.trim() : raw.phone
            const campus = typeof raw.campus === 'string' ? raw.campus.trim() : raw.campus
            return {
              data: {
                ...user,
                name,
                ...(raw.phone !== undefined ? { phone } : {}),
                ...(raw.campus !== undefined ? { campus } : {}),
                image: null,
                termsVersion: accepted ? TERMS_VERSION : null,
                termsAcceptedAt: accepted ? new Date() : null,
              },
            }
          },
        },
      },
      account: {
        create: {
          before: async (account) => {
            const target = await prisma.user.findUnique({
              where: { id: account.userId },
              select: { isDemo: true },
            })
            if (target?.isDemo) {
              throw demoForbidden()
            }
          },
        },
      },
    },

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-up/email') {
          const signUpBody = ctx.body as
            | { name?: unknown; phone?: unknown; campus?: unknown }
            | undefined
          checkSignUpBody(signUpBody)
        }

        if (isOtpPath(ctx.path)) {
          checkOtpRequest(ctx.path, ctx.body as { type?: unknown } | undefined)
        }

        if (DEMO_BLOCKED_PATHS.has(ctx.path)) {
          const session = await getSessionFromCtx(ctx)
          if ((session?.user as { isDemo?: boolean } | undefined)?.isDemo) {
            throw demoForbidden()
          }
        }

        if (DEMO_BLOCKED_BY_EMAIL.has(ctx.path)) {
          const email = (ctx.body as { email?: unknown } | undefined)?.email
          if (typeof email === 'string') {
            const found = await ctx.context.internalAdapter.findUserByEmail(email.toLowerCase())
            if ((found?.user as { isDemo?: boolean } | undefined)?.isDemo) {
              throw demoForbidden()
            }
          }
        }
      }),
    },

    plugins: [
      emailOTP({
        otpLength: OTP_LENGTH,
        expiresIn: OTP_EXPIRES_SECONDS,
        allowedAttempts: OTP_MAX_ATTEMPTS,
        storeOTP: 'hashed',
        overrideDefaultEmailVerification: true,
        disableSignUp: true,
        rateLimit: { window: RATE_LIMIT_WINDOW_SECONDS, max: OTP_RATE_LIMIT_MAX },
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== 'email-verification') {
            return
          }

          const user = await prisma.user.findUnique({
            where: { email },
            select: { name: true, emailVerified: true },
          })
          if (!user || user.emailVerified) {
            return
          }

          await enqueueEmail(prisma, {
            to: email,
            template: 'verify-email',
            payload: { name: user.name, code: otp },
          })
        },
      }),
      koboPlugin(prisma, secret, {
        mx: campusMx ?? defaultMxResolver(),
        idp: campusIdp ?? createCampusIdp({ microsoft: campusMs, google }),
        idpProviders,
      }),
    ],
  })
  return Object.assign(auth, { campusIdpProviders: idpProviders })
}

export type Auth = ReturnType<typeof createAuth>
