import assert from 'node:assert/strict'
import { test } from 'node:test'

import { messageForError } from '../frontend/src/lib/errors.ts'

const trpc = (code, message = '') => Object.assign(new Error(message), { data: { code } })

test('maps tRPC codes to Indonesian', () => {
  const zodDump = JSON.stringify([{ code: 'too_small', path: ['date'] }], null, 2)
  const demoMessage = 'Akun demo bersifat hanya-baca.'
  const surveyMessage = 'Tanggal survey harus setelah hari ini.'

  assert.match(messageForError(trpc('UNAUTHORIZED')), /masuk/i)
  assert.equal(messageForError(trpc('FORBIDDEN', demoMessage)), demoMessage)
  assert.match(messageForError(trpc('NOT_FOUND')), /tidak ditemukan/)
  assert.match(messageForError(trpc('TOO_MANY_REQUESTS')), /Terlalu banyak/)
  assert.match(messageForError(trpc('BAD_REQUEST', zodDump)), /tidak valid/)
  assert.doesNotMatch(messageForError(trpc('BAD_REQUEST', zodDump)), /too_small/)
  assert.equal(messageForError(trpc('BAD_REQUEST', surveyMessage)), surveyMessage)
  assert.match(messageForError(trpc('BAD_REQUEST')), /tidak valid/)
  assert.match(messageForError(trpc('INTERNAL_SERVER_ERROR', 'boom')), /Terjadi kesalahan/)
})

test('maps better-auth errors, rate limits and network failures', () => {
  const wrongCredentials = { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' }

  assert.equal(messageForError(wrongCredentials), 'Email atau kata sandi salah.')
  assert.match(messageForError({ status: 403, code: 'EMAIL_NOT_VERIFIED' }), /belum diverifikasi/)
  assert.match(messageForError({ status: 429 }), /Terlalu banyak/)
  assert.match(messageForError({ status: 400, code: 'INVALID_CAMPUS_EMAIL' }), /\.ac\.id/)
  assert.match(messageForError(new TypeError('Failed to fetch')), /terhubung/)
  assert.match(messageForError({ status: 500 }), /Terjadi kesalahan/)
})
