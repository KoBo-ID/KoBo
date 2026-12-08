import type { BrowserContext, Route } from '@playwright/test'

interface Invoice {
  amount: number
  [key: string]: unknown
}

interface Tenancy {
  invoices?: Invoice[]
  [key: string]: unknown
}

interface Room {
  priceMonthly: number
  roomNumber: string
  [key: string]: unknown
}

interface KosDetail {
  rooms?: Room[]
  priceMonthlyStart?: number
  [key: string]: unknown
}

interface Kos {
  rooms?: Room[]
  [key: string]: unknown
}

interface TrpcBody {
  result?: {
    data?: unknown
  }
}

type RouteHandler = (route: Route) => Promise<void> | void

const SLOW_RESPONSE_MS = 8000
const PRICE_BUMP = 1000

async function rewrite(route: Route, change: (data: unknown) => unknown) {
  const response = await route.fetch()
  let body: TrpcBody
  try {
    body = (await response.json()) as TrpcBody
  } catch {
    return route.fulfill({ response })
  }

  const holder = body?.result?.data
  if (holder === undefined || !body.result) {
    return route.fulfill({ response })
  }

  if (holder && typeof holder === 'object' && 'json' in holder) {
    const wrapped = holder as { json: unknown }
    wrapped.json = change(wrapped.json)
  } else {
    body.result.data = change(holder)
  }

  await route.fulfill({
    response,
    body: JSON.stringify(body),
    headers: { ...response.headers(), 'content-length': undefined as never },
  })
}

function interceptProcedure(context: BrowserContext, name: string, handler: RouteHandler) {
  return context.route((url) => url.pathname === `/api/trpc/${name}`, handler)
}

function emptyList(context: BrowserContext, name: string) {
  return interceptProcedure(context, name, (route) =>
    rewrite(route, (data) => (Array.isArray(data) ? [] : data)),
  )
}

function failWith(context: BrowserContext, name: string, status: number, body: unknown) {
  return interceptProcedure(context, name, (route) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }),
  )
}

function addPriceBump(tenancies: Tenancy[]) {
  return tenancies.map((tenancy) => {
    const invoices = (tenancy.invoices ?? []).map((invoice) => ({
      ...invoice,
      amount: invoice.amount + PRICE_BUMP,
    }))
    return { ...tenancy, invoices }
  })
}

function bumpRoomPrices(data: unknown) {
  if (!data || typeof data !== 'object') {
    return data
  }
  const detail = data as KosDetail
  if (!detail.rooms) {
    return detail
  }
  const rooms = detail.rooms.map((room) => ({
    ...room,
    priceMonthly: room.priceMonthly + PRICE_BUMP,
  }))
  return { ...detail, rooms, priceMonthlyStart: (detail.priceMonthlyStart ?? 0) + PRICE_BUMP }
}

function swapFirstRoomNumbers(kosList: Kos[]) {
  return kosList.map((kos) => {
    if (!kos.rooms || kos.rooms.length <= 1) {
      return kos
    }
    const [first, second, ...rest] = kos.rooms
    const swapped = [
      { ...first, roomNumber: second.roomNumber },
      { ...second, roomNumber: first.roomNumber },
      ...rest,
    ]
    return { ...kos, rooms: swapped }
  })
}

function stripAriaLabels(context: BrowserContext) {
  return context.addInitScript(() => {
    const strip = () => {
      const labelled = document.querySelectorAll('button[aria-label], a[aria-label]')
      labelled.forEach((element) => element.removeAttribute('aria-label'))
    }
    new MutationObserver(strip).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-label'],
    })
    addEventListener('DOMContentLoaded', strip)
  })
}

function swallowEscapeKey(context: BrowserContext) {
  return context.addInitScript(() => {
    addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          event.stopImmediatePropagation()
        }
      },
      true,
    )
  })
}

export const FAULTS: Record<
  string,
  { what: string; apply: (ctx: BrowserContext) => Promise<void> }
> = {
  F01: {
    what: 'kos.search returns an empty list',
    apply: (context) => emptyList(context, 'kos.search'),
  },
  F02: {
    what: 'kos.search answers 8 s late',
    apply: (context) =>
      interceptProcedure(context, 'kos.search', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, SLOW_RESPONSE_MS))
        await route.fallback()
      }),
  },
  F03: {
    what: 'booking.mine adds Rp 1,000 to every invoice',
    apply: (context) =>
      interceptProcedure(context, 'booking.mine', (route) =>
        rewrite(route, (data) => (Array.isArray(data) ? addPriceBump(data as Tenancy[]) : data)),
      ),
  },
  F04: {
    what: 'booking.mine returns an empty list',
    apply: (context) => emptyList(context, 'booking.mine'),
  },
  F05: {
    what: 'application.ownerList drops the first application',
    apply: (context) =>
      interceptProcedure(context, 'application.ownerList', (route) =>
        rewrite(route, (data) => (Array.isArray(data) ? data.slice(1) : data)),
      ),
  },
  F06: {
    what: 'owner.visits returns an empty list',
    apply: (context) => emptyList(context, 'owner.visits'),
  },
  F07: {
    what: 'kos.detail adds Rp 1,000 to every room price',
    apply: (context) =>
      interceptProcedure(context, 'kos.detail', (route) => rewrite(route, bumpRoomPrices)),
  },
  F08: {
    what: 'owner.myKos returns an empty list',
    apply: (context) => emptyList(context, 'owner.myKos'),
  },
  F09: {
    what: 'owner.board answers 403',
    apply: (context) =>
      failWith(context, 'owner.board', 403, {
        error: {
          message: 'Anda tidak memiliki akses ke kos ini.',
          code: -32003,
          data: { code: 'FORBIDDEN', httpStatus: 403 },
        },
      }),
  },
  F10: {
    what: 'auth.me answers signed out',
    apply: (context) =>
      interceptProcedure(context, 'auth.me', (route) => rewrite(route, () => null)),
  },
  F11: {
    what: 'every aria-label is removed from buttons and links',
    apply: stripAriaLabels,
  },
  F12: {
    what: 'the Escape key is swallowed before the app sees it',
    apply: swallowEscapeKey,
  },
  F13: {
    what: 'kos.search lists every card twice',
    apply: (context) =>
      interceptProcedure(context, 'kos.search', (route) =>
        rewrite(route, (data) => (Array.isArray(data) ? [...data, ...data] : data)),
      ),
  },
  F14: {
    what: 'owner.visits answers 500',
    apply: (context) =>
      failWith(context, 'owner.visits', 500, {
        error: {
          message: 'x',
          code: -32603,
          data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 },
        },
      }),
  },
  F15: {
    what: 'two room numbers are swapped in owner.myKos',
    apply: (context) =>
      interceptProcedure(context, 'owner.myKos', (route) =>
        rewrite(route, (data) =>
          Array.isArray(data) ? swapFirstRoomNumbers(data as Kos[]) : data,
        ),
      ),
  },
}

export async function applyFault(ctx: BrowserContext, id: string) {
  const fault = FAULTS[id]
  if (!fault) {
    throw new Error(`unknown FAULT ${id}`)
  }
  await fault.apply(ctx)
}
