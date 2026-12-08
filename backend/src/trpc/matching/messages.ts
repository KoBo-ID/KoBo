import { connectionIdInput, messageListInput, messageSendInput } from '@kobo/shared/schemas'
import type {
  MatchingUnread,
  PartnerMessagePage,
  PartnerMessageSendResult,
} from '@kobo/shared/types'

import { listMessages, markRead, sendMessage, unreadCount } from '../../matching/messages.ts'
import { router } from '../trpc.ts'
import { matchingProcedure } from './guard.ts'

const message = router({
  list: matchingProcedure
    .input(messageListInput)
    .query(({ ctx, input }): Promise<PartnerMessagePage> => {
      return listMessages(ctx.prisma, ctx.user.id, input)
    }),
  send: matchingProcedure
    .input(messageSendInput)
    .mutation(({ ctx, input }): Promise<PartnerMessageSendResult> => {
      return sendMessage(ctx.prisma, ctx.user.id, input)
    }),
  markRead: matchingProcedure
    .input(connectionIdInput)
    .mutation(({ ctx, input }): Promise<{ ok: true }> => {
      return markRead(ctx.prisma, ctx.user.id, input.connectionId)
    }),
  unreadCount: matchingProcedure.query(
    ({ ctx }): Promise<MatchingUnread & { perConnection: Record<string, number> }> => {
      return unreadCount(ctx.prisma, ctx.user.id)
    },
  ),
})

export const messageProcedures = { message }
