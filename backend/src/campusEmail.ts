import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import { resolveMx } from 'node:dns/promises'

export const CAMPUS_CHALLENGE_TTL_SECONDS = 10 * 60
export const CAMPUS_CODE_MAX_ATTEMPTS = 5

const keyFor = (secret: string, purpose: string) => createHmac('sha256', secret).update(purpose).digest()
export const generateCampusCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0')

export const hashCampusCode = (secret: string, challengeId: string, code: string) =>
  createHmac('sha256', keyFor(secret, 'kobo:campus-code')).update(`${challengeId}:${code}`).digest('hex')

export function codeMatches(secret: string, challengeId: string, code: string, storedHash: string): boolean {
  const a = Buffer.from(hashCampusCode(secret, challengeId, code))
  const b = Buffer.from(storedHash)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function emailDomain(email: string): string | null {
  const parts = email.split('@')
  return parts.length === 2 && parts[0] && parts[1] ? parts[1].toLowerCase() : null
}

export function campusForDomain<T extends { studentEmailDomains: string[] }>(domain: string, campuses: T[]): T | undefined {
  const d = domain.toLowerCase()
  return campuses.find((c) => c.studentEmailDomains.some((x) => x.toLowerCase() === d))
}

export type CampusMxResolver = (domain: string) => Promise<boolean>

const MX_TIMEOUT_MS = 3000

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
  process.env.NODE_ENV === 'test' || process.env.ALLOW_E2E_HOOKS === '1' ? fakeMxResolver : dnsMxResolver
