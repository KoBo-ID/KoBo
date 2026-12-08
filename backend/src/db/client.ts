import { PrismaPg } from '@prisma/adapter-pg'

import { PrismaClient } from '../generated/prisma/client.ts'

export type { PrismaClient }

export function createPrisma(connectionString: string): PrismaClient {
  const adapter = new PrismaPg({ connectionString, options: '-c timezone=UTC' })
  return new PrismaClient({ adapter })
}
