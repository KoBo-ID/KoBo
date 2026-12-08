import { TRPCError } from '@trpc/server'

export const HOUR = 60 * 60 * 1000
export const DAY = 24 * HOUR

const MAX_TRACKED_KEYS = 5000
const DEFAULT_RATE_LIMIT_MESSAGE = 'Terlalu banyak permintaan. Coba lagi nanti.'

export class RateLimiter {
  private readonly hits = new Map<string, number[]>()
  private readonly options: { enabled?: boolean; now?: () => number }

  constructor(options: { enabled?: boolean; now?: () => number } = {}) {
    this.options = options
  }

  check(
    key: string,
    max: number,
    windowMs: number,
    message = DEFAULT_RATE_LIMIT_MESSAGE,
  ): void {
    if (this.options.enabled === false) {
      return
    }

    const now = (this.options.now ?? Date.now)()
    const existing = this.hits.get(key) ?? []
    const recent = existing.filter((timestamp) => now - timestamp < windowMs)
    if (recent.length >= max) {
      this.hits.set(key, recent)
      throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message })
    }

    recent.push(now)
    this.hits.set(key, recent)

    if (this.hits.size > MAX_TRACKED_KEYS) {
      for (const [entryKey, timestamps] of this.hits) {
        const hasRecentHit = timestamps.some((timestamp) => now - timestamp < windowMs)
        if (!hasRecentHit) {
          this.hits.delete(entryKey)
        }
      }
    }
  }
}

export const limiter = new RateLimiter({ enabled: process.env.NODE_ENV !== 'test' })

export const limiterFor = (ctx: { limiter?: RateLimiter }): RateLimiter => ctx.limiter ?? limiter
