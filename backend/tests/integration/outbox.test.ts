import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { renderEmail } from '../../src/emailTemplates.ts'
import {
  consoleTransport,
  drainOutbox,
  enqueueEmail,
  resendTransport,
  transportFromEnv,
} from '../../src/outbox.ts'
import type { EmailMessage, EmailTransport } from '../../src/outbox.ts'
import { prisma } from '../helpers.ts'

beforeEach(() => resetDb(prisma))

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value == null) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

const EMAIL_PAYLOAD = {
  name: 'Sari',
  url: 'https://kobo.test/api/auth/verify-email?token=abc',
}

const queueEmail = (to = 'sari@example.com') =>
  enqueueEmail(prisma, { to, template: 'reset-password', payload: EMAIL_PAYLOAD })

const createRecorder = () => {
  const sent: EmailMessage[] = []
  const transport: EmailTransport = {
    send: async (message) => {
      sent.push(message)
    },
  }

  return { sent, transport }
}

const delayMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('drainOutbox', () => {
  it('sends a pending row once and marks it SENT', async () => {
    await queueEmail()
    const { sent, transport } = createRecorder()

    const firstDrain = await drainOutbox(prisma, transport)
    const row = await prisma.emailOutbox.findFirstOrThrow()
    const secondDrain = await drainOutbox(prisma, transport)

    expect(firstDrain).toEqual({ claimed: 1, sent: 1, failed: 0 })
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('sari@example.com')
    expect(sent[0].subject).toMatch(/KoBo/)
    expect(sent[0].text).toContain(EMAIL_PAYLOAD.url)
    expect(sent[0].html).toContain(EMAIL_PAYLOAD.url)
    expect(row.status).toBe('SENT')
    expect(row.sentAt).not.toBeNull()
    expect(row.attempts).toBe(1)
    expect(secondDrain).toEqual({ claimed: 0, sent: 0, failed: 0 })
    expect(sent).toHaveLength(1)
  })

  it('claims a row exactly once when two drains race', async () => {
    await queueEmail()
    let sends = 0
    const slow: EmailTransport = {
      send: async () => {
        sends++
        await delayMs(150)
      },
    }

    const results = await Promise.all([drainOutbox(prisma, slow), drainOutbox(prisma, slow)])
    const claimedCounts = results.map((result) => result.claimed)

    expect(sends).toBe(1)
    expect(claimedCounts.sort()).toEqual([0, 1])
    expect((await prisma.emailOutbox.findFirstOrThrow()).status).toBe('SENT')
  })

  it('never sends a row twice when several drains split a larger batch', async () => {
    for (let i = 0; i < 10; i++) {
      await queueEmail(`u${i}@example.com`)
    }

    const seen: string[] = []
    const transport: EmailTransport = {
      send: async (message) => {
        await delayMs(20)
        seen.push(message.to)
      },
    }

    await Promise.all([1, 2, 3].map(() => drainOutbox(prisma, transport, { batchSize: 4 })))
    await drainOutbox(prisma, transport, { batchSize: 10 })

    expect(seen).toHaveLength(10)
    expect(new Set(seen).size).toBe(10)
  })

  it('backs off after a failure and retries once nextAttemptAt passes', async () => {
    await queueEmail()
    const failing: EmailTransport = { send: async () => Promise.reject(new Error('smtp down')) }

    expect(await drainOutbox(prisma, failing)).toEqual({ claimed: 1, sent: 0, failed: 1 })
    const failedRow = await prisma.emailOutbox.findFirstOrThrow()
    expect(failedRow.status).toBe('PENDING')
    expect(failedRow.attempts).toBe(1)
    expect(failedRow.nextAttemptAt.getTime()).toBeGreaterThan(Date.now())

    const { sent, transport } = createRecorder()
    expect((await drainOutbox(prisma, transport)).claimed).toBe(0)

    await prisma.emailOutbox.update({
      where: { id: failedRow.id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    })

    expect(await drainOutbox(prisma, transport)).toEqual({ claimed: 1, sent: 1, failed: 0 })
    expect(sent).toHaveLength(1)
    const retriedRow = await prisma.emailOutbox.findFirstOrThrow()
    expect(retriedRow.status).toBe('SENT')
    expect(retriedRow.attempts).toBe(2)
  })

  it('gives up with status FAILED after the attempt limit', async () => {
    await queueEmail()
    const failing: EmailTransport = { send: async () => Promise.reject(new Error('nope')) }

    for (let i = 0; i < 5; i++) {
      await prisma.emailOutbox.updateMany({
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      })
      await drainOutbox(prisma, failing)
    }

    const row = await prisma.emailOutbox.findFirstOrThrow()
    expect(row.status).toBe('FAILED')
    expect(row.attempts).toBe(5)

    await prisma.emailOutbox.updateMany({ data: { nextAttemptAt: new Date(Date.now() - 1000) } })
    expect((await drainOutbox(prisma, failing)).claimed).toBe(0)
  })

  it('marks an unknown template FAILED instead of retrying forever', async () => {
    await prisma.emailOutbox.create({
      data: { to: 'a@example.com', template: 'nope', payload: {} },
    })
    const { sent, transport } = createRecorder()

    await drainOutbox(prisma, transport)

    expect(sent).toHaveLength(0)
    expect((await prisma.emailOutbox.findFirstOrThrow()).status).toBe('FAILED')
  })
})

describe('templates', () => {
  it.each(['reset-password'])(
    '%s is a full Indonesian document with title, preheader, plain URL and a text part',
    (template) => {
      const rendered = requireValue(
        renderEmail(template, EMAIL_PAYLOAD),
        `rendered ${template} email`,
      )

      expect(rendered.html).toMatch(/^<!doctype html><html lang="id"><head>/)
      expect(rendered.html).toContain(`<title>${rendered.subject}</title>`)
      expect(rendered.html).toMatch(/<div style="display:none[^"]*">[^<]{10,}<\/div>/)
      expect(rendered.html.split(EMAIL_PAYLOAD.url.replace(/&/g, '&amp;')).length - 1).toBe(2)
      expect(rendered.text).toContain(EMAIL_PAYLOAD.url)
      expect(rendered.text).not.toContain('<')
    },
  )
})

describe('code-only templates', () => {
  it.each(['verify-email', 'campus-email'])(
    '%s shows the 6-digit code and contains no link at all',
    (template) => {
      const rendered = requireValue(
        renderEmail(template, { name: 'Sari', code: '123456' }),
        `rendered ${template} email`,
      )

      expect(rendered.html).toMatch(/^<!doctype html><html lang="id"><head>/)
      expect(rendered.text).toContain('123456')
      expect(rendered.text).not.toMatch(/https?:|www\./i)
      expect(rendered.html).not.toMatch(/https?:|href=|www\./i)
      expect(renderEmail(template, { name: 'Sari', code: 'abc' })).toBeNull()
    },
  )

  it('verify-email reads: Kode verifikasi KoBo Anda: 123456 ... 10 menit ... Jangan bagikan', () => {
    const rendered = requireValue(
      renderEmail('verify-email', { name: 'Sari', code: '123456' }),
      'rendered verify-email',
    )

    expect(rendered.text).toContain('Kode verifikasi KoBo Anda: 123456')
    expect(rendered.text).toContain('10 menit')
    expect(rendered.text).toContain('Jangan bagikan kode ini')
  })
})

describe('transports', () => {
  it('resend: posts the message to the Resend HTTP API with a bearer key', async () => {
    const fetchMock = vi.fn(async () => new Response('{"id":"1"}', { status: 200 }))
    const transport = resendTransport({
      apiKey: 're_key',
      from: 'KoBo <halo@kobo.test>',
      fetch: fetchMock as unknown as typeof fetch,
    })

    await transport.send({ to: 'a@example.com', subject: 'Halo', html: '<p>hi</p>', text: 'hi' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]

    expect(url).toBe('https://api.resend.com/emails')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer re_key')
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'KoBo <halo@kobo.test>',
      to: ['a@example.com'],
      subject: 'Halo',
      html: '<p>hi</p>',
      text: 'hi',
    })
  })

  it('resend: sends reply_to only when configured', async () => {
    const fetchMock = vi.fn(async () => new Response('{"id":"1"}', { status: 200 }))
    const transport = resendTransport({
      apiKey: 'k',
      from: 'KoBo <halo@kobo.test>',
      replyTo: 'tim@kobo.test',
      fetch: fetchMock as unknown as typeof fetch,
    })

    await transport.send({ to: 'a@example.com', subject: 'Halo', html: '<p>hi</p>', text: 'hi' })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]

    expect(JSON.parse(init.body as string)).toMatchObject({ reply_to: 'tim@kobo.test', text: 'hi' })
  })

  it('resend: a non-2xx response is a failure, so the row retries', async () => {
    const transport = resendTransport({
      apiKey: 'k',
      from: 'f',
      fetch: (async () =>
        new Response('{"message":"bad"}', { status: 422 })) as unknown as typeof fetch,
    })

    await expect(
      transport.send({ to: 'a@example.com', subject: 's', html: 'h', text: 't' }),
    ).rejects.toThrow(/422/)
    await expect(
      transport.send({ to: 'a@example.com', subject: 's', html: 'h', text: 't' }),
    ).rejects.toMatchObject({ status: 422, body: '{"message":"bad"}' })
  })

  it('resend: a 403 (test sender, foreign recipient) retries with backoff, then ends FAILED with a clear log', async () => {
    await queueEmail('mahasiswa@binus.ac.id')
    const body = JSON.stringify({
      statusCode: 403,
      name: 'validation_error',
      message: 'You can only send testing emails to your own email address',
    })
    const transport = resendTransport({
      apiKey: 'k',
      from: 'KoBo <onboarding@resend.dev>',
      fetch: (async () => new Response(body, { status: 403 })) as unknown as typeof fetch,
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      for (let i = 1; i <= 5; i++) {
        await prisma.emailOutbox.updateMany({
          data: { nextAttemptAt: new Date(Date.now() - 1000) },
        })
        expect(await drainOutbox(prisma, transport)).toEqual({ claimed: 1, sent: 0, failed: 1 })
        const row = await prisma.emailOutbox.findFirstOrThrow()
        expect(row.attempts).toBe(i)
        expect(row.status).toBe(i < 5 ? 'PENDING' : 'FAILED')
      }

      const row = await prisma.emailOutbox.findFirstOrThrow()
      const lastCall = requireValue(errors.mock.calls.at(-1), 'last console error call')
      const last = lastCall.join(' ')

      expect(last).toContain(row.id)
      expect(last).toContain('*@binus.ac.id')
      expect(last).not.toContain('mahasiswa@')
      expect(last).toContain('403')
      expect(last).toContain('only send testing emails')
      expect(last).toContain('FAILED')
    } finally {
      errors.mockRestore()
    }
  })

  it('transportFromEnv: console without a key, throws without EMAIL_FROM, Resend otherwise', async () => {
    const warnings: string[] = []
    const warn = (line: string) => {
      warnings.push(line)
    }
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    try {
      await transportFromEnv({}, warn).send({
        to: 'a@example.com',
        subject: 's',
        html: 'h',
        text: 'link',
      })
      expect(log).toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }

    expect(warnings).toEqual([])
    expect(() => transportFromEnv({ RESEND_API_KEY: 're_x' }, warn)).toThrow(/EMAIL_FROM/)
    expect(
      transportFromEnv(
        { RESEND_API_KEY: 're_x', EMAIL_FROM: 'KoBo <halo@kobo.id>', NODE_ENV: 'production' },
        warn,
      ),
    ).toBeTruthy()
    expect(warnings).toEqual([])
  })

  it('transportFromEnv: warns in production about the resend.dev test sender and a missing key', () => {
    const warnings: string[] = []
    const warn = (line: string) => {
      warnings.push(line)
    }

    transportFromEnv(
      {
        RESEND_API_KEY: 're_x',
        EMAIL_FROM: 'KoBo <onboarding@resend.dev>',
        NODE_ENV: 'production',
      },
      warn,
    )

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/onboarding@resend\.dev.*test sender/)
    expect(warnings[0]).not.toContain('re_x')

    transportFromEnv({ RESEND_API_KEY: 're_x', EMAIL_FROM: 'onboarding@resend.dev' }, warn)
    expect(warnings).toHaveLength(1)
    expect(() => transportFromEnv({ NODE_ENV: 'production' }, warn)).toThrow(/RESEND_API_KEY/)

    transportFromEnv({ NODE_ENV: 'production', ALLOW_CONSOLE_EMAIL: '1' }, warn)
    expect(warnings[1]).toMatch(/RESEND_API_KEY/)
  })

  it('console: logs the link instead of sending', async () => {
    const lines: string[] = []
    const transport = consoleTransport((line) => lines.push(line))

    await transport.send({
      to: 'a@example.com',
      subject: 'Halo',
      html: '',
      text: 'Buka https://kobo.test/x',
    })

    expect(lines.join('\n')).toContain('https://kobo.test/x')
    expect(lines.join('\n')).toContain('a@example.com')
  })
})
