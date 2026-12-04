import { TRPCError } from '@trpc/server'

export class RateLimiter {
  private readonly hits = new Map<string, number[]>()
  private readonly opts: { enabled?: boolean; now?: () => number }
  constructor(opts: { enabled?: boolean; now?: () => number } = {}) {
    this.opts = opts
  }

  check(key: string, max: number, windowMs: number, message = 'Terlalu banyak permintaan. Coba lagi nanti.'): void {
    if (this.opts.enabled === false) return
    const now = (this.opts.now ?? Date.now)()
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < windowMs)
    if (recent.length >= max) {
      this.hits.set(key, recent)
      throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message })
    }
    recent.push(now)
    this.hits.set(key, recent)
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (!v.some((t) => now - t < windowMs)) this.hits.delete(k)
  }
}

export const HOUR = 60 * 60 * 1000
export const DAY = 24 * HOUR

export const limiter = new RateLimiter({ enabled: process.env.NODE_ENV !== 'test' })

export const limiterFor = (ctx: { limiter?: RateLimiter }): RateLimiter => ctx.limiter ?? limiter
