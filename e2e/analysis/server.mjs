import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

const EXPECTED_HOST = '127.0.0.1'
const EXPECTED_PORT = '3100'
const EXPECTED_DATABASE_PORT = '5433'
const EXPECTED_DATABASE_PATH = '/kobo_e2e'
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM']

const source = readFileSync('e2e/start-server.mjs', 'utf8')
const match = source.match(/process\.env\.E2E_DATABASE_URL \?\? '([^']+)'/)
if (!match) {
  throw new Error('Missing E2E default')
}

const target = new URL(process.env.E2E_DATABASE_URL || match[1])
target.hostname = process.env.E2E_DATABASE_URL ? target.hostname : EXPECTED_HOST

const isSafeTarget =
  target.hostname === EXPECTED_HOST &&
  target.port === EXPECTED_DATABASE_PORT &&
  target.pathname === EXPECTED_DATABASE_PATH
if (!isSafeTarget) {
  throw new Error('Unsafe database target')
}
console.log(`DB host=${target.hostname} port=${target.port} name=${target.pathname.slice(1)}`)

const env = {
  ...process.env,
  E2E_DATABASE_URL: target.href,
  E2E_PORT: EXPECTED_PORT,
  R2_ENDPOINT: '',
  R2_PUBLIC_BUCKET: '',
  R2_PUBLIC_ACCESS_KEY_ID: '',
  R2_PUBLIC_SECRET_ACCESS_KEY: '',
  R2_PUBLIC_BASE_URL: '',
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
  RESEND_API_KEY: '',
  GEOCODER: 'off',
  PAYMENT_PROVIDER: 'mock',
  FRONTEND_DIST: '',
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
    console.log(`KoBo server listening on port ${EXPECTED_PORT}`)
  } else if (/Error|error|failed/i.test(text)) {
    console.log(redact(text))
  }
}

const child = spawn(process.execPath, ['e2e/start-server.mjs'], {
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
