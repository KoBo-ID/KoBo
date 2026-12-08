import { Cron } from 'croner'

import type { PrismaClient } from './db/client.ts'
import { beat, DAILY_STALE_MS, registerWorker } from './health.ts'
import type { Storage } from './storage.ts'

const PURGE_BATCH = 200
const PURGE_CONCURRENCY = 10
const USER_DOCS_LIMIT = 500

export async function purgeOwnerDocuments(
  prisma: PrismaClient,
  storage: Storage,
  now: Date,
): Promise<number> {
  let purgedCount = 0
  let afterId = ''

  while (true) {
    const dueDocuments = await prisma.ownerDocument.findMany({
      where: { deleteAfter: { lte: now }, deletedAt: null, id: { gt: afterId } },
      orderBy: { id: 'asc' },
      take: PURGE_BATCH,
      select: { id: true, key: true },
    })
    if (dueDocuments.length === 0) {
      break
    }

    const deletedIds: string[] = []
    for (let i = 0; i < dueDocuments.length; i += PURGE_CONCURRENCY) {
      const batch = dueDocuments.slice(i, i + PURGE_CONCURRENCY)
      const results = await Promise.allSettled(
        batch.map(async (document) => {
          await storage.deletePrivate(document.key)
          return document.id
        }),
      )
      for (const result of results) {
        if (result.status === 'fulfilled') {
          deletedIds.push(result.value)
        }
      }
    }

    if (deletedIds.length > 0) {
      try {
        await prisma.ownerDocument.updateMany({
          where: { id: { in: deletedIds } },
          data: { deletedAt: now },
        })
        purgedCount += deletedIds.length
      } catch {
      }
    }

    const lastDocument = dueDocuments[dueDocuments.length - 1]
    if (!lastDocument) {
      break
    }
    afterId = lastDocument.id
  }

  return purgedCount
}

export async function deleteUserOwnerDocuments(
  prisma: PrismaClient,
  storage: Storage,
  userId: string,
): Promise<number> {
  const documents = await prisma.ownerDocument.findMany({
    where: { userId, deletedAt: null },
    select: { key: true },
    take: USER_DOCS_LIMIT,
  })
  let deletedCount = 0

  for (const document of documents) {
    await storage.deletePrivate(document.key)
    deletedCount++
  }

  return deletedCount
}

export const OWNER_DOC_RETENTION_CRON = '20 4 * * *'

export function startOwnerDocRetention(prisma: PrismaClient, storage: Storage): () => void {
  registerWorker('owner-doc-retention', DAILY_STALE_MS)
  const job = new Cron(
    OWNER_DOC_RETENTION_CRON,
    { timezone: 'Asia/Jakarta', protect: true },
    async () => {
      try {
        const purgedCount = await purgeOwnerDocuments(prisma, storage, new Date())
        beat('owner-doc-retention')
        console.log(`[owners] retention purged ${purgedCount} document(s)`)
      } catch (error) {
        const message = error instanceof Error ? error.message : error
        console.error('[owners] retention failed:', message)
      }
    },
  )
  return () => job.stop()
}
