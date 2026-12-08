import '../src/env.ts'

import { renderEmail } from '../src/emailTemplates.ts'
import { isResendTestSender, ResendError, resendTransport } from '../src/outbox.ts'

const DOMAINS_TIMEOUT_MS = 15_000
const DOMAINS_ERROR_BODY_LENGTH = 300

interface ResendDomain {
  name: string
  status: string
}

const recipient = process.argv[2]?.trim()
if (!recipient || !recipient.includes('@')) {
  console.error('Usage: npm run email:smoke -w backend -- <recipient@example.com>')
  console.error('Refusing to run without a recipient: this sends one real email through Resend.')
  process.exit(2)
}

const apiKey = process.env.RESEND_API_KEY?.trim()
const from = process.env.EMAIL_FROM?.trim()
const baseURL = (process.env.BETTER_AUTH_URL ?? '').trim().replace(/\/+$/, '')
const missing = [
  !apiKey && 'RESEND_API_KEY',
  !from && 'EMAIL_FROM',
  !baseURL && 'BETTER_AUTH_URL',
].filter(Boolean)
if (!apiKey || !from || !baseURL) {
  console.error(`Missing ${missing.join(', ')} (set them in the environment or backend/.env).`)
  process.exit(2)
}

console.log(`From:            ${from}`)
console.log(`To:              ${recipient}`)
console.log(`BETTER_AUTH_URL: ${baseURL}`)
const hasHttpsOrigin = /^https:\/\//.test(baseURL)
const isLocalOrigin = /\/\/(localhost|127\.0\.0\.1)\b/.test(baseURL)
const isPublicHttps = hasHttpsOrigin && !isLocalOrigin
if (!isPublicHttps) {
  console.warn(
    'WARNING: BETTER_AUTH_URL is not a public https origin; links in real emails would not open for users.',
  )
}

async function checkDomains(resendApiKey: string, senderAddress: string): Promise<void> {
  const fromDomain = /@([^>\s]+)>?\s*$/.exec(senderAddress)?.[1]?.toLowerCase()
  try {
    const response = await fetch('https://api.resend.com/domains', {
      headers: { Authorization: `Bearer ${resendApiKey}` },
      signal: AbortSignal.timeout(DOMAINS_TIMEOUT_MS),
    })
    if (response.status === 401 || response.status === 403) {
      console.log(
        `\nDomains: this API key cannot list domains (${response.status}); skipping the domain check.`,
      )
      return
    }
    if (!response.ok) {
      const body = (await response.text()).slice(0, DOMAINS_ERROR_BODY_LENGTH)
      console.log(`\nDomains: Resend responded ${response.status}: ${body}`)
      return
    }

    const { data = [] } = (await response.json()) as { data?: ResendDomain[] }
    console.log('\nDomains:')
    if (data.length === 0) {
      console.log('  (none)')
    }
    for (const domain of data) {
      console.log(`  ${domain.name}  ${domain.status}`)
    }
    const verifiedDomains = data.filter((domain) => domain.status === 'verified')
    const verifiedNames = verifiedDomains.map((domain) => domain.name.toLowerCase())
    if (fromDomain && !verifiedNames.includes(fromDomain)) {
      console.warn(
        `WARNING: EMAIL_FROM's domain "${fromDomain}" is not a verified domain on this account.`,
      )
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.log(`\nDomains: request failed (${message}); continuing.`)
  }
}

await checkDomains(apiKey, from)
if (isResendTestSender(from)) {
  console.warn(
    "WARNING: onboarding@resend.dev is Resend's test sender: it only delivers to the account owner and lands in spam.",
  )
}

const rendered = renderEmail('verify-email', {
  name: 'Penguji KoBo',
  code: '123456',
})
if (!rendered) {
  throw new Error('Failed to render verify-email template')
}

let responseBody = ''
const recordingFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init)
  responseBody = await response.clone().text()
  return response
}
const transport = resendTransport({
  apiKey,
  from,
  replyTo: process.env.EMAIL_REPLY_TO?.trim() || undefined,
  fetch: recordingFetch,
})
try {
  await transport.send({ to: recipient, ...rendered })
  const id = (JSON.parse(responseBody || '{}') as { id?: string }).id
  console.log(
    `\nSent. Resend id: ${id ?? '(none in response)'}  (check Resend -> Emails for delivery status)`,
  )
} catch (error) {
  if (error instanceof ResendError) {
    console.error(`\nSend failed: status ${error.status}\n${error.body}`)
  } else {
    console.error(`\nSend failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  process.exit(1)
}
