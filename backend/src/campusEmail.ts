import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import { resolveMx } from 'node:dns/promises'

export const CAMPUS_CHALLENGE_TTL_SECONDS = 10 * 60
export const CAMPUS_CODE_MAX_ATTEMPTS = 5

const CAMPUS_CODE_LENGTH = 6
const MX_TIMEOUT_MS = 3000

const keyFor = (secret: string, purpose: string) =>
  createHmac('sha256', secret).update(purpose).digest()

export const generateCampusCode = () =>
  String(randomInt(0, 10 ** CAMPUS_CODE_LENGTH)).padStart(CAMPUS_CODE_LENGTH, '0')

export const hashCampusCode = (secret: string, challengeId: string, code: string) =>
  createHmac('sha256', keyFor(secret, 'kobo:campus-code'))
    .update(`${challengeId}:${code}`)
    .digest('hex')

export function codeMatches(
  secret: string,
  challengeId: string,
  code: string,
  storedHash: string,
): boolean {
  const computed = Buffer.from(hashCampusCode(secret, challengeId, code))
  const stored = Buffer.from(storedHash)
  return computed.length === stored.length && timingSafeEqual(computed, stored)
}

export function emailDomain(email: string): string | null {
  const parts = email.split('@')
  return parts.length === 2 && parts[0] && parts[1] ? parts[1].toLowerCase() : null
}

function hasDomain(domains: string[], domain: string) {
  return domains.some((candidate) => candidate.toLowerCase() === domain)
}

export function campusForDomain<T extends { studentEmailDomains: string[] }>(
  domain: string,
  campuses: T[],
): T | undefined {
  const lowerDomain = domain.toLowerCase()
  return campuses.find((campus) => hasDomain(campus.studentEmailDomains, lowerDomain))
}

export type CampusMxResolver = (domain: string) => Promise<boolean>

export const dnsMxResolver: CampusMxResolver = async (domain) => {
  let timer: NodeJS.Timeout | undefined
  try {
    const records = await Promise.race([
      resolveMx(domain),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('mx timeout')), MX_TIMEOUT_MS)
      }),
    ])
    return records.length > 0
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export const fakeMxResolver: CampusMxResolver = async () => true

export const defaultMxResolver = (): CampusMxResolver =>
  process.env.NODE_ENV === 'test' || process.env.ALLOW_E2E_HOOKS === '1'
    ? fakeMxResolver
    : dnsMxResolver
