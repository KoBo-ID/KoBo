import { describe, expect, it } from 'vitest'

import {
  CAMPUS_CATALOG,
  branchById,
  groupOfBranch,
  normalizeCampusText,
  searchCampuses,
} from './campuses.ts'
import { FEATURED_CAMPUSES } from './featuredCampuses.ts'

const TRUSTED_CAMPUS_IDS = [
  'binus-syahdan',
  'binus-anggrek',
  'binus-kijang',
  'ui-depok',
  'itb-ganesha',
  'ipb-dramaga',
  'umn-gading-serpong',
  'president-university',
  'undip-tembalang',
  'ugm-bulaksumur',
  'uns-kentingan',
  'its-sukolilo',
  'ub-malang',
  'untirta-serang',
  'unsil-tasikmalaya',
  'unsoed-purwokerto',
  'uksw-salatiga',
  'unej-jember',
]

const PROVINCE_BOUNDS: Record<string, [number, number, number, number]> = {
  'DKI Jakarta': [-6.5, -5.8, 106.5, 107.2],
  Banten: [-7, -5.5, 105, 107],
  'Jawa Barat': [-8.2, -5.8, 106, 109.2],
  'Jawa Tengah': [-8.5, -6, 108.3, 111.8],
  'DI Yogyakarta': [-8.4, -7.2, 109.8, 111],
  'Jawa Timur': [-9, -6, 110, 115.5],
}

const searchShortNames = (query: string) =>
  searchCampuses(query).map(({ group }) => group.shortName)
const searchBranchIds = (query: string) => searchCampuses(query).map(({ branch }) => branch.id)

describe('featured campuses', () => {
  it('only lists branches that exist and have trusted coordinates', () => {
    for (const { id, label } of FEATURED_CAMPUSES) {
      const branch = branchById(id)
      const group = groupOfBranch(id)

      expect(branch).toBeDefined()
      expect(group).toBeDefined()
      expect(TRUSTED_CAMPUS_IDS).toContain(id)

      if (!group) {
        throw new Error(`Expected campus group for branch ${id}`)
      }

      expect(label.startsWith(group.shortName)).toBe(true)
    }
  })
})

describe('campus catalog and matching', () => {
  it('keeps unique ids and valid Java coordinates', () => {
    const groupIds = CAMPUS_CATALOG.map(({ id }) => id)
    const allBranches = CAMPUS_CATALOG.flatMap(({ branches }) => branches)
    const branchIds = allBranches.map(({ id }) => id)
    const aliasOwners = new Map<string, string>()

    expect(new Set(groupIds).size).toBe(groupIds.length)
    expect(new Set(branchIds).size).toBe(branchIds.length)

    for (const group of CAMPUS_CATALOG) {
      expect(group.branches.length).toBeGreaterThan(0)
      expect(group.aliases.every((alias) => alias && alias === alias.toLowerCase())).toBe(true)

      for (const alias of group.aliases) {
        const key = normalizeCampusText(alias)

        expect(aliasOwners.has(key) && aliasOwners.get(key) !== group.id).toBe(false)
        aliasOwners.set(key, group.id)
      }

      for (const item of group.branches) {
        const [south, north, west, east] = PROVINCE_BOUNDS[item.province]
        const isWithinLat = item.lat >= south && item.lat <= north
        const isWithinLng = item.lng >= west && item.lng <= east

        expect(Number.isFinite(item.lat) && item.lat >= -9 && item.lat <= -5).toBe(true)
        expect(Number.isFinite(item.lng) && item.lng >= 105 && item.lng <= 115).toBe(true)
        expect(isWithinLat && isWithinLng).toBe(true)
      }
    }

    for (const id of TRUSTED_CAMPUS_IDS) {
      expect(branchIds).toContain(id)
    }
  })

  it('matches campus names, abbreviations and branch locations', () => {
    expect(searchBranchIds('binus')).toHaveLength(9)
    expect(searchShortNames('binus').every((name) => name === 'BINUS')).toBe(true)
    expect(searchShortNames('itb')).toEqual(['ITB'])
    expect(searchShortNames('institut teknologi bandung')).toEqual(['ITB'])
    expect(searchShortNames('bina nusantara').every((name) => name === 'BINUS')).toBe(true)
    expect(searchBranchIds('ui')).toContain('ui-depok')
    expect(searchBranchIds('ui')).toContain('ui-salemba')
    expect(searchShortNames('ui')).not.toContain('Gunadarma')
    expect(searchShortNames('ui')).not.toContain('Unsil')
    expect(searchShortNames('its')).toEqual(['ITS'])
    expect(searchShortNames('ub')).toEqual(['UB'])
    expect(searchBranchIds('alam sutera')).toContain('binus-alam-sutera')
    expect(searchBranchIds('tembalang')).toContain('undip-tembalang')
    expect(searchCampuses('teknologi').length).toBeLessThanOrEqual(8)
    expect(searchCampuses('teknologi').length).toBeGreaterThan(1)
    expect(searchCampuses('banten')).toEqual([])
    expect(searchCampuses('zzzz')).toEqual([])
    expect(searchShortNames('Gadjah Mada')).toContain('UGM')
    expect(searchCampuses('ÃœNAIR').length).toBeGreaterThan(0)
    expect(searchCampuses('a')).toEqual([])
  })
})
