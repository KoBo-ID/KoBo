import { describe, expect, it } from 'vitest'

import { safeNextPath } from './safeNext.ts'

const ORIGIN = 'https://kobo.example'

describe('safeNextPath', () => {
  it('keeps a same-origin path with query and hash', () => {
    expect(safeNextPath('/kos/kos-1?room=r1#foto', ORIGIN)).toBe('/kos/kos-1?room=r1#foto')
    expect(safeNextPath('/owner/dashboard', ORIGIN, '/owner/login')).toBe('/owner/dashboard')
  })

  it('falls back for empty, missing and over-long values', () => {
    expect(safeNextPath(null, ORIGIN)).toBe('/')
    expect(safeNextPath(undefined, ORIGIN)).toBe('/')
    expect(safeNextPath('', ORIGIN, '/x')).toBe('/x')
    expect(safeNextPath('/' + 'a'.repeat(600), ORIGIN)).toBe('/')
  })

  it.each([
    '//evil.com',
    '/\\evil.com',
    '/\\\\evil.com',
    '/%5Cevil.com',
    '%2F%2Fevil.com',
    'https://evil.com',
    'javascript:alert(1)',
    '/\t/evil.com',
    '/\r\n/evil.com',
    '/\\/evil.com',
    ' //evil.com',
    'evil.com',
  ])('refuses %j', (raw) => {
    expect(safeNextPath(raw, ORIGIN)).toBe('/')
  })

  it.each([
    '/masuk',
    '/Masuk',
    '/MASUK?next=/x',
    '/%6Dasuk',
    '/masuk/',
    '/reset-password',
    '/reset-password?token=secret123',
    '/RESET-PASSWORD/step',
    '/verifikasi-email',
    '/Verifikasi-Email?code=123456',
    '/verifikasi-email/done',
  ])('never returns to auth/recovery pages (%j)', (raw) => {
    expect(safeNextPath(raw, ORIGIN, '/home')).toBe('/home')
  })

  it('does not treat other paths that merely start with blocked prefixes as auth pages', () => {
    expect(safeNextPath('/masukan', ORIGIN)).toBe('/masukan')
    expect(safeNextPath('/reset-passwords', ORIGIN)).toBe('/reset-passwords')
  })
})

describe('safeNextPath for the verify prompt link', () => {
  const unsafeTargets = ['//evil.com', 'https://evil.com/x', '/\\evil.com', '/\\', '/masuk']

  it.each(unsafeTargets)('falls back to / for %j', (raw) => {
    expect(safeNextPath(raw, ORIGIN, '/')).toBe('/')
  })
  it('keeps the current kos page path with its query', () => {
    expect(safeNextPath('/kos/kos-1?room=r1', ORIGIN, '/')).toBe('/kos/kos-1?room=r1')
  })
})
