import {
  connectionIdInput,
  requestIdInput,
  requestListInput,
  requestSendInput,
} from '@kobo/shared/schemas'
import type {
  PartnerConnectionView,
  PartnerRequestList,
  PartnerRequestView,
} from '@kobo/shared/types'

import {
  acceptRequest,
  cancelRequest,
  declineRequest,
  endConnection,
  listConnections,
  listRequests,
  sendRequest,
} from '../../matching/requests.ts'
import { router } from '../trpc.ts'
import { matchingProcedure } from './guard.ts'

const request = router({
  send: matchingProcedure
    .input(requestSendInput)
    .mutation(({ ctx, input }): Promise<PartnerRequestView> => {
      return sendRequest(ctx.prisma, ctx.user.id, input, new Date())
    }),
  cancel: matchingProcedure
    .input(requestIdInput)
    .mutation(({ ctx, input }): Promise<{ ok: true }> => {
      return cancelRequest(ctx.prisma, ctx.user.id, input.requestId, new Date())
    }),
  accept: matchingProcedure
    .input(requestIdInput)
    .mutation(({ ctx, input }): Promise<PartnerConnectionView> => {
      return acceptRequest(ctx.prisma, ctx.user.id, input.requestId, new Date())
    }),
  decline: matchingProcedure
    .input(requestIdInput)
    .mutation(({ ctx, input }): Promise<{ ok: true }> => {
      return declineRequest(ctx.prisma, ctx.user.id, input.requestId, new Date())
    }),
  list: matchingProcedure
    .input(requestListInput)
    .query(({ ctx, input }): Promise<PartnerRequestList> => {
      return listRequests(ctx.prisma, ctx.user.id, input, new Date())
    }),
})

const connection = router({
  list: matchingProcedure.query(({ ctx }): Promise<PartnerConnectionView[]> => {
    return listConnections(ctx.prisma, ctx.user.id, new Date())
  }),
  end: matchingProcedure
    .input(connectionIdInput)
    .mutation(({ ctx, input }): Promise<{ ok: true }> => {
      return endConnection(ctx.prisma, ctx.user.id, input.connectionId, new Date())
    }),
})

export const requestProcedures = { request, connection }
