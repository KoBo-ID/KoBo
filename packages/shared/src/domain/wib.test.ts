import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  addDays,
  addMonths,
  compareDates,
  formatDateID,
  formatDateTimeWIB,
  todayWIB,
} from './wib.ts'

const WIB_OFFSET_MILLIS = 7 * 3600_000

const dateArb = fc
  .date({
    min: new Date('2000-01-01T00:00:00Z'),
    max: new Date('2100-01-01T00:00:00Z'),
    noInvalidDate: true,
  })
  .map((date) => date.toISOString().slice(0, 10))

describe('todayWIB', () => {
  it('uses UTC+7', () => {
    expect(todayWIB(new Date('2026-10-15T16:59:59.999Z'))).toBe('2026-10-15')
    expect(todayWIB(new Date('2026-10-15T17:00:00.000Z'))).toBe('2026-10-16')
  })

  it('crosses year boundary', () => {
    expect(todayWIB(new Date('2026-12-31T17:00:00Z'))).toBe('2027-01-01')
  })

  it('matches a plain +7h shift for any instant', () => {
    fc.assert(
      fc.property(
        fc.date({ min: new Date('2000-01-01'), max: new Date('2100-01-01'), noInvalidDate: true }),
        (date) => {
          const shifted = new Date(date.getTime() + WIB_OFFSET_MILLIS)

          expect(todayWIB(date)).toBe(shifted.toISOString().slice(0, 10))
        },
      ),
    )
  })
})

describe('compareDates', () => {
  it('orders strings', () => {
    expect(compareDates('2026-01-01', '2026-01-02')).toBeLessThan(0)
    expect(compareDates('2026-01-02', '2026-01-01')).toBeGreaterThan(0)
    expect(compareDates('2026-01-01', '2026-01-01')).toBe(0)
  })
})

describe('addDays', () => {
  it('handles month and year rollover and leap years', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('is invertible and monotonic', () => {
    fc.assert(
      fc.property(dateArb, fc.integer({ min: -1000, max: 1000 }), (date, days) => {
        expect(addDays(addDays(date, days), -days)).toBe(date)
        expect(Math.sign(compareDates(addDays(date, days), date))).toBe(Math.sign(days))
      }),
    )
  })
})

describe('addMonths', () => {
  it('adds months and clamps to month end', () => {
    expect(addMonths('2026-01-15', 1)).toBe('2026-02-15')
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29')
    expect(addMonths('2026-11-30', 3)).toBe('2027-02-28')
    expect(addMonths('2026-03-10', -3)).toBe('2025-12-10')
  })

  it('keeps a valid date and moves the right number of months', () => {
    const monthIndex = (text: string) => Number(text.slice(0, 4)) * 12 + Number(text.slice(5, 7))
    fc.assert(
      fc.property(dateArb, fc.integer({ min: -60, max: 60 }), (date, months) => {
        const result = addMonths(date, months)

        expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        expect(monthIndex(result) - monthIndex(date)).toBe(months)
        expect(Number(result.slice(8))).toBeLessThanOrEqual(Number(date.slice(8)))
      }),
    )
  })
})

describe('formatDateID and formatDateTimeWIB', () => {
  it('formats YYYY-MM-DD as Indonesian long date and rejects invalid dates', () => {
    expect(formatDateID('2026-11-26')).toBe('26 November 2026')
    expect(formatDateID('2026-01-05')).toBe('5 Januari 2026')
    expect(formatDateID('2026-08-17')).toBe('17 Agustus 2026')
    expect(formatDateID('2026-02-30')).toBeNull()
    expect(formatDateID('bad')).toBeNull()
  })

  it('formats ISO timestamps in WIB as "<day> <Month> <year> pukul HH.mm WIB"', () => {
    expect(formatDateTimeWIB('2026-11-26T07:30:00.000Z')).toBe('26 November 2026 pukul 14.30 WIB')
    expect(formatDateTimeWIB('2026-11-25T18:15:00.000Z')).toBe('26 November 2026 pukul 01.15 WIB')
    expect(formatDateTimeWIB('not-a-date')).toBeNull()
  })
})
