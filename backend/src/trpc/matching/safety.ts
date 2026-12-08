import { blockInput, reportInput, unblockInput } from '@kobo/shared/schemas'
import type { MatchBlockView } from '@kobo/shared/types'

import { blockProfile, listBlocks, reportProfile, unblock } from '../../matching/safety.ts'
import { router } from '../trpc.ts'
import { matchingProcedure } from './guard.ts'

const safety = router({
  block: matchingProcedure
    .input(blockInput)
    .mutation(({ ctx, input }): Promise<{ ok: true }> => {
      return blockProfile(ctx.prisma, ctx.user.id, input.profileId)
    }),
  unblock: matchingProcedure
    .input(unblockInput)
    .mutation(({ ctx, input }): Promise<{ ok: true }> => {
      return unblock(ctx.prisma, ctx.user.id, input.blockId)
    }),
  blocks: matchingProcedure.query(({ ctx }): Promise<MatchBlockView[]> => {
    return listBlocks(ctx.prisma, ctx.user.id)
  }),
  report: matchingProcedure
    .input(reportInput)
    .mutation(({ ctx, input }): Promise<{ ok: true }> => {
      return reportProfile(ctx.prisma, ctx.user.id, input)
    }),
})

export const safetyProcedures = { safety }
