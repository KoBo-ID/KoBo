import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { deleteUserStudentDocuments, purgeStudentDocuments } from '../../src/studentDocRetention.ts'
import { newStudent, prisma, storage } from '../helpers.ts'

const NOW = new Date('2026-12-01T00:00:00.000Z')
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])

beforeEach(() => resetDb(prisma))

async function createStudentDocument(userId: string, tag: string, deleteAfter: Date | null) {
  const key = `private/ktm/${userId}/${tag}.jpg`
  storage.putPrivate(key, JPEG_BYTES, 'image/jpeg')

  const row = await prisma.studentDocument.create(
    {
      data: {
        userId,
        key,
        contentType: 'image/jpeg',
        status: 'REJECTED',
        deleteAfter,
        consentAt: NOW,
      },
    },
  )

  return { key, id: row.id }
}

describe('purgeStudentDocuments', () => {
  it('deletes only due documents, marks them deleted, and is idempotent', async () => {
    const student = await newStudent()
    const dueDocument = await createStudentDocument(
      student.id,
      'due',
      new Date('2026-11-30T00:00:00.000Z'),
    )
    const exactDocument = await createStudentDocument(student.id, 'exact', NOW)
    const laterDocument = await createStudentDocument(
      student.id,
      'later',
      new Date('2026-12-02T00:00:00.000Z'),
    )
    const noExpiryDocument = await createStudentDocument(student.id, 'none', null)

    expect(await purgeStudentDocuments(prisma, storage, NOW)).toBe(2)

    expect(storage.hasPrivate(dueDocument.key)).toBe(false)
    expect(storage.hasPrivate(exactDocument.key)).toBe(false)
    expect(storage.hasPrivate(laterDocument.key)).toBe(true)
    expect(storage.hasPrivate(noExpiryDocument.key)).toBe(true)
    const dueRow = await prisma.studentDocument.findUniqueOrThrow({ where: { id: dueDocument.id } })
    const laterRow = await prisma.studentDocument.findUniqueOrThrow(
      { where: { id: laterDocument.id } },
    )
    expect(dueRow.deletedAt).toEqual(NOW)
    expect(laterRow.deletedAt).toBeNull()

    expect(await purgeStudentDocuments(prisma, storage, NOW)).toBe(0)
    expect(
      await purgeStudentDocuments(prisma, storage, new Date('2026-12-03T00:00:00.000Z')),
    ).toBe(1)
    expect(storage.hasPrivate(laterDocument.key)).toBe(false)
  })
})

describe('deleteUserStudentDocuments', () => {
  it('removes every stored object of that user only', async () => {
    const firstStudent = await newStudent()
    const secondStudent = await newStudent()
    const firstDocument = await createStudentDocument(firstStudent.id, 'a1', null)
    const secondDocument = await createStudentDocument(secondStudent.id, 'b1', null)

    const deletedCount = await deleteUserStudentDocuments(prisma, storage, firstStudent.id)

    expect(deletedCount).toBe(1)
    expect(storage.hasPrivate(firstDocument.key)).toBe(false)
    expect(storage.hasPrivate(secondDocument.key)).toBe(true)
  })
})
