import { createHash, timingSafeEqual } from 'node:crypto'

import { z } from 'zod'

import type { PrismaClient } from '../db/client.ts'
import type { Prisma } from '../generated/prisma/client.ts'
import type { NormalizedPaymentEvent } from './provider.ts'
import { applyPaymentEvent, type SettlementOutcome } from './settlement.ts'

export const MAX_WEBHOOK_BYTES = 64 * 1024

const MAX_SESSION_REFERENCE_LENGTH = 64
const MAX_REFUND_REFERENCE_LENGTH = 255
const KNOWN_WEBHOOK_EVENTS = [
  'payment_session.completed',
  'payment_session.expired',
  'refund.succeeded',
  'refund.failed',
]
const APPLIED_OUTCOMES = new Set<SettlementOutcome>([
  'SETTLED',
  'EXPIRED',
  'REFUND_QUEUED',
  'REFUNDED',
  'REFUND_FAILED',
])

export interface XenditWebhookConfig {
  callbackToken: string
  businessId: string
}

export type ParsedWebhook =
  | {
      kind: 'KNOWN'
      event: NormalizedPaymentEvent
      eventType: string
      resourceId: string
      updated: string
      metadata: Prisma.InputJsonObject
    }
  | { kind: 'UNKNOWN'; eventType: string }
  | { kind: 'REJECTED'; eventType: string; resourceId: string; reason: string }
  | { kind: 'MALFORMED' }

export interface WebhookResponse {
  status: 200 | 400 | 401 | 413 | 500
  body: { ok: boolean; result?: string; error?: string }
}

const isoDateSchema = z.string().refine((value) => !Number.isNaN(Date.parse(value)))

const envelopeSchema = z.object({
  event: z.string().min(1),
  business_id: z.string().min(1).optional(),
  created: isoDateSchema.optional(),
  data: z.record(z.string(), z.unknown()),
})

const sessionDataSchema = z.object({
  payment_session_id: z.string().min(1),
  reference_id: z.string().min(1).max(MAX_SESSION_REFERENCE_LENGTH),
  amount: z.number().int().nonnegative().optional(),
  currency: z.string().min(1).optional(),
  status: z.string().optional(),
  updated: isoDateSchema.optional(),
  business_id: z.string().min(1).optional(),
  payment_request_id: z.string().min(1).nullish(),
  latest_payment_request_id: z.string().min(1).nullish(),
  payment_id: z.string().min(1).nullish(),
})

const refundDataSchema = z.object({
  id: z.string().min(1),
  reference_id: z.string().min(1).max(MAX_REFUND_REFERENCE_LENGTH),
  payment_request_id: z.string().min(1),
  amount: z.number().int().nonnegative(),
  currency: z.string().min(1),
  status: z.string().optional(),
  failure_code: z.string().nullish(),
  updated: isoDateSchema.optional(),
  business_id: z.string().min(1).optional(),
})

const hashSha256 = (value: string) => createHash('sha256').update(value).digest('hex')

export function tokenMatches(given: string | null | undefined, expected: string): boolean {
  if (!given || !expected) {
    return false
  }

  return timingSafeEqual(
    Buffer.from(hashSha256(given), 'hex'),
    Buffer.from(hashSha256(expected), 'hex'),
  )
}

export function fingerprint(
  eventType: string,
  resourceId: string,
  updated: string,
  extra: Record<string, unknown> = {},
): string {
  const details = JSON.stringify([
    extra.status ?? null,
    extra.amount ?? null,
    extra.paymentRequestId ?? null,
    extra.paymentId ?? null,
  ])
  return hashSha256(`xendit:${eventType}:${resourceId}:${updated}:${details}`)
}

function parseSessionWebhook(
  eventType: string,
  envelope: z.infer<typeof envelopeSchema>,
  now: Date,
): ParsedWebhook {
  const parsed = sessionDataSchema.safeParse(envelope.data)
  const businessId = parsed.success ? (envelope.business_id ?? parsed.data.business_id) : undefined
  if (!parsed.success || !businessId) {
    return { kind: 'MALFORMED' }
  }

  const session = parsed.data
  const resourceId = session.payment_session_id
  if (session.currency !== undefined && session.currency !== 'IDR') {
    return { kind: 'REJECTED', eventType, resourceId, reason: 'CURRENCY_MISMATCH' }
  }

  const requestId = session.payment_request_id ?? session.latest_payment_request_id
  const rawUpdated = session.updated ?? envelope.created ?? null
  const updated = rawUpdated ?? 'no-ts'
  const baseEvent = {
    referenceId: session.reference_id,
    providerBusinessId: businessId,
    amount: session.amount ?? 0,
    currency: 'IDR' as const,
    occurredAt: rawUpdated ? new Date(rawUpdated) : now,
  }
  const metadata: Prisma.InputJsonObject = {
    sessionId: session.payment_session_id,
    paymentRequestId: requestId ?? null,
    amount: session.amount ?? null,
    currency: session.currency ?? null,
    businessId,
    providerStatus: session.status ?? null,
    providerUpdatedAt: rawUpdated,
  }

  if (eventType === 'payment_session.expired') {
    return {
      kind: 'KNOWN',
      eventType,
      resourceId,
      updated,
      metadata,
      event: {
        ...baseEvent,
        kind: 'SESSION_EXPIRED',
        providerSessionId: session.payment_session_id,
      },
    }
  }

  if (session.amount === undefined || session.currency === undefined) {
    return { kind: 'REJECTED', eventType, resourceId, reason: 'MISSING_AMOUNT' }
  }

  if (!requestId || !session.payment_id) {
    return { kind: 'REJECTED', eventType, resourceId, reason: 'MISSING_PAYMENT_IDS' }
  }

  return {
    kind: 'KNOWN',
    eventType,
    resourceId,
    updated,
    metadata,
    event: {
      ...baseEvent,
      kind: 'SESSION_COMPLETED',
      providerSessionId: session.payment_session_id,
      providerPaymentRequestId: requestId,
      providerPaymentId: session.payment_id,
    },
  }
}

function parseRefundWebhook(
  eventType: string,
  envelope: z.infer<typeof envelopeSchema>,
  now: Date,
): ParsedWebhook {
  const parsed = refundDataSchema.safeParse(envelope.data)
  const businessId = parsed.success ? (envelope.business_id ?? parsed.data.business_id) : undefined
  if (!parsed.success || !businessId || parsed.data.currency !== 'IDR') {
    return { kind: 'MALFORMED' }
  }

  const refund = parsed.data
  const rawUpdated = refund.updated ?? envelope.created ?? null
  const updated = rawUpdated ?? 'no-ts'
  const baseEvent = {
    referenceId: refund.reference_id,
    providerBusinessId: businessId,
    amount: refund.amount,
    currency: 'IDR' as const,
    occurredAt: rawUpdated ? new Date(rawUpdated) : now,
    providerRefundId: refund.id,
    providerPaymentRequestId: refund.payment_request_id,
  }
  const metadata: Prisma.InputJsonObject = {
    refundId: refund.id,
    paymentRequestId: refund.payment_request_id,
    amount: refund.amount,
    currency: refund.currency,
    businessId,
    providerStatus: refund.status ?? null,
    providerUpdatedAt: rawUpdated,
    failureCode: refund.failure_code ?? null,
  }
  const event: NormalizedPaymentEvent =
    eventType === 'refund.succeeded'
      ? { ...baseEvent, kind: 'REFUND_SUCCEEDED' }
      : { ...baseEvent, kind: 'REFUND_FAILED', failureCode: refund.failure_code ?? null }

  return { kind: 'KNOWN', eventType, resourceId: refund.id, updated, metadata, event }
}

export function parseXenditWebhook(json: unknown, now = new Date()): ParsedWebhook {
  const parsedEnvelope = envelopeSchema.safeParse(json)
  if (!parsedEnvelope.success) {
    return { kind: 'MALFORMED' }
  }

  const { event: eventType } = parsedEnvelope.data
  if (!KNOWN_WEBHOOK_EVENTS.includes(eventType)) {
    return { kind: 'UNKNOWN', eventType }
  }

  if (eventType.startsWith('payment_session.')) {
    return parseSessionWebhook(eventType, parsedEnvelope.data, now)
  }

  return parseRefundWebhook(eventType, parsedEnvelope.data, now)
}

function mapSettlementResult(outcome: SettlementOutcome): 'REJECTED' | 'APPLIED' | 'IGNORED' {
  if (outcome === 'REJECTED') {
    return 'REJECTED'
  }

  if (APPLIED_OUTCOMES.has(outcome)) {
    return 'APPLIED'
  }

  return 'IGNORED'
}

export async function handleXenditWebhook(
  prisma: PrismaClient,
  config: XenditWebhookConfig,
  input: { rawBody: string; token: string | null | undefined },
  now = new Date(),
): Promise<WebhookResponse> {
  if (!tokenMatches(input.token, config.callbackToken)) {
    return { status: 401, body: { ok: false, error: 'Token tidak valid.' } }
  }

  if (Buffer.byteLength(input.rawBody) > MAX_WEBHOOK_BYTES) {
    return { status: 413, body: { ok: false, error: 'Body terlalu besar.' } }
  }

  let json: unknown
  try {
    json = JSON.parse(input.rawBody)
  } catch {
    return { status: 400, body: { ok: false, error: 'Body bukan JSON.' } }
  }

  const parsed = parseXenditWebhook(json, now)
  if (parsed.kind === 'MALFORMED') {
    return { status: 400, body: { ok: false, error: 'Body tidak valid.' } }
  }

  if (parsed.kind === 'REJECTED') {
    const bodyHash = hashSha256(input.rawBody)
    const eventFingerprint = hashSha256(
      `xendit:${parsed.eventType}:${parsed.resourceId}:${bodyHash}`,
    )
    return recordAuditEvent(
      prisma,
      {
        eventType: parsed.eventType,
        resourceId: parsed.resourceId,
        eventFingerprint,
        result: 'REJECTED',
        reason: parsed.reason,
      },
      now,
    )
  }

  if (parsed.kind === 'UNKNOWN') {
    const bodyHash = hashSha256(input.rawBody)
    const eventFingerprint = hashSha256(`xendit:${parsed.eventType}:${bodyHash}`)
    return recordAuditEvent(
      prisma,
      {
        eventType: parsed.eventType,
        resourceId: 'unknown',
        eventFingerprint,
        result: 'IGNORED',
        reason: 'UNKNOWN_EVENT',
      },
      now,
    )
  }

  const eventFingerprint = fingerprint(parsed.eventType, parsed.resourceId, parsed.updated, {
    status: parsed.metadata.providerStatus,
    amount: parsed.metadata.amount,
    paymentRequestId: parsed.metadata.paymentRequestId,
    paymentId: 'providerPaymentId' in parsed.event ? parsed.event.providerPaymentId : null,
  })

  try {
    const result = await prisma.$transaction(async (tx) => {
      const { count } = await tx.paymentWebhookEvent.createMany({
        data: [
          {
            provider: 'XENDIT',
            fingerprint: eventFingerprint,
            eventType: parsed.eventType,
            externalResourceId: parsed.resourceId,
          },
        ],
        skipDuplicates: true,
      })
      if (!count) {
        return 'DUPLICATE_DELIVERY'
      }

      const settlement = await applyPaymentEvent(
        tx,
        { provider: 'XENDIT', expectedBusinessId: config.businessId, now },
        parsed.event,
      )
      await tx.paymentWebhookEvent.update({
        where: { fingerprint: eventFingerprint },
        data: {
          result: mapSettlementResult(settlement.outcome),
          reason: settlement.reason ?? settlement.outcome,
          paymentId: settlement.paymentId,
          metadata: parsed.metadata,
          processedAt: now,
        },
      })

      return settlement.outcome
    })
    return { status: 200, body: { ok: true, result } }
  } catch (error) {
    console.error('[payments] xendit webhook failed', {
      eventType: parsed.eventType,
      code: (error as { code?: string })?.code ?? 'UNKNOWN',
    })
    return { status: 500, body: { ok: false, error: 'Gagal memproses callback.' } }
  }
}

async function recordAuditEvent(
  prisma: PrismaClient,
  row: {
    eventType: string
    resourceId: string
    eventFingerprint: string
    result: 'IGNORED' | 'REJECTED'
    reason: string
  },
  now: Date,
): Promise<WebhookResponse> {
  try {
    await prisma.paymentWebhookEvent.createMany({
      data: [
        {
          provider: 'XENDIT',
          fingerprint: row.eventFingerprint,
          eventType: row.eventType,
          externalResourceId: row.resourceId,
          result: row.result,
          reason: row.reason,
          processedAt: now,
        },
      ],
      skipDuplicates: true,
    })
    return { status: 200, body: { ok: true, result: row.result } }
  } catch {
    return { status: 500, body: { ok: false, error: 'Gagal memproses callback.' } }
  }
}
