import { TRPCError } from '@trpc/server'

import type { PrismaClient } from './db/client.ts'

export const demoIsolationOn = (env: NodeJS.ProcessEnv = process.env) =>
  env.NODE_ENV === 'production' ? env.DEMO_ISOLATION !== '0' : env.DEMO_ISOLATION === '1'

export async function assertDemoIsolation(
  db: Pick<PrismaClient, 'kos'>,
  user: { isDemo?: boolean },
  kosId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (!demoIsolationOn(env)) {
    return
  }

  const kos = await db.kos.findUnique({
    where: { id: kosId },
    select: {
      owner: {
        select: { user: { select: { isDemo: true, accounts: { select: { id: true }, take: 1 } } } },
      },
    },
  })
  const owner = kos?.owner.user
  if (!owner) {
    return
  }

  const isUserDemo = user.isDemo === true
  if (!isUserDemo && owner.isDemo) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Kos ini adalah kos contoh untuk akun demo. Pilih kos lain.',
    })
  }
  if (isUserDemo && !owner.isDemo && owner.accounts.length > 0) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Akun demo hanya dapat dipakai pada kos contoh, bukan kos milik pengguna sungguhan.',
    })
  }
}
