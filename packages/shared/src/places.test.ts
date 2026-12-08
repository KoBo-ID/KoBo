import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  isPhoneLike,
  isUrlLike,
  modeFor,
  motorMinutes,
  PLACE_CATEGORIES,
  placeCategory,
  rankPlaces,
  walkMinutes,
  type RankablePlace,
} from './places.ts'

function requireCategory(id: string) {
  const category = placeCategory(id)
  if (!category) {
    throw new Error(`Expected place category ${id}`)
  }
  return category
}

const food = requireCategory('food')
const makePlace = (
  id: string,
  distanceM: number,
  extra: Partial<RankablePlace> = {},
): RankablePlace => {
  return { id, name: `Tempat ${id}`, brand: null, score: 3, distanceM, ...extra }
}
const collectIds = (ranked: { primary: RankablePlace[]; more: RankablePlace[] }) => {
  return [...ranked.primary, ...ranked.more].map((item) => item.id)
}

describe('estimates', () => {
  it('walks 80 m/min and rides 400 m/min, at least one minute', () => {
    expect(walkMinutes(400)).toBe(5)
    expect(motorMinutes(2000)).toBe(5)
    expect(walkMinutes(0)).toBe(1)
  })

  it('campus switches to motor beyond 1.5 km, hospital is always motor, food always walk', () => {
    expect(modeFor('campus', 1200)).toBe('walk')
    expect(modeFor('campus', 1800)).toBe('motor')
    expect(modeFor('hospital', 100)).toBe('motor')
    expect(modeFor('food', 900)).toBe('walk')
  })

  it('every category has primary < more and a positive cap', () => {
    for (const category of PLACE_CATEGORIES) {
      expect(category.primaryRadius).toBeLessThan(category.moreRadius)
      expect(category.cap).toBeGreaterThan(0)
    }
  })
})

describe('rankPlaces', () => {
  it('drops unnamed places and those beyond the show-more radius', () => {
    const ranked = rankPlaces(
      [
        makePlace('a', 100),
        makePlace('b', 200, { name: null }),
        makePlace('c', 200, { name: '  ' }),
        makePlace('far', 5000),
      ],
      food,
    )

    expect(collectIds(ranked)).toEqual(['a'])
  })

  it('puts places inside the primary radius first, the rest in show-more, each capped', () => {
    const near = Array.from({ length: 8 }, (_, index) => makePlace(`n${index}`, 50 + index * 10))
    const mid = Array.from({ length: 8 }, (_, index) => makePlace(`m${index}`, 600 + index * 10))

    const ranked = rankPlaces([...mid, ...near], food)

    expect(ranked.primary).toHaveLength(5)
    expect(ranked.primary.every((item) => item.distanceM <= 500)).toBe(true)
    expect(ranked.more).toHaveLength(5)
    expect(new Set(collectIds(ranked)).size).toBe(10)
  })

  it('allows at most two places per brand', () => {
    const branded = [1, 2, 3, 4].map((index) => {
      return makePlace(`b${index}`, 100 * index, { brand: 'Indomaret' })
    })

    const ranked = rankPlaces(
      [...branded, makePlace('other', 350)],
      requireCategory('minimarket'),
    )

    expect(ranked.primary.filter((item) => item.brand === 'Indomaret')).toHaveLength(2)
    expect(ranked.primary.map((item) => item.id)).toContain('other')
  })

  it('shows one copy of a business that two sources both list (same name, almost the same distance)', () => {
    const ranked = rankPlaces(
      [
        makePlace('osm1', 100, { name: 'Warung Bu Sri' }),
        makePlace('ovt1', 120, { name: 'warung  bu sri!' }),
        makePlace('other', 140, { name: 'Warung Bu Sri' }),
        makePlace('far-same-name', 400, { name: 'Warung Bu Sri' }),
      ],
      food,
    )

    expect(ranked.primary.map((item) => item.id)).toEqual(['osm1', 'far-same-name'])
  })

  it('lets a higher score beat a slightly nearer place', () => {
    const ranked = rankPlaces(
      [
        makePlace('near', 100, { score: 0 }),
        makePlace('good', 110, { score: 6 }),
      ],
      food,
    )

    expect(ranked.primary[0]?.id).toBe('good')
  })

  it('never returns more than 2 * cap and never repeats an id', () => {
    const row = fc.record({
      distance: fc.integer({ min: 0, max: 9000 }),
      score: fc.integer({ min: 0, max: 6 }),
      isNamed: fc.boolean(),
      brand: fc.constantFrom(null, 'a', 'b'),
    })
    fc.assert(
      fc.property(fc.array(row, { maxLength: 80 }), (rows) => {
        const places = rows.map((item, index) => {
          return makePlace(`p${index}`, item.distance, {
            score: item.score,
            name: item.isNamed ? 'x' : null,
            brand: item.brand,
          })
        })

        const ranked = rankPlaces(places, food)
        const ids = collectIds(ranked)

        expect(ids.length).toBeLessThanOrEqual(2 * food.cap)
        expect(new Set(ids).size).toBe(ids.length)
        expect(ranked.primary.every((item) => item.distanceM <= food.primaryRadius)).toBe(true)
      }),
    )
  })
})

describe('owner text guards', () => {
  it('spots phone numbers however they are written', () => {
    const phones = [
      '0812-3456-7890',
      '+62 812 3456 7890',
      'hubungi 08123456789',
      '(021) 5551234',
      '62 812 3456 789',
    ]
    const plain = ['Warung Bu Sri', 'Lantai 3 no 12', 'buka jam 6 sampai 22']
    for (const text of phones) {
      expect(isPhoneLike(text)).toBe(true)
    }
    for (const text of plain) {
      expect(isPhoneLike(text)).toBe(false)
    }
  })

  it('spots links and handles', () => {
    const links = [
      'https://wa.me/62812',
      'www.toko.com',
      'cek toko.id',
      'ig @warungsri',
      'wa.me/6281',
    ]
    const plain = ['Warung Bu Sri', 'Toko Jaya, Jl. Merdeka no. 5', 'Kopi 24 jam']
    for (const text of links) {
      expect(isUrlLike(text)).toBe(true)
    }
    for (const text of plain) {
      expect(isUrlLike(text)).toBe(false)
    }
  })
})
