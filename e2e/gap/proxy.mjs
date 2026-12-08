import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_LISTEN_PORT = 3100
const DEFAULT_TARGET_PORT = 3101
const HTTP_BAD_GATEWAY = 502
const HTTP_ERROR_THRESHOLD = 400
const MAX_BODY_CHUNKS = 8
const LOGGED_PATHS = /^\/(api\/(trpc|auth|webhooks|__e2e)\/|assets\/)/

const root = fileURLToPath(new URL('../..', import.meta.url))
const listenPort = Number(process.env.PROXY_PORT ?? DEFAULT_LISTEN_PORT)
const targetPort = Number(process.env.TARGET_PORT ?? DEFAULT_TARGET_PORT)
const logFile = path.join(
  root,
  'notes/gap-tests/coverage',
  process.env.PROXY_LOG ?? 'old-requests.jsonl',
)
fs.mkdirSync(path.dirname(logFile), { recursive: true })
fs.writeFileSync(logFile, '')
const logStream = fs.createWriteStream(logFile, { flags: 'a' })

function extractMessage(chunks) {
  if (!chunks.length) {
    return undefined
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString())
    return parsed?.error?.json?.message ?? parsed?.error?.message ?? parsed?.message
  } catch {
    return undefined
  }
}

function logRequest(request, upstreamResponse, pathname, startedAt, chunks) {
  const message = extractMessage(chunks)
  const entry = {
    t: startedAt,
    method: request.method,
    path: pathname,
    status: upstreamResponse.statusCode,
    ms: Date.now() - startedAt,
    ...(message ? { msg: message } : {}),
  }
  logStream.write(JSON.stringify(entry) + '\n')
}

function handleRequest(request, response) {
  const startedAt = Date.now()
  const pathname = (request.url ?? '').split('?')[0]
  const upstreamOptions = {
    host: '127.0.0.1',
    port: targetPort,
    method: request.method,
    path: request.url,
    headers: request.headers,
  }

  const upstream = http.request(upstreamOptions, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode ?? HTTP_BAD_GATEWAY, upstreamResponse.headers)
    upstreamResponse.pipe(response)

    const chunks = []
    if ((upstreamResponse.statusCode ?? 0) >= HTTP_ERROR_THRESHOLD) {
      upstreamResponse.on('data', (chunk) => chunks.length < MAX_BODY_CHUNKS && chunks.push(chunk))
    }
    upstreamResponse.on('end', () => {
      if (!LOGGED_PATHS.test(pathname)) {
        return
      }
      logRequest(request, upstreamResponse, pathname, startedAt, chunks)
    })
  })

  upstream.on('error', (error) => {
    response.writeHead(HTTP_BAD_GATEWAY)
    response.end(String(error))
  })
  request.pipe(upstream)
}

http
  .createServer(handleRequest)
  .listen(listenPort, () =>
    console.log(`proxy ${listenPort} -> ${targetPort}, log ${logFile}`),
  )
