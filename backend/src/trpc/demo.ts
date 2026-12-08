import { TRPCError } from '@trpc/server'

import { resetDemo } from '../demoReset.ts'
import { authedProcedure, router } from './trpc.ts'

export const demoRouter = router({
  reset: authedProcedure.mutation(async ({ ctx }): Promise<{ ok: true }> => {
    const user = await ctx.prisma.user.findUnique({
      where: { id: ctx.user.id },
      select: { isDemo: true },
    })
    if (!user?.isDemo) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Fitur ini tidak tersedia untuk akun Anda.',
      })
    }
    await resetDemo(ctx.prisma, new Date())
    return { ok: true }
  }),
})
