import { connectionIdInput, shortlistAddInput, shortlistRemoveInput } from '@kobo/shared/schemas'
import type { KosCandidate } from '@kobo/shared/types'

import {
  addToShortlist,
  applicationNoteFor,
  kosCandidates,
  listShortlist,
  removeFromShortlist,
  type ShortlistEntry,
} from '../../matching/shortlist.ts'
import { router } from '../trpc.ts'
import { matchingProcedure } from './guard.ts'

const shortlist = router({
  list: matchingProcedure
    .input(connectionIdInput)
    .query(({ ctx, input }): Promise<ShortlistEntry[]> => {
      return listShortlist(ctx.prisma, ctx.user.id, input.connectionId)
    }),
  add: matchingProcedure
    .input(shortlistAddInput)
    .mutation(({ ctx, input }): Promise<{ ok: true }> => {
      return addToShortlist(ctx.prisma, ctx.user.id, input)
    }),
  remove: matchingProcedure
    .input(shortlistRemoveInput)
    .mutation(({ ctx, input }): Promise<{ ok: true }> => {
      return removeFromShortlist(ctx.prisma, ctx.user.id, input)
    }),
  kosCandidates: matchingProcedure
    .input(connectionIdInput)
    .query(({ ctx, input }): Promise<KosCandidate[]> => {
      return kosCandidates(ctx.prisma, ctx.user.id, input.connectionId)
    }),
  applicationNoteFor: matchingProcedure
    .input(connectionIdInput)
    .query(({ ctx, input }): Promise<{ note: string }> => {
      return applicationNoteFor(ctx.prisma, ctx.user.id, input.connectionId)
    }),
})

export const shortlistProcedures = { shortlist }
