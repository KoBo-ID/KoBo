import { Cron } from 'croner'

import type { PrismaClient } from './db/client.ts'
import { beat, DAILY_STALE_MS, registerWorker } from './health.ts'
import type { Storage } from './storage.ts'

export const STUDENT_DOC_RETENTION_CRON = '10 4 * * *'

const PURGE_BATCH = 200
const PURGE_CONCURRENCY = 10
const DELETE_USER_DOCS_LIMIT = 500

export async function purgeStudentDocuments(
  prisma: PrismaClient,
  storage: Storage,
  now: Date,
): Promise<number> {
  let count = 0
  let lastId = ''

  for (;;) {
    const dueDocuments = await prisma.studentDocument.findMany({
      where: { deleteAfter: { lte: now }, deletedAt: null, id: { gt: lastId } },
      orderBy: { id: 'asc' },
      take: PURGE_BATCH,
      select: { id: true, key: true },
    })
    if (dueDocuments.length === 0) {
      break
    }

    const deletedIds: string[] = []
    for (let i = 0; i < dueDocuments.length; i += PURGE_CONCURRENCY) {
      const chunk = dueDocuments.slice(i, i + PURGE_CONCURRENCY)
      const tasks = chunk.map(async (document) => {
        await storage.deletePrivate(document.key)
        return document.id
      })
      const results = await Promise.allSettled(tasks)
      for (const result of results) {
        if (result.status === 'fulfilled') {
          deletedIds.push(result.value)
        }
      }
    }

    if (deletedIds.length > 0) {
      try {
        await prisma.studentDocument.updateMany({
          where: { id: { in: deletedIds } },
          data: { deletedAt: now },
        })
        count += deletedIds.length
      } catch {
      }
    }

    const lastDocument = dueDocuments[dueDocuments.length - 1]
    if (!lastDocument) {
      break
    }

    lastId = lastDocument.id
  }

  return count
}

export async function deleteUserStudentDocuments(
  prisma: PrismaClient,
  storage: Storage,
  userId: string,
): Promise<number> {
  const documents = await prisma.studentDocument.findMany({
    where: { userId, deletedAt: null },
    select: { key: true },
    take: DELETE_USER_DOCS_LIMIT,
  })
  let count = 0
  for (const document of documents) {
    await storage.deletePrivate(document.key)
    count++
  }

  return count
}

export function startStudentDocRetention(prisma: PrismaClient, storage: Storage): () => void {
  registerWorker('student-doc-retention', DAILY_STALE_MS)
  const job = new Cron(
    STUDENT_DOC_RETENTION_CRON,
    { timezone: 'Asia/Jakarta', protect: true },
    async () => {
      try {
        const purgedCount = await purgeStudentDocuments(prisma, storage, new Date())
        beat('student-doc-retention')
        console.log(`[students] retention purged ${purgedCount} document(s)`)
      } catch (error) {
        console.error(
          '[students] retention failed:',
          error instanceof Error ? error.message : error,
        )
      }
    },
  )

  return () => job.stop()
}
