import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { isAffiliatedCampus } from './affiliation.ts'

const affiliatedIds = new Set(['binus-syahdan', 'binus'])

describe('isAffiliatedCampus', () => {
  it('is false without a campus', () => {
    expect(isAffiliatedCampus(null, affiliatedIds)).toBe(false)
  })

  it('is true on an id hit', () => {
    expect(isAffiliatedCampus({ id: 'binus-syahdan', parentId: null }, affiliatedIds)).toBe(true)
  })

  it('is true when only the parent is affiliated', () => {
    expect(isAffiliatedCampus({ id: 'branch-x', parentId: 'binus' }, affiliatedIds)).toBe(true)
  })

  it('is false on a miss, with or without a parent', () => {
    expect(isAffiliatedCampus({ id: 'ui-depok', parentId: null }, affiliatedIds)).toBe(false)
    expect(isAffiliatedCampus({ id: 'ui-x', parentId: 'ui' }, affiliatedIds)).toBe(false)
  })

  it('is false for any campus against an empty set (property)', () => {
    const parentIds = fc.option(fc.string(), { nil: null })
    fc.assert(
      fc.property(fc.string(), parentIds, (id, parentId) => {
        return !isAffiliatedCampus({ id, parentId }, new Set())
      }),
    )
  })

  it('is true whenever the id or parent is in the set (property)', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), fc.boolean(), (id, other, isViaParent) => {
        const campus = isViaParent ? { id: other, parentId: id } : { id, parentId: null }
        return isAffiliatedCampus(campus, new Set([id]))
      }),
    )
  })
})
