import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const DEFAULT_PORT = '3110'
const DEFAULT_DB_URL = 'postgresql://kobo:kobo@127.0.0.1:5433/kobo_e2e_flow_audit'
const DEFAULT_AUTH_SECRET = 'audit-secret-audit-secret-audit-secret-0123456789'

const repoRootDir = fileURLToPath(new URL('../../..', import.meta.url))
const backendDir = `${repoRootDir}backend`
const port = process.env.AUDIT_PORT ?? DEFAULT_PORT
const databaseUrl = process.env.E2E_DATABASE_URL ?? DEFAULT_DB_URL

if (!databaseUrl.includes('kobo_e2e_flow_audit')) {
  console.error(`[AUDIT GUARD] Refusing to start with non-isolated DATABASE_URL: ${databaseUrl}`)
  process.exit(2)
}

const isProtectedDatabase =
  databaseUrl.includes(':5434/')
  || databaseUrl.endsWith('/kobo')
  || databaseUrl.endsWith('/kobo_e2e')

if (isProtectedDatabase) {
  console.error(`[AUDIT GUARD] Refusing to touch protected database: ${databaseUrl}`)
  process.exit(2)
}

const env = {
  ...process.env,
  NODE_ENV: 'production',
  ALLOW_FAKE_STORAGE: '1',
  PORT: port,
  BETTER_AUTH_URL: `http://127.0.0.1:${port}`,
  ALLOW_INSECURE_AUTH_URL: '1',
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? DEFAULT_AUTH_SECRET,
  PAYMENT_PROVIDER: 'mock',
  ALLOW_MOCK_PAYMENTS: '1',
  PAYMENT_RETURN_ORIGIN: '',
  ALLOW_E2E_HOOKS: '1',
  DEMO_ISOLATION: process.env.AUDIT_DEMO_ISOLATION ?? '1',
  DATABASE_URL: databaseUrl,
  RESEND_API_KEY: '',
  ALLOW_CONSOLE_EMAIL: '1',
  GEOCODER: 'off',
  REQUIRE_PROFILE_CONSENTS: process.env.AUDIT_REQUIRE_CONSENTS ?? '1',
  REQUIRE_STUDENT_VERIFICATION: process.env.AUDIT_REQUIRE_STUDENT ?? '1',
  KTM_AUTO_REVIEW_SECONDS: '',
  OWNER_AUTO_REVIEW_SECONDS: '',
}

const tsxCliPath = fileURLToPath(
  new URL('../../../node_modules/tsx/dist/cli.mjs', import.meta.url),
)
const prismaCliPath = fileURLToPath(
  new URL('../../../node_modules/prisma/build/index.js', import.meta.url),
)

function runCommand(command, args) {
  const result = spawnSync(command, args, { cwd: backendDir, env, stdio: 'inherit' })

  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

runCommand(process.execPath, [prismaCliPath, 'migrate', 'deploy'])

if (process.env.AUDIT_SKIP_SEED !== '1') {
  runCommand(process.execPath, [tsxCliPath, 'src/db/seedCli.ts'])
}

const child = spawn(process.execPath, ['src/index.ts'], {
  cwd: backendDir,
  env,
  stdio: 'inherit',
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal)
  })
}

child.on('exit', (code) => {
  process.exit(code ?? 0)
})
