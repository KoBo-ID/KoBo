import { vi } from 'vitest'

import { appRouter } from '../../../backend/src/trpc/router.ts'

type Handler = (options: unknown) => Promise<unknown>
type Change = (original: Handler) => Handler
type Room = { status: string } & Record<string, unknown>
type RoomsPayload = { rooms: Room[] } & Record<string, unknown>
type ReceiptPayload = { receiptNo: unknown } & Record<string, unknown>
type ThrownError = { code?: string }
type ProcedureHandler = Handler & Record<string, unknown>

vi.mock('@kobo/shared/domain', async (importOriginal) => {
  const original = (await importOriginal()) as Record<string, unknown>
  if (process.env.FAULT !== 'B08') {
    return original
  }
  return {
    ...original,
    isStudentVerified: (user: { campusEmailVerifiedAt: unknown }) =>
      Boolean(user.campusEmailVerifiedAt),
  }
})

function swallow(code: string, value: unknown): Change {
  return (original) => async (options) => {
    try {
      return await original(options)
    } catch (error) {
      if ((error as ThrownError | undefined)?.code === code) {
        return value
      }
      throw error
    }
  }
}

function mapResult<T>(transform: (result: T) => unknown): Change {
  return (original) => async (options) => transform((await original(options)) as T)
}

function mapRooms(transform: (room: Room) => Room): Change {
  return mapResult<RoomsPayload>((data) => ({ ...data, rooms: data.rooms.map(transform) }))
}

export const BACKEND_FAULTS: Record<string, { what: string; proc: string; change: Change }> = {
  B01: {
    what: 'application.decide returns APPROVED instead of FORBIDDEN (owner check missing)',
    proc: 'application.decide',
    change: swallow('FORBIDDEN', { id: 'x', status: 'APPROVED', tenancyId: null }),
  },
  B02: {
    what: 'kos.detail reports every room vacant',
    proc: 'kos.detail',
    change: mapRooms((room) => ({ ...room, status: 'vacant' })),
  },
  B03: {
    what: 'owner.board never reports overdue (reports due)',
    proc: 'owner.board',
    change: mapRooms((room) => (room.status === 'overdue' ? { ...room, status: 'due' } : room)),
  },
  B04: {
    what: 'kuitansi.get prints month 01 for every receipt',
    proc: 'kuitansi.get',
    change: mapResult<ReceiptPayload>((data) => ({
      ...data,
      receiptNo: String(data.receiptNo).replace(/^KB\/(\d{4})\/\d{2}\//, 'KB/$1/01/'),
    })),
  },
  B05: {
    what: 'auth.setNotifyOptOut does nothing',
    proc: 'auth.setNotifyOptOut',
    change: () => async () => ({ ok: true }),
  },
  B06: {
    what: 'application.create accepts invalid input (BAD_REQUEST swallowed)',
    proc: 'application.create',
    change: swallow('BAD_REQUEST', { id: 'x', status: 'PENDING' }),
  },
  B07: {
    what: 'application.create lets an unverified student through (studentProcedure gate refusal swallowed)',
    proc: 'application.create',
    change: swallow('PRECONDITION_FAILED', { id: 'x', status: 'PENDING' }),
  },
  B08: {
    what: 'isStudentVerified ignores the expiry (an expired verification still passes the gate)',
    proc: '',
    change: (original) => original,
  },
}

const faultId = process.env.FAULT
if (faultId) {
  const fault = BACKEND_FAULTS[faultId]
  if (!fault) {
    throw new Error(`unknown backend FAULT ${faultId}`)
  }

  if (fault.proc) {
    const router = appRouter as unknown as {
      _def: { procedures: Record<string, ProcedureHandler> }
    }
    const definitions = router._def.procedures
    const original = definitions[fault.proc]
    const wrapped = fault.change(original) as ProcedureHandler
    Object.assign(wrapped, original)
    definitions[fault.proc] = wrapped
  }
}
