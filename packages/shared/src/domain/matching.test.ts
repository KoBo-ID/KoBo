import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  ageBand,
  anchorDistanceKm,
  budgetFraction,
  containsContactInfo,
  hardFilter,
  LIFESTYLE_KEYS,
  LIFESTYLE_VALUES,
  lifestyleFieldScore,
  matchBand,
  matchScore,
  type LifestyleKey,
  type MatchInput,
} from './matching.ts'

const ANGGREK = { lat: -6.2017, lng: 106.7826 }
const KM_PER_DEG = 111.195
const PROPERTY_RUNS = 400

const bebas = {
  sleep: 'BEBAS',
  tidiness: 'BEBAS',
  smoking: 'BEBAS',
  guests: 'BEBAS',
  noise: 'BEBAS',
  social: 'BEBAS',
  study: 'BEBAS',
  ac: 'BEBAS',
  expenses: 'BEBAS',
} as const

const base: MatchInput = {
  gender: 'LAKI_LAKI',
  ...bebas,
  budgetMin: 1_000_000,
  budgetMax: 1_600_000,
  anchorLat: ANGGREK.lat,
  anchorLng: ANGGREK.lng,
  radiusKm: 3,
  moveInDate: '2026-02-01',
  durationMonths: 6,
  kosType: 'PUTRA',
  roomShare: 2,
}
const person = (overrides: Partial<MatchInput> = {}): MatchInput => {
  return { ...base, gender: 'LAKI_LAKI', ...overrides }
}

describe('matchScore: worked example', () => {
  const first = person({
    budgetMin: 1_000_000,
    budgetMax: 1_600_000,
    radiusKm: 3,
    moveInDate: '2026-02-01',
    durationMonths: 6,
    sleep: 'NORMAL',
    tidiness: 'RAPI',
    smoking: 'TIDAK_MEROKOK_TOLERAN',
    guests: 'BEBAS',
    noise: 'BEBAS',
    social: 'SEIMBANG',
    study: 'DI_KAMAR',
    ac: 'SELALU',
    expenses: 'BEBAS',
  })
  const second = person({
    budgetMin: 1_200_000,
    budgetMax: 2_000_000,
    radiusKm: 5,
    moveInDate: '2026-02-15',
    durationMonths: 12,
    anchorLat: ANGGREK.lat + 1.5 / KM_PER_DEG,
    sleep: 'NORMAL',
    tidiness: 'CUKUP',
    smoking: 'TIDAK_MEROKOK_TOLERAN',
    guests: 'JARANG',
    noise: 'TENANG',
    social: 'SEIMBANG',
    study: 'CAMPUR',
    ac: 'SELALU',
    expenses: 'PATUNGAN',
  })

  it('totals 58 and the parts add up to it', () => {
    const result = matchScore(first, second)

    expect(hardFilter(first, second)).toBeNull()
    expect(result.score).toBe(58)
    expect(result.parts.map((part) => part.key)).toEqual([
      'budget',
      'location',
      'moveIn',
      'duration',
      'lifestyle',
      'room',
    ])
    expect(result.parts.reduce((sum, part) => sum + part.points, 0)).toBe(58)
    expect(result.parts.map((part) => part.max)).toEqual([30, 25, 15, 10, 15, 5])
    expect(result.parts.map((part) => part.points)).toEqual([12, 13, 11, 5, 12, 5])
    expect(result.approximate).toBe(false)
    expect(result.parts.every((part) => part.reason.length > 0)).toBe(true)
  })

  it('is the same from the other side', () => {
    expect(matchScore(second, first)).toEqual(matchScore(first, second))
  })
})

describe('budget edge vectors', () => {
  const range = (min: number, max: number) => ({ budgetMin: min, budgetMax: max })

  it('two equal points pass and score 1', () => {
    const point = range(1_500_000, 1_500_000)

    expect(hardFilter(person(point), person(point))).toBeNull()
    expect(budgetFraction(point, point)).toBe(1)
  })

  it('touching ranges pass (overlap 0, floored to Rp 100k)', () => {
    const lower = range(1_000_000, 1_500_000)
    const upper = range(1_500_000, 2_000_000)

    expect(hardFilter(person(lower), person(upper))).toBeNull()
    expect(budgetFraction(lower, upper)).toBeCloseTo(100_000 / 1_000_000, 10)
  })

  it('a point inside a range passes', () => {
    const point = range(1_200_000, 1_200_000)
    const wide = range(1_000_000, 2_000_000)

    expect(hardFilter(person(point), person(wide))).toBeNull()
    expect(budgetFraction(point, wide)).toBeCloseTo(0.1, 10)
  })

  it('disjoint ranges are refused', () => {
    const lower = range(1_000_000, 1_400_000)
    const upper = range(1_500_000, 2_000_000)

    expect(hardFilter(person(lower), person(upper))).toBe('BUDGET')
  })
})

describe('location edge vectors', () => {
  it('radius 1 km: same anchor scores full points, d = r passes with 0 points', () => {
    const near = person({ radiusKm: 1 })
    const edge = person({ radiusKm: 1, anchorLat: ANGGREK.lat + 1 / KM_PER_DEG })
    const far = person({ radiusKm: 1, anchorLat: ANGGREK.lat + 1.2 / KM_PER_DEG })

    expect(matchScore(near, near).parts[1]?.points).toBe(25)
    expect(anchorDistanceKm(near, edge)).toBeCloseTo(1, 2)
    expect(hardFilter(near, far)).toBe('JARAK')
  })

  it('the smaller radius decides', () => {
    const wide = person({ radiusKm: 15 })
    const narrow = person({ radiusKm: 2, anchorLat: ANGGREK.lat + 3 / KM_PER_DEG })

    expect(hardFilter(wide, narrow)).toBe('JARAK')
  })
})

describe('lifestyle', () => {
  it('every cell of every field: equal 1, adjacent 0.5, opposite 0, BEBAS 0.75', () => {
    const scoreByGap = { 0: 1, 1: 0.5, 2: 0 }
    for (const key of LIFESTYLE_KEYS) {
      const values = LIFESTYLE_VALUES[key] as readonly string[]
      const levels = values.filter((value) => value !== 'BEBAS')
      for (const left of values) {
        for (const right of values) {
          const gap = Math.abs(levels.indexOf(left) - levels.indexOf(right)) as 0 | 1 | 2
          const isFlexible = left === 'BEBAS' || right === 'BEBAS'
          const expected = isFlexible ? 0.75 : scoreByGap[gap]

          expect(
            lifestyleFieldScore(key as LifestyleKey, left as never, right as never),
            `${key} ${left}/${right}`,
          ).toBe(expected)
        }
      }
    }
  })

  it('both all-BEBAS gives 11.25 of 15, flagged as approximate', () => {
    const result = matchScore(person(), person())
    const lifestyle = result.parts.find((part) => part.key === 'lifestyle')
    if (!lifestyle) {
      throw new Error('Expected lifestyle part in matchScore')
    }

    expect(lifestyle.points).toBeLessThan(15)
    expect(lifestyle.points).toBe(11)
    expect(lifestyle.reason).toBe('Gaya hidup belum banyak diisi.')
    expect(result.approximate).toBe(true)
  })

  it('a smoker and "tidak mau perokok" are refused, both ways', () => {
    const smoker = person({ smoking: 'MEROKOK' })
    const avoider = person({ smoking: 'TIDAK_MAU_PEROKOK' })
    const tolerant = person({ smoking: 'TIDAK_MEROKOK_TOLERAN' })

    expect(hardFilter(smoker, avoider)).toBe('MEROKOK')
    expect(hardFilter(avoider, smoker)).toBe('MEROKOK')
    expect(hardFilter(smoker, tolerant)).toBeNull()
  })
})

describe('gender and room', () => {
  it('different gender is refused first', () => {
    expect(hardFilter(person(), person({ gender: 'PEREMPUAN' }))).toBe('GENDER')
  })

  it('room part: roomShare and kos type, CAMPUR matches anything', () => {
    const roomPoints = (first: Partial<MatchInput>, second: Partial<MatchInput>) => {
      const roomPart = matchScore(person(first), person(second)).parts[5]
      if (!roomPart) {
        throw new Error('Expected room part in matchScore')
      }
      return roomPart.points
    }

    expect(roomPoints({}, {})).toBe(5)
    expect(roomPoints({ kosType: 'PUTRA' }, { kosType: 'CAMPUR' })).toBe(5)
    expect(roomPoints({ roomShare: 3 }, {})).toBeLessThan(5)
    expect(roomPoints({ kosType: 'PUTRA' }, { kosType: 'PUTRI' })).toBeGreaterThanOrEqual(2)
    expect(roomPoints({ roomShare: 3, kosType: 'PUTRA' }, { kosType: 'PUTRI' })).toBe(0)
  })
})

const arbBudget = fc
  .tuple(fc.integer({ min: 5, max: 30 }), fc.integer({ min: 0, max: 20 }))
  .map(([low, span]) => ({ budgetMin: low * 100_000, budgetMax: (low + span) * 100_000 }))
const arbDay = fc
  .integer({ min: 0, max: 200 })
  .map((offset) => new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10))
const arbInput: fc.Arbitrary<MatchInput> = fc
  .record({
    budget: arbBudget,
    latOffset: fc.double({ min: -0.05, max: 0.05, noNaN: true }),
    lngOffset: fc.double({ min: -0.05, max: 0.05, noNaN: true }),
    radiusKm: fc.integer({ min: 1, max: 15 }),
    moveInDate: arbDay,
    durationMonths: fc.integer({ min: 1, max: 12 }),
    kosType: fc.constantFrom(
      'CAMPUR',
      'PUTRA',
      'PUTRI',
    ) as fc.Arbitrary<MatchInput['kosType']>,
    roomShare: fc.constantFrom(2, 3),
    gender: fc.constantFrom(
      'LAKI_LAKI',
      'PEREMPUAN',
    ) as fc.Arbitrary<MatchInput['gender']>,
    sleep: fc.constantFrom(...LIFESTYLE_VALUES.sleep),
    tidiness: fc.constantFrom(...LIFESTYLE_VALUES.tidiness),
    smoking: fc.constantFrom(...LIFESTYLE_VALUES.smoking),
    guests: fc.constantFrom(...LIFESTYLE_VALUES.guests),
    noise: fc.constantFrom(...LIFESTYLE_VALUES.noise),
    social: fc.constantFrom(...LIFESTYLE_VALUES.social),
    study: fc.constantFrom(...LIFESTYLE_VALUES.study),
    ac: fc.constantFrom(...LIFESTYLE_VALUES.ac),
    expenses: fc.constantFrom(...LIFESTYLE_VALUES.expenses),
  })
  .map(({ budget, latOffset, lngOffset, ...rest }) => ({
    ...rest,
    ...budget,
    anchorLat: ANGGREK.lat + latOffset,
    anchorLng: ANGGREK.lng + lngOffset,
  }))

describe('matchScore properties', () => {
  it('is symmetric, an integer in 0..100, and the parts sum to the score', () => {
    fc.assert(
      fc.property(arbInput, arbInput, (first, second) => {
        const forward = matchScore(first, second)

        expect(matchScore(second, first)).toEqual(forward)
        expect(Number.isInteger(forward.score)).toBe(true)
        expect(forward.score).toBeGreaterThanOrEqual(0)
        expect(forward.score).toBeLessThanOrEqual(100)
        expect(forward.parts.reduce((sum, part) => sum + part.points, 0)).toBe(forward.score)
        for (const part of forward.parts) {
          expect(part.points).toBeGreaterThanOrEqual(0)
          expect(part.points).toBeLessThanOrEqual(part.max)
        }
      }),
      { numRuns: PROPERTY_RUNS },
    )
  })

  it('hardFilter is symmetric, and a refused pair still gets a bounded score', () => {
    fc.assert(
      fc.property(arbInput, arbInput, (first, second) => {
        const reason = hardFilter(first, second)

        expect(hardFilter(second, first)).toBe(reason)
        if (reason !== null) {
          const { score } = matchScore(first, second)
          expect(score).toBeGreaterThanOrEqual(0)
          expect(score).toBeLessThanOrEqual(100)
        }
      }),
      { numRuns: PROPERTY_RUNS },
    )
  })

  it('a profile matched with itself gets full marks on budget, location, move-in and duration', () => {
    fc.assert(
      fc.property(arbInput, (input) => {
        const result = matchScore(input, input)
        const leadingParts = result.parts.slice(0, 4)
        const leadingPoints = leadingParts.map((part) => part.points)

        expect(leadingPoints).toEqual([30, 25, 15, 10])
      }),
    )
  })

  it('widening a range that already contains the other never raises the budget part', () => {
    fc.assert(
      fc.property(
        arbBudget,
        arbBudget,
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        (first, second, left, right) => {
          const inner = {
            budgetMin: Math.max(first.budgetMin, Math.min(first.budgetMax, second.budgetMin)),
            budgetMax: Math.min(first.budgetMax, Math.max(first.budgetMin, second.budgetMax)),
          }
          const wide = {
            budgetMin: first.budgetMin - left * 100_000,
            budgetMax: first.budgetMax + right * 100_000,
          }

          expect(budgetFraction(wide, inner)).toBeLessThanOrEqual(
            budgetFraction(first, inner) + 1e-12,
          )
        },
      ),
      { numRuns: PROPERTY_RUNS },
    )
  })
})

describe('matchBand', () => {
  it('cuts at 75 and 50', () => {
    const bands = [100, 75, 74, 50, 49, 0].map(matchBand)

    expect(bands).toEqual([
      'COCOK_BANGET',
      'COCOK_BANGET',
      'CUKUP_COCOK',
      'CUKUP_COCOK',
      'MUNGKIN_COCOK',
      'MUNGKIN_COCOK',
    ])
  })
})

describe('ageBand', () => {
  const now = new Date('2026-11-21T00:00:00Z')

  it('buckets by calendar-year difference and never returns the exact age', () => {
    expect(ageBand(2010, now)).toBe('<18')
    expect(ageBand(2008, now)).toBe('18-20')
    expect(ageBand(2006, now)).toBe('18-20')
    expect(ageBand(2005, now)).toBe('21-23')
    expect(ageBand(2003, now)).toBe('21-23')
    expect(ageBand(2002, now)).toBe('24-26')
    expect(ageBand(2000, now)).toBe('24-26')
    expect(ageBand(1999, now)).toBe('27+')
  })
})

describe('containsContactInfo', () => {
  it.each([
    '0812 3456 7890',
    '08123456789',
    'hubungi +62 812-3456-7890 ya',
    'wa 0812-3456-789',
    '0812.3456.7890',
    '628123456789',
    'kirim ke budi@mail.com',
    'cek https://instagram.com/budi',
    'www.contoh.id',
    'chat wa.me/62812345678',
    'ig saya @budi_kos',
    'telegram t.me/budi',
  ])('flags %s', (text) => {
    expect(containsContactInfo(text)).toBe(true)
  })

  it.each([
    'Halo, saya mahasiswa semester 3, suka tenang.',
    'Budget Rp 1.500.000 - 2.000.000 per bulan',
    'Budget 1500000 - 2000000',
    'Pindah 1 Februari 2026, 6 bulan',
    'Kamar 3x4 lantai 2, 08:00 bangun',
    '2026-11-21',
    'Ketemu jam 19.30 di kampus',
    'Ada 2 orang, kos Rp 1,5 jt',
    '',
  ])('allows %s', (text) => {
    expect(containsContactInfo(text)).toBe(false)
  })
})
