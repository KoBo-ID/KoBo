export const OFFER_HOURS = 24
export const MAX_LIVE_ENTRIES = 5

export interface QueueEntry {
  id: string
  roomType: string | null
  createdAt: Date | string
}

export interface FreeRoom {
  id: string
  type: string
}

export function competes(a: string | null, b: string | null): boolean {
  return a === null || b === null || a === b
}

const at = (e: QueueEntry) => new Date(e.createdAt).getTime()

export function compareQueue(a: QueueEntry, b: QueueEntry): number {
  return at(a) - at(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

export function queuePosition(entry: QueueEntry, waiting: QueueEntry[]): number {
  return 1 + waiting.filter((o) => o.id !== entry.id && competes(o.roomType, entry.roomType) && compareQueue(o, entry) < 0).length
}

export function matchOffers(waitingInOrder: QueueEntry[], freeRooms: FreeRoom[]): { entryId: string; roomId: string }[] {
  const free = [...freeRooms]
  const offers: { entryId: string; roomId: string }[] = []
  for (const entry of waitingInOrder) {
    if (free.length === 0) break
    const i = free.findIndex((r) => entry.roomType === null || r.type === entry.roomType)
    if (i === -1) continue
    offers.push({ entryId: entry.id, roomId: free[i].id })
    free.splice(i, 1)
  }
  return offers
}
