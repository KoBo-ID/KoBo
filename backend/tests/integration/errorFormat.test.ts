import { describe, expect, it } from 'vitest'

import { formatTrpcError, GENERIC_ERROR, GENERIC_VALIDATION } from '../../src/trpc/trpc.ts'
import { request } from '../helpers.ts'

describe('tRPC error formatter', () => {
  it('replaces a validation failure with one generic Indonesian message over HTTP', async () => {
    const input = encodeURIComponent(JSON.stringify({ id: '' }))

    const response = await request(`/api/trpc/owner.publicProfile?input=${input}`)

    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { message: string; data: { code: string } } }
    expect(body.error.data.code).toBe('BAD_REQUEST')
    expect(body.error.message).toBe(GENERIC_VALIDATION)
  })

  it('keeps the specific message of a deliberate domain error', async () => {
    const input = encodeURIComponent(JSON.stringify({ id: 'nope' }))

    const response = await request(`/api/trpc/owner.publicProfile?input=${input}`)

    const body = (await response.json()) as { error: { message: string } }
    expect(body.error.message).toBe('Pemilik tidak ditemukan.')
  })

  it('hides unknown internal errors behind a generic message', () => {
    const shape = {
      message: 'connect ECONNREFUSED 10.0.0.1:5432',
      code: -32603,
      data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500, stack: 'secret' },
    }

    const formatted = formatTrpcError({
      shape,
      error: { code: 'INTERNAL_SERVER_ERROR', cause: new Error('x') },
    })

    expect(formatted.message).toBe(GENERIC_ERROR)
    expect(JSON.stringify(formatted)).not.toContain('ECONNREFUSED')
    expect((formatted.data as { stack?: string }).stack).toBeUndefined()
  })
})
