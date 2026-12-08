import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const DEFAULT_PORT = '3100'
const DEFAULT_AUTH_SECRET = 'e2e-secret-e2e-secret-e2e-secret-0123456789'
const DEFAULT_DATABASE_URL = 'postgresql://kobo:kobo@localhost:5433/kobo_e2e'
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM']

const root = fileURLToPath(new URL('..', import.meta.url))
const backend = `${root}backend`
const env = {
  ...process.env,
  NODE_ENV: 'production',
  ALLOW_FAKE_STORAGE: '1',
  R2_ENDPOINT: '',
  R2_PUBLIC_BUCKET: '',
  R2_PUBLIC_ACCESS_KEY_ID: '',
  R2_PUBLIC_SECRET_ACCESS_KEY: '',
  R2_PUBLIC_BASE_URL: '',
  R2_PRIVATE_BUCKET: '',
  R2_PRIVATE_ACCESS_KEY_ID: '',
  R2_PRIVATE_SECRET_ACCESS_KEY: '',
  PORT: process.env.E2E_PORT ?? DEFAULT_PORT,
  BETTER_AUTH_URL: `http://localhost:${process.env.E2E_PORT ?? DEFAULT_PORT}`,
  ALLOW_INSECURE_AUTH_URL: '1',
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? DEFAULT_AUTH_SECRET,
  PAYMENT_PROVIDER: 'mock',
  ALLOW_MOCK_PAYMENTS: '1',
  PAYMENT_RETURN_ORIGIN: '',
  ALLOW_E2E_HOOKS: '1',
  DEMO_ISOLATION: '0',
  DATABASE_URL: process.env.E2E_DATABASE_URL ?? DEFAULT_DATABASE_URL,
  RESEND_API_KEY: '',
  ALLOW_CONSOLE_EMAIL: '1',
  GEOCODER: 'off',
  REQUIRE_PROFILE_CONSENTS: '0',
  REQUIRE_STUDENT_VERIFICATION: '0',
}
const tsxCli = fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url))
const prismaCli = fileURLToPath(new URL('../node_modules/prisma/build/index.js', import.meta.url))

const runInBackend = (command, args) => {
  const result = spawnSync(command, args, { cwd: backend, env, stdio: 'inherit' })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

runInBackend(process.execPath, [prismaCli, 'migrate', 'deploy'])
runInBackend(process.execPath, [tsxCli, 'src/db/seedCli.ts'])

const child = spawn(process.execPath, ['src/index.ts'], { cwd: backend, env, stdio: 'inherit' })
for (const signal of SHUTDOWN_SIGNALS) {
  process.on(signal, () => child.kill(signal))
}
child.on('exit', (code) => process.exit(code ?? 0))
