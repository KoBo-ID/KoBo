import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import net from 'node:net'

import { Client } from 'pg'

const EXPECTED_HOST = '127.0.0.1'
const SERVER_PORT = 3100
const EXPECTED_DATABASE_PORT = '5433'
const EXPECTED_DATABASE_NAME = 'kobo_e2e'
const CONNECTION_TIMEOUT_MS = 3000
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM']

const source = readFileSync('e2e/start-server.mjs', 'utf8')
const databaseMatch = source.match(/process\.env\.E2E_DATABASE_URL \?\? '([^']+)'/)
const secretMatch = source.match(/process\.env\.BETTER_AUTH_SECRET \?\? '([^']+)'/)
if (!databaseMatch || !secretMatch) {
  throw Error('E2E defaults unavailable')
}

const target = new URL(process.env.E2E_DATABASE_URL || databaseMatch[1])
if (!process.env.E2E_DATABASE_URL) {
  target.hostname = EXPECTED_HOST
}

const isSafeTarget =
  target.hostname === EXPECTED_HOST &&
  target.port === EXPECTED_DATABASE_PORT &&
  target.pathname === `/${EXPECTED_DATABASE_NAME}`
if (!isSafeTarget) {
  throw Error('Unsafe database target')
}
console.log(`DB host=${target.hostname} port=${target.port} name=${target.pathname.slice(1)}`)

const database = new Client({
  connectionString: target.href,
  connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
})
await database.connect()
try {
  const result = await database.query('SELECT current_database() AS name')
  if (result.rows[0].name !== EXPECTED_DATABASE_NAME) {
    throw Error('Wrong database')
  }
  console.log('Connected database name verified')
} finally {
  await database.end()
}

await new Promise((resolve, reject) => {
  const probe = net.createServer()
  probe.once('error', reject)
  probe.listen(SERVER_PORT, EXPECTED_HOST, () => probe.close(resolve))
})

const env = {
  ...process.env,
  NODE_ENV: 'production',
  DATABASE_URL: target.href,
  E2E_DATABASE_URL: target.href,
  PORT: String(SERVER_PORT),
  BETTER_AUTH_URL: `http://localhost:${SERVER_PORT}`,
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET || secretMatch[1],
  ALLOW_INSECURE_AUTH_URL: '1',
  ALLOW_FAKE_STORAGE: '1',
  PAYMENT_PROVIDER: 'mock',
  ALLOW_MOCK_PAYMENTS: '1',
  PAYMENT_RETURN_ORIGIN: '',
  ALLOW_E2E_HOOKS: '1',
  RESEND_API_KEY: '',
  ALLOW_CONSOLE_EMAIL: '1',
  GEOCODER: 'off',
  REQUIRE_PROFILE_CONSENTS: process.env.AUDIT_CONSENT === '1' ? '1' : '0',
  R2_ENDPOINT: '',
  R2_PUBLIC_BUCKET: '',
  R2_PUBLIC_ACCESS_KEY_ID: '',
  R2_PUBLIC_SECRET_ACCESS_KEY: '',
  R2_PUBLIC_BASE_URL: '',
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
  XENDIT_MODE: 'test',
}
delete env.FRONTEND_DIST

function redact(text) {
  return text
    .replace(/postgres(?:ql)?:\/\/\S+/gi, '[DATABASE_URL]')
    .replace(/https?:\/\/\S+/gi, '[URL]')
    .replace(/[\w.+-]+@[\w.-]+/g, '[EMAIL]')
}

function relayOutput(data) {
  const text = String(data)
  if (/KoBo server listening/.test(text)) {
    console.log(`KoBo server listening on port ${SERVER_PORT}`)
  } else if (/Error|error|failed/i.test(text)) {
    console.log(redact(text))
  }
}

const child = spawn(process.execPath, ['src/index.ts'], {
  cwd: 'backend',
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
})
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', relayOutput)
}
child.on('exit', (code) => {
  console.log(`Server exited with code ${code}`)
  process.exitCode = code ?? 1
})
for (const signal of SHUTDOWN_SIGNALS) {
  process.on(signal, () => child.kill(signal))
}
