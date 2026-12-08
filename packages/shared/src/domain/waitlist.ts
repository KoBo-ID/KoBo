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

export function competes(first: string | null, second: string | null): boolean {
  return first === null || second === null || first === second
}

const joinedAtMillis = (entry: QueueEntry) => new Date(entry.createdAt).getTime()

function compareIds(first: string, second: string): number {
  if (first < second) {
    return -1
  }
  return first > second ? 1 : 0
}

export function compareQueue(first: QueueEntry, second: QueueEntry): number {
  return joinedAtMillis(first) - joinedAtMillis(second) || compareIds(first.id, second.id)
}

export function queuePosition(entry: QueueEntry, waiting: QueueEntry[]): number {
  const ahead = waiting.filter((other) => {
    return (
      other.id !== entry.id &&
      competes(other.roomType, entry.roomType) &&
      compareQueue(other, entry) < 0
    )
  })
  return 1 + ahead.length
}

export function matchOffers(
  waitingInOrder: QueueEntry[],
  freeRooms: FreeRoom[],
): { entryId: string; roomId: string }[] {
  const free = [...freeRooms]
  const offers: { entryId: string; roomId: string }[] = []
  for (const entry of waitingInOrder) {
    if (free.length === 0) {
      break
    }
    const roomIndex = free.findIndex((room) => {
      return entry.roomType === null || room.type === entry.roomType
    })
    if (roomIndex === -1) {
      continue
    }
    offers.push({ entryId: entry.id, roomId: free[roomIndex].id })
    free.splice(roomIndex, 1)
  }
  return offers
}
