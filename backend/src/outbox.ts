import type { PrismaClient } from './db/client.ts'
import { renderEmail } from './emailTemplates.ts'
import { heartbeatJob } from './health.ts'
import { startPeriodic, type StopWorker } from './worker.ts'

export interface EmailMessage {
  to: string
  subject: string
  html: string
  text: string
  idempotencyKey?: string
}

export interface EmailTransport {
  send(message: EmailMessage): Promise<void>
}

export const MAX_ATTEMPTS = 5

const LEASE_SECONDS = 150
const DEFAULT_BATCH_SIZE = 8
const BACKOFF_BASE_SECONDS = 30
const BACKOFF_CAP_SECONDS = 3600
const MS_PER_SECOND = 1_000
const RESEND_TIMEOUT_MS = 15_000
const MAX_ERROR_BODY_LENGTH = 500
const DEFAULT_WORKER_INTERVAL_MS = 15_000

export const backoffSeconds = (attempts: number) =>
  Math.min(BACKOFF_CAP_SECONDS, BACKOFF_BASE_SECONDS * 2 ** Math.max(0, attempts - 1))

export function enqueueEmail(
  db: Pick<PrismaClient, 'emailOutbox'>,
  email: { to: string; template: string; payload: Record<string, string | number> },
) {
  return db.emailOutbox.create({
    data: { to: email.to, template: email.template, payload: email.payload },
  })
}

interface ClaimedRow {
  id: string
  to: string
  template: string
  payload: unknown
  attempts: number
}

export interface DrainResult {
  claimed: number
  sent: number
  failed: number
}

export async function drainOutbox(
  prisma: PrismaClient,
  transport: EmailTransport,
  options: { batchSize?: number } = {},
): Promise<DrainResult> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const rows = await prisma.$queryRaw<ClaimedRow[]>`
    UPDATE "EmailOutbox"
    SET attempts = attempts + 1,
        "nextAttemptAt" = now() + (${LEASE_SECONDS}::int * interval '1 second')
    WHERE id IN (
      SELECT id FROM "EmailOutbox"
      WHERE status = 'PENDING'::"OutboxStatus" AND "nextAttemptAt" <= now()
      ORDER BY "nextAttemptAt", id
      LIMIT ${batchSize}::int
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, "to", template, payload, attempts`

  const result: DrainResult = { claimed: rows.length, sent: 0, failed: 0 }

  for (const row of rows) {
    const rendered = renderEmail(row.template, row.payload)
    if (!rendered) {
      await prisma.emailOutbox.update({ where: { id: row.id }, data: { status: 'FAILED' } })
      console.error(`[outbox] ${row.id}: unknown template or bad payload "${row.template}"`)
      result.failed++
      continue
    }

    try {
      await transport.send({ to: row.to, ...rendered, idempotencyKey: row.id })
      await prisma.emailOutbox.updateMany({
        where: { id: row.id, status: 'PENDING' },
        data: { status: 'SENT', sentAt: new Date() },
      })
      result.sent++
    } catch (error) {
      result.failed++
      const shouldGiveUp = row.attempts >= MAX_ATTEMPTS
      const domain = row.to.split('@')[1] ?? '?'
      const giveUpSuffix = shouldGiveUp ? ', giving up: status FAILED' : ''
      const errorMessage = error instanceof Error ? error.message : error
      console.error(
        `[outbox] ${row.id}: ${row.template} to *@${domain} failed (attempt ${row.attempts}/${MAX_ATTEMPTS})${giveUpSuffix}:`,
        errorMessage,
      )
      const nextAttemptAt = new Date(Date.now() + backoffSeconds(row.attempts) * MS_PER_SECOND)
      await prisma.emailOutbox.updateMany({
        where: { id: row.id, status: 'PENDING' },
        data: shouldGiveUp ? { status: 'FAILED' } : { nextAttemptAt },
      })
    }
  }

  return result
}

export function resendTransport(options: {
  apiKey: string
  from: string
  replyTo?: string
  fetch?: typeof fetch
}): EmailTransport {
  const fetchFn = options.fetch ?? fetch

  return {
    async send(message) {
      const response = await fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          'Content-Type': 'application/json',
          ...(message.idempotencyKey ? { 'Idempotency-Key': message.idempotencyKey } : {}),
        },
        body: JSON.stringify({
          from: options.from,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          text: message.text,
          ...(options.replyTo ? { reply_to: options.replyTo } : {}),
        }),
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
      })
      if (!response.ok) {
        const body = (await response.text()).slice(0, MAX_ERROR_BODY_LENGTH)
        throw new ResendError(response.status, body)
      }
    },
  }
}

export class ResendError extends Error {
  readonly status: number
  readonly body: string

  constructor(status: number, body: string) {
    super(`Resend responded ${status}: ${body}`)
    this.name = 'ResendError'
    this.status = status
    this.body = body
  }
}

export function consoleTransport(log: (line: string) => void = console.log): EmailTransport {
  return {
    async send(message) {
      log(`[email] to=${message.to} subject="${message.subject}"\n${message.text}\n`)
    },
  }
}

export const isResendTestSender = (from: string) => /@resend\.dev>?\s*$/i.test(from.trim())

export function transportFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  warn: (line: string) => void = console.warn,
): EmailTransport {
  if (!env.RESEND_API_KEY) {
    if (env.NODE_ENV === 'production') {
      if (env.ALLOW_CONSOLE_EMAIL !== '1') {
        throw new Error(
          '[email] RESEND_API_KEY is not set in production: verification and reset links would only be printed to the log. Set RESEND_API_KEY and EMAIL_FROM (ALLOW_CONSOLE_EMAIL=1 is for e2e and demo only).',
        )
      }
      warn(
        '[email] RESEND_API_KEY is not set (ALLOW_CONSOLE_EMAIL=1): emails are only printed to the log, nobody receives them.',
      )
    }
    return consoleTransport()
  }

  if (!env.EMAIL_FROM) {
    throw new Error('EMAIL_FROM is required when RESEND_API_KEY is set')
  }

  if (env.NODE_ENV === 'production' && isResendTestSender(env.EMAIL_FROM)) {
    warn(
      `[email] EMAIL_FROM="${env.EMAIL_FROM}" is Resend's shared test sender. It delivers only to the Resend account owner ` +
        '(everyone else gets 403 and the outbox row ends FAILED) and lands in spam. Verify your own domain in Resend and use an address on it.',
    )
  }

  return resendTransport({
    apiKey: env.RESEND_API_KEY,
    from: env.EMAIL_FROM,
    replyTo: env.EMAIL_REPLY_TO?.trim() || undefined,
  })
}

export function startOutboxWorker(
  prisma: PrismaClient,
  transport: EmailTransport,
  intervalMs = DEFAULT_WORKER_INTERVAL_MS,
): StopWorker {
  const job = heartbeatJob('outbox', intervalMs, () => drainOutbox(prisma, transport))
  return startPeriodic('outbox', intervalMs, job)
}
