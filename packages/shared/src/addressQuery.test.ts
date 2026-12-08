import { describe, expect, it } from 'vitest'

import { addressCandidates, cleanPart } from './addressQuery.ts'

describe('addressCandidates', () => {
  it('cleans admin words and numbering, then drops the most specific parts one by one', () => {
    const candidates = addressCandidates(
      'Cluster Fluorite Blok FB No.27 Summarecon Serpong, Kelurahan Pakulonan Barat, Kecamatan Kelapa Dua, Tangerang',
    )
    const fallbackCandidates = candidates.slice(1)
    const areAllArea = fallbackCandidates.every((candidate) => candidate.precision === 'area')

    expect(candidates[0]).toEqual({
      query: 'Cluster Fluorite Summarecon Serpong, Pakulonan Barat, Kelapa Dua, Tangerang',
      precision: 'exact',
    })
    expect(candidates.map((candidate) => candidate.query)).toContain(
      'Pakulonan Barat, Kelapa Dua, Tangerang',
    )
    expect(areAllArea).toBe(true)
  })

  it('handles RT/RW, postal codes and a single-part address', () => {
    expect(cleanPart('Jl. KH. Syahdan No. 28, RT 02/RW 11')).toBe('Jl. KH. Syahdan')
    expect(cleanPart('Kecamatan Palmerah 11480')).toBe('Palmerah')
    expect(addressCandidates('Jl. Melati 3')).toEqual([
      { query: 'Jl. Melati 3', precision: 'exact' },
    ])
  })

  it('never returns more than max candidates and no duplicates', () => {
    const candidates = addressCandidates('a, b, c, d, e, f, g', 3)

    expect(candidates).toHaveLength(3)
    expect(new Set(candidates.map((candidate) => candidate.query)).size).toBe(3)
  })

  it('returns nothing for empty input', () => {
    expect(addressCandidates('  , ')).toEqual([])
  })
})
