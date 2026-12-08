import { describe, expect, it } from 'vitest'

import { competes, matchOffers, queuePosition } from './waitlist.ts'

const entry = (id: string, roomType: string | null, createdAtMillis: number) => {
  return { id, roomType, createdAt: new Date(createdAtMillis) }
}

describe('competes', () => {
  it('is true when either side is any type or both are equal', () => {
    expect(competes(null, 'Deluxe')).toBe(true)
    expect(competes('Deluxe', null)).toBe(true)
    expect(competes(null, null)).toBe(true)
    expect(competes('Deluxe', 'Deluxe')).toBe(true)
    expect(competes('Deluxe', 'Standar')).toBe(false)
  })
})

describe('queuePosition', () => {
  const queue = [
    entry('a', 'Deluxe', 1),
    entry('b', 'Standar', 2),
    entry('c', null, 3),
    entry('d', 'Deluxe', 4),
    entry('e', 'Standar', 5),
  ]

  it('counts only earlier competing entries', () => {
    expect(queuePosition(queue[0], queue)).toBe(1)
    expect(queuePosition(queue[1], queue)).toBe(1)
    expect(queuePosition(queue[2], queue)).toBe(3)
    expect(queuePosition(queue[3], queue)).toBe(3)
    expect(queuePosition(queue[4], queue)).toBe(3)
  })

  it('breaks ties on id', () => {
    const tied = [entry('y', null, 1), entry('x', null, 1)]

    expect(queuePosition(tied[0], tied)).toBe(2)
    expect(queuePosition(tied[1], tied)).toBe(1)
  })

  it('goes down when an earlier entry leaves', () => {
    const withoutFirst = queue.filter((item) => item.id !== 'a')

    expect(queuePosition(queue[3], withoutFirst)).toBe(2)
  })

  it('works without the entry in the list and with ISO strings', () => {
    const outsider = { id: 'z', roomType: null, createdAt: new Date(9).toISOString() }

    expect(queuePosition(outsider, queue)).toBe(6)
  })
})

describe('matchOffers', () => {
  const rooms = [
    { id: 'r1', type: 'Standar' },
    { id: 'r2', type: 'Deluxe' },
  ]

  it('skips entries whose type has no free room', () => {
    const offers = matchOffers([entry('a', 'Deluxe', 1), entry('b', 'Standar', 2)], [rooms[0]])

    expect(offers).toEqual([{ entryId: 'b', roomId: 'r1' }])
  })

  it('gives any-type entries the first free room and uses each room once', () => {
    const waiting = [entry('a', null, 1), entry('b', null, 2), entry('c', null, 3)]

    expect(matchOffers(waiting, rooms)).toEqual([
      { entryId: 'a', roomId: 'r1' },
      { entryId: 'b', roomId: 'r2' },
    ])
  })

  it('respects queue order for the same room', () => {
    const waiting = [entry('a', 'Standar', 1), entry('b', null, 2)]

    expect(matchOffers(waiting, rooms)).toEqual([
      { entryId: 'a', roomId: 'r1' },
      { entryId: 'b', roomId: 'r2' },
    ])
  })

  it('returns nothing without free rooms or entries', () => {
    expect(matchOffers([entry('a', null, 1)], [])).toEqual([])
    expect(matchOffers([], rooms)).toEqual([])
  })
})
