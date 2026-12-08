import { messageProcedures } from './matching/messages.ts'
import { profileProcedures } from './matching/profile.ts'
import { requestProcedures } from './matching/requests.ts'
import { safetyProcedures } from './matching/safety.ts'
import { shortlistProcedures } from './matching/shortlist.ts'
import { router } from './trpc.ts'

export const matchingRouter = router({
  ...profileProcedures,
  ...requestProcedures,
  ...messageProcedures,
  ...shortlistProcedures,
  ...safetyProcedures,
})
