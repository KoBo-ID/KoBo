import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'

import { fetchRequestHandler } from '@trpc/server/adapters/fetch'
import { Hono } from 'hono'
import type { Context as HonoContext } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { secureHeaders } from 'hono/secure-headers'

import { createAuth } from './auth.ts'
import type { Auth } from './auth.ts'
import type { PrismaClient } from './db/client.ts'
import { authEnv } from './env.ts'
import { geocoderFromEnv, type Geocoder } from './geocode.ts'
import { healthHandler } from './health.ts'
import { paymentServiceFromEnv } from './payment/service.ts'
import type { PaymentService } from './payment/service.ts'
import { handleXenditWebhook, MAX_WEBHOOK_BYTES } from './payment/webhook.ts'
import type { RateLimiter } from './rateLimit.ts'
import {
  settleSheerId,
  sheerIdServiceFromEnv,
  verifySheerIdSignature,
  type SheerIdService,
} from './sheerid.ts'
import { DEV_PRIVATE_PREFIX, DEV_UPLOAD_PREFIX, PRIVATE_PREFIX, storageFromEnv } from './storage.ts'
import type { FakeStorage, Storage } from './storage.ts'
import { appRouter } from './trpc/router.ts'
import type { Context, Session } from './trpc/trpc.ts'

export interface AppOptions {
  prisma: PrismaClient
  distDir?: string
  auth?: Auth
  storage?: Storage
  paymentService?: PaymentService
  geocoder?: Geocoder
  limiter?: RateLimiter
  e2eMount?: ((app: Hono) => void) | null
  checkDb?: () => Promise<unknown>
  sheerid?: SheerIdService | null
}

const MAX_TRPC_BYTES = 256 * 1024
const MAX_AUTH_BYTES = 16 * 1024
const MAX_SHEERID_WEBHOOK_BYTES = 16 * 1024
const MAX_VERIFICATION_ID_LENGTH = 100
const IMMUTABLE = 'public, max-age=31536000, immutable'
const NO_CACHE = 'no-cache'
const ONE_HOUR_CACHE = 'public, max-age=3600'
const DEFAULT_CONTENT_TYPE = 'application/octet-stream'
const EXPIRED_MESSAGE = 'Expired'
const SIGNATURE_MISMATCH = 'Signature mismatch'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

async function readIfFile(root: string, urlPath: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const fullPath = normalize(join(root, decodeURIComponent(urlPath)))
  if (fullPath !== root && !fullPath.startsWith(root + sep)) {
    return null
  }

  try {
    if (!(await stat(fullPath)).isFile()) {
      return null
    }
    return new Uint8Array(await readFile(fullPath))
  } catch {
    return null
  }
}

function parseVerificationId(rawBody: string): string | null {
  let verificationId: unknown
  try {
    verificationId = (JSON.parse(rawBody) as { verificationId?: unknown }).verificationId
  } catch {
    return null
  }

  if (typeof verificationId !== 'string') {
    return null
  }
  const isValidLength =
    verificationId.length > 0 && verificationId.length <= MAX_VERIFICATION_ID_LENGTH
  return isValidLength ? verificationId : null
}

export function createApp({
  prisma,
  distDir,
  auth = createAuth({ prisma, ...authEnv() }),
  storage = storageFromEnv(),
  paymentService = paymentServiceFromEnv(),
  geocoder = geocoderFromEnv(),
  limiter,
  e2eMount = null,
  checkDb = () => prisma.$queryRaw`SELECT 1`,
  sheerid = sheerIdServiceFromEnv(),
}: AppOptions) {
  const app = new Hono()

  app.use(
    '*',
    secureHeaders({
      xFrameOptions: 'DENY',
      referrerPolicy: 'strict-origin-when-cross-origin',
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
      contentSecurityPolicy: {
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        formAction: ["'self'"],
      },
    }),
  )

  app.get('/health', async (context: HonoContext) => {
    try {
      await checkDb()
      return context.json({ ok: true })
    } catch {
      return context.json({ ok: false }, 503)
    }
  })
  app.get('/api/health', healthHandler({ checkDb }))

  app.use(
    '/api/auth/*',
    bodyLimit({
      maxSize: MAX_AUTH_BYTES,
      onError: (context) =>
        context.json({ message: 'Permintaan terlalu besar.', code: 'PAYLOAD_TOO_LARGE' }, 413),
    }),
  )

  app.on(['GET', 'POST'], '/api/auth/*', async (context) => {
    const response = await auth.handler(context.req.raw)
    const isPlainNotFound =
      response.status === 404 && !response.headers.get('content-type')?.includes('json')
    return isPlainNotFound ? context.json({ error: 'Not found' }, 404) : response
  })

  app.post(
    '/api/webhooks/xendit',
    bodyLimit({
      maxSize: MAX_WEBHOOK_BYTES,
      onError: (context) => context.json({ ok: false, error: 'Body terlalu besar.' }, 413),
    }),
    async (context) => {
      const webhookConfig = paymentService.xenditWebhook
      if (!webhookConfig) {
        return context.json({ error: 'Not found' }, 404)
      }

      const result = await handleXenditWebhook(prisma, webhookConfig, {
        rawBody: await context.req.text(),
        token: context.req.header('x-callback-token'),
      })
      return context.json(result.body, result.status)
    },
  )

  app.post(
    '/api/webhooks/sheerid',
    bodyLimit({
      maxSize: MAX_SHEERID_WEBHOOK_BYTES,
      onError: (context) => context.json({ ok: false }, 413),
    }),
    async (context) => {
      if (!sheerid?.webhookSecret) {
        return context.json({ error: 'Not found' }, 404)
      }

      const rawBody = await context.req.text()
      const signature = context.req.header('x-sheerid-signature')
      if (!verifySheerIdSignature(rawBody, signature, sheerid.webhookSecret)) {
        return context.json({ ok: false }, 401)
      }

      const verificationId = parseVerificationId(rawBody)
      if (!verificationId) {
        return context.json({ ok: false }, 400)
      }

      try {
        await settleSheerId(prisma, sheerid.client, verificationId)
      } catch {
        return context.json({ ok: false }, 502)
      }
      return context.json({ ok: true })
    },
  )

  if (storage.kind === 'fake') {
    mountDevUploads(app, storage as FakeStorage)
  }

  app.use(
    '/api/trpc/*',
    bodyLimit({
      maxSize: MAX_TRPC_BYTES,
      onError: (context) =>
        context.json(
          {
            error: {
              message: 'Permintaan terlalu besar.',
              code: -32600,
              data: { code: 'PAYLOAD_TOO_LARGE', httpStatus: 413 },
            },
          },
          413,
        ),
    }),
  )
  app.all('/api/trpc/*', (context) =>
    fetchRequestHandler({
      endpoint: '/api/trpc',
      req: context.req.raw,
      router: appRouter,
      responseMeta: () => ({ headers: { 'Cache-Control': 'no-store' } }),
      createContext: ({ req, resHeaders }): Context => {
        let session: Promise<Session | null> | undefined
        return {
          prisma,
          auth,
          storage,
          paymentService,
          geocoder,
          limiter,
          sheerid,
          headers: req.headers,
          resHeaders,
          getSession: () => (session ??= auth.api.getSession({ headers: req.headers })),
        }
      },
    }),
  )

  if (e2eMount) {
    e2eMount(app)
  }

  app.all('/api/*', (context) => context.json({ error: 'Not found' }, 404))

  if (distDir) {
    const root = normalize(distDir)
    app.get('*', async (context) => {
      const path = context.req.path
      if (path.startsWith('/assets/')) {
        const assetFile = await readIfFile(root, path)
        if (!assetFile) {
          return context.text('Not found', 404)
        }
        return context.body(assetFile, 200, {
          'Content-Type': MIME[extname(path)] ?? DEFAULT_CONTENT_TYPE,
          'Cache-Control': IMMUTABLE,
        })
      }

      if (path !== '/' && path !== '/index.html') {
        const staticFile = await readIfFile(root, path)
        if (staticFile) {
          return context.body(staticFile, 200, {
            'Content-Type': MIME[extname(path)] ?? DEFAULT_CONTENT_TYPE,
            'Cache-Control': ONE_HOUR_CACHE,
          })
        }
      }

      const index = await readIfFile(root, '/index.html')
      if (!index) {
        return context.text('Not found', 404)
      }
      return context.body(index, 200, {
        'Content-Type': MIME['.html'],
        'Cache-Control': NO_CACHE,
      })
    })
  }

  app.notFound((context) =>
    context.req.path.startsWith('/api/')
      ? context.json({ error: 'Not found' }, 404)
      : context.text('Not found', 404),
  )

  return app
}

function mountDevUploads(app: Hono, fake: FakeStorage) {
  app.put(`${DEV_UPLOAD_PREFIX}*`, async (context) => {
    const key = decodeURIComponent(context.req.path.slice(DEV_UPLOAD_PREFIX.length))
    const query = context.req.query()
    const bytes = new Uint8Array(await context.req.arrayBuffer())
    const contentType = context.req.header('content-type') ?? ''
    if (!fake.verifyUpload(key, query)) {
      return context.json({ error: SIGNATURE_MISMATCH }, 403)
    }
    if (Number(query.exp) < Date.now()) {
      return context.json({ error: EXPIRED_MESSAGE }, 403)
    }
    if (contentType !== query.ct || bytes.byteLength !== Number(query.len)) {
      return context.json({ error: SIGNATURE_MISMATCH }, 403)
    }

    fake.put(key, bytes, contentType)
    return context.body(null, 200)
  })
  app.get(`${DEV_UPLOAD_PREFIX}*`, (context) => {
    const key = decodeURIComponent(context.req.path.slice(DEV_UPLOAD_PREFIX.length))
    if (key.startsWith(PRIVATE_PREFIX)) {
      return context.json({ error: 'Not found' }, 404)
    }

    const stored = fake.get(key)
    if (!stored) {
      return context.json({ error: 'Not found' }, 404)
    }
    return context.body(stored.bytes as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': stored.contentType,
      'Cache-Control': IMMUTABLE,
    })
  })
  app.put(`${DEV_PRIVATE_PREFIX}*`, async (context) => {
    const key = decodeURIComponent(context.req.path.slice(DEV_PRIVATE_PREFIX.length))
    const query = context.req.query()
    const bytes = new Uint8Array(await context.req.arrayBuffer())
    const contentType = context.req.header('content-type') ?? ''
    if (!fake.verifyPrivateUpload(key, query)) {
      return context.json({ error: SIGNATURE_MISMATCH }, 403)
    }
    if (contentType !== query.ct || bytes.byteLength !== Number(query.len)) {
      return context.json({ error: SIGNATURE_MISMATCH }, 403)
    }

    fake.putPrivate(key, bytes, contentType)
    return context.body(null, 200)
  })
  app.get(`${DEV_PRIVATE_PREFIX}*`, (context) => {
    const key = decodeURIComponent(context.req.path.slice(DEV_PRIVATE_PREFIX.length))
    if (!fake.verifyPrivateGet(key, context.req.query())) {
      return context.json({ error: SIGNATURE_MISMATCH }, 403)
    }

    const stored = fake.getPrivate(key)
    if (!stored) {
      return context.json({ error: 'Not found' }, 404)
    }
    return context.body(stored.bytes as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': stored.contentType,
      'Cache-Control': 'no-store',
    })
  })
}
