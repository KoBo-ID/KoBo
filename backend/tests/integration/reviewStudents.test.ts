import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { listPending, ReviewError, showDocument } from '../../src/studentVerification/review.ts'
import { newStudent, prisma, storage } from '../helpers.ts'

beforeEach(() => resetDb(prisma))

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }

  return value
}

describe('review module (used by scripts/review-students.ts)', () => {
  it('lists pending documents oldest first and shows one with a short-lived URL', async () => {
    const campus = await prisma.campus.findFirstOrThrow({ orderBy: { id: 'asc' } })
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    const createDocument = (userId: string, createdAtIso: string) => {
      const key = `private/ktm/${userId}/${createdAtIso}.jpg`
      storage.putPrivate(key, JPEG, 'image/jpeg')
      return prisma.studentDocument.create({
        data: {
          userId,
          key,
          contentType: 'image/jpeg',
          campusId: campus.id,
          nim: '123456',
          nameOnCard: 'Nama',
          consentAt: new Date(),
          createdAt: new Date(createdAtIso),
        },
      })
    }
    const second = await createDocument(secondStudent.id, '2026-11-02T00:00:00Z')
    const first = await createDocument(firstStudent.id, '2026-11-01T00:00:00Z')

    const rows = await listPending(prisma)

    expect(rows.map((row) => row.id)).toEqual([first.id, second.id])
    expect(rows[0]).toMatchObject({
      email: firstStudent.email,
      campus: campus.shortName,
      nim: '123456',
    })

    const shown = await showDocument(prisma, storage, first.id)

    expect(shown).toMatchObject({
      name: firstStudent.name,
      email: firstStudent.email,
      campus: campus.name,
      nim: '123456',
      nameOnCard: 'Nama',
    })
    expect(shown.url).toContain('/api/dev-private/')
    expect(shown.url).toMatch(/exp=(\d+)/)
    const expiryMatch = requireValue(/exp=(\d+)/.exec(shown.url), 'exp query parameter')
    const expiryMs = Number(expiryMatch[1])
    expect(expiryMs - Date.now()).toBeLessThanOrEqual(121_000)
  })

  it('refuses an unknown or deleted document', async () => {
    await expect(showDocument(prisma, storage, 'nope')).rejects.toBeInstanceOf(ReviewError)
  })
})
