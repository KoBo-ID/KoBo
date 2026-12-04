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
import { settleSheerId, sheerIdServiceFromEnv, verifySheerIdSignature, type SheerIdService } from './sheerid.ts'
import type { RateLimiter } from './rateLimit.ts'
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
const IMMUTABLE = 'public, max-age=31536000, immutable'
const NO_CACHE = 'no-cache'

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
  const full = normalize(join(root, decodeURIComponent(urlPath)))
  if (full !== root && !full.startsWith(root + sep)) return null
  try {
    if (!(await stat(full)).isFile()) return null
    return new Uint8Array(await readFile(full))
  } catch {
    return null
  }
}

export function createApp({ prisma, distDir, auth = createAuth({ prisma, ...authEnv() }), storage = storageFromEnv(), paymentService = paymentServiceFromEnv(), geocoder = geocoderFromEnv(), limiter, e2eMount = null, checkDb = () => prisma.$queryRaw`SELECT 1`, sheerid = sheerIdServiceFromEnv() }: AppOptions) {
  const app = new Hono()

  app.use(
    '*',
    secureHeaders({
      xFrameOptions: 'DENY',
      referrerPolicy: 'strict-origin-when-cross-origin',
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
      contentSecurityPolicy: { frameAncestors: ["'none'"], baseUri: ["'self'"], objectSrc: ["'none'"], formAction: ["'self'"] },
    }),
  )

  app.get('/health', async (c: HonoContext) => {
    try {
      await checkDb()
      return c.json({ ok: true })
    } catch {
      return c.json({ ok: false }, 503)
    }
  })
  app.get('/api/health', healthHandler({ checkDb }))

  app.use(
    '/api/auth/*',
    bodyLimit({ maxSize: MAX_AUTH_BYTES, onError: (c) => c.json({ message: 'Permintaan terlalu besar.', code: 'PAYLOAD_TOO_LARGE' }, 413) }),
  )

  app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
    const res = await auth.handler(c.req.raw)
    return res.status === 404 && !res.headers.get('content-type')?.includes('json') ? c.json({ error: 'Not found' }, 404) : res
  })

  app.post(
    '/api/webhooks/xendit',
    bodyLimit({ maxSize: MAX_WEBHOOK_BYTES, onError: (c) => c.json({ ok: false, error: 'Body terlalu besar.' }, 413) }),
    async (c) => {
    const cfg = paymentService.xenditWebhook
    if (!cfg) return c.json({ error: 'Not found' }, 404)
    const res = await handleXenditWebhook(prisma, cfg, { rawBody: await c.req.text(), token: c.req.header('x-callback-token') })
    return c.json(res.body, res.status)
    },
  )

  app.post(
    '/api/webhooks/sheerid',
    bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ ok: false }, 413) }),
    async (c) => {
      if (!sheerid?.webhookSecret) return c.json({ error: 'Not found' }, 404)
      const raw = await c.req.text()
      if (!verifySheerIdSignature(raw, c.req.header('x-sheerid-signature'), sheerid.webhookSecret)) return c.json({ ok: false }, 401)
      let verificationId: unknown
      try {
        verificationId = (JSON.parse(raw) as { verificationId?: unknown }).verificationId
      } catch {
        return c.json({ ok: false }, 400)
      }
      if (typeof verificationId !== 'string' || verificationId.length === 0 || verificationId.length > 100) return c.json({ ok: false }, 400)
      try {
        await settleSheerId(prisma, sheerid.client, verificationId)
      } catch {
        return c.json({ ok: false }, 502)
      }
      return c.json({ ok: true })
    },
  )

  if (storage.kind === 'fake') mountDevUploads(app, storage as FakeStorage)

  app.use(
    '/api/trpc/*',
    bodyLimit({
      maxSize: MAX_TRPC_BYTES,
      onError: (c) => c.json({ error: { message: 'Permintaan terlalu besar.', code: -32600, data: { code: 'PAYLOAD_TOO_LARGE', httpStatus: 413 } } }, 413),
    }),
  )
  app.all('/api/trpc/*', (c) =>
    fetchRequestHandler({
      endpoint: '/api/trpc',
      req: c.req.raw,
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

  if (e2eMount) e2eMount(app)

  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))

  if (distDir) {
    const root = normalize(distDir)
    app.get('*', async (c) => {
      const path = c.req.path
      if (path.startsWith('/assets/')) {
        const file = await readIfFile(root, path)
        if (!file) return c.text('Not found', 404)
        return c.body(file, 200, { 'Content-Type': MIME[extname(path)] ?? 'application/octet-stream', 'Cache-Control': IMMUTABLE })
      }
      if (path !== '/' && path !== '/index.html') {
        const file = await readIfFile(root, path)
        if (file) return c.body(file, 200, { 'Content-Type': MIME[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'public, max-age=3600' })
      }
      const index = await readIfFile(root, '/index.html')
      if (!index) return c.text('Not found', 404)
      return c.body(index, 200, { 'Content-Type': MIME['.html'], 'Cache-Control': NO_CACHE })
    })
  }

  app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: 'Not found' }, 404) : c.text('Not found', 404)))

  return app
}

function mountDevUploads(app: Hono, fake: FakeStorage) {
  app.put(`${DEV_UPLOAD_PREFIX}*`, async (c) => {
    const key = decodeURIComponent(c.req.path.slice(DEV_UPLOAD_PREFIX.length))
    const q = c.req.query()
    const bytes = new Uint8Array(await c.req.arrayBuffer())
    const type = c.req.header('content-type') ?? ''
    if (!fake.verifyUpload(key, q)) return c.json({ error: 'Signature mismatch' }, 403)
    if (Number(q.exp) < Date.now()) return c.json({ error: 'Expired' }, 403)
    if (type !== q.ct || bytes.byteLength !== Number(q.len)) return c.json({ error: 'Signature mismatch' }, 403)
    fake.put(key, bytes, type)
    return c.body(null, 200)
  })
  app.get(`${DEV_UPLOAD_PREFIX}*`, (c) => {
    const key = decodeURIComponent(c.req.path.slice(DEV_UPLOAD_PREFIX.length))
    if (key.startsWith(PRIVATE_PREFIX)) return c.json({ error: 'Not found' }, 404)
    const o = fake.get(key)
    if (!o) return c.json({ error: 'Not found' }, 404)
    return c.body(o.bytes as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': o.contentType, 'Cache-Control': 'public, max-age=31536000, immutable' })
  })
  app.put(`${DEV_PRIVATE_PREFIX}*`, async (c) => {
    const key = decodeURIComponent(c.req.path.slice(DEV_PRIVATE_PREFIX.length))
    const q = c.req.query()
    const bytes = new Uint8Array(await c.req.arrayBuffer())
    const type = c.req.header('content-type') ?? ''
    if (!fake.verifyPrivateUpload(key, q)) return c.json({ error: 'Signature mismatch' }, 403)
    if (type !== q.ct || bytes.byteLength !== Number(q.len)) return c.json({ error: 'Signature mismatch' }, 403)
    fake.putPrivate(key, bytes, type)
    return c.body(null, 200)
  })
  app.get(`${DEV_PRIVATE_PREFIX}*`, (c) => {
    const key = decodeURIComponent(c.req.path.slice(DEV_PRIVATE_PREFIX.length))
    if (!fake.verifyPrivateGet(key, c.req.query())) return c.json({ error: 'Signature mismatch' }, 403)
    const o = fake.getPrivate(key)
    if (!o) return c.json({ error: 'Not found' }, 404)
    return c.body(o.bytes as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': o.contentType, 'Cache-Control': 'no-store' })
  })
}
