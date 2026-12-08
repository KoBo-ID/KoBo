import { appendFileSync } from 'node:fs'

import { appRouter } from '../../backend/src/trpc/router.ts'

type ProcedureHandler = ((options: unknown) => Promise<unknown>) & { __gapWrapped?: boolean }
type ThrownError = { code?: string; message?: string }

const logPath = process.env.GAP_BACKEND_LOG

function wrapProcedure(
  name: string,
  original: ProcedureHandler,
  logFile: string,
): ProcedureHandler {
  const wrapped: ProcedureHandler = async (options: unknown) => {
    try {
      const output = await original(options)
      appendFileSync(logFile, JSON.stringify({ proc: name, code: 'OK' }) + '\n')
      return output
    } catch (error) {
      const thrown = error as ThrownError | undefined
      const entry = { proc: name, code: thrown?.code ?? 'ERR', msg: thrown?.message }
      appendFileSync(logFile, JSON.stringify(entry) + '\n')
      throw error
    }
  }
  Object.assign(wrapped, original, { __gapWrapped: true })
  return wrapped
}

if (logPath) {
  const router = appRouter as unknown as { _def: { procedures: Record<string, ProcedureHandler> } }
  const definitions = router._def.procedures
  for (const [name, original] of Object.entries(definitions)) {
    if (original.__gapWrapped) {
      continue
    }
    definitions[name] = wrapProcedure(name, original, logPath)
  }
}
