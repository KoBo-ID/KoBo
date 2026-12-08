import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { averageLatLng, formatDistance, haversineMeters, parseCoordinates } from './geo.ts'

const point = fc.record({
  lat: fc.double({ min: -90, max: 90, noNaN: true }),
  lng: fc.double({ min: -180, max: 180, noNaN: true }),
})

describe('haversineMeters', () => {
  it('known distance: Monas to Bundaran HI is about 2.2 km', () => {
    const distance = haversineMeters(
      { lat: -6.1754, lng: 106.8272 },
      { lat: -6.195, lng: 106.823 },
    )

    expect(distance).toBeGreaterThan(2000)
    expect(distance).toBeLessThan(2400)
  })

  it('property: zero to self, symmetric, non-negative', () => {
    fc.assert(
      fc.property(point, point, (first, second) => {
        expect(haversineMeters(first, first)).toBe(0)
        expect(haversineMeters(first, second)).toBe(haversineMeters(second, first))
        expect(haversineMeters(first, second)).toBeGreaterThanOrEqual(0)
      }),
    )
  })
})

describe('formatDistance', () => {
  it('formats meters and km', () => {
    expect(formatDistance(450)).toBe('450 m')
    expect(formatDistance(1500)).toBe('1,5 km')
    expect(formatDistance(12000)).toBe('12 km')
    expect(formatDistance(-5)).toBe('0 m')
  })
})

describe('averageLatLng', () => {
  it('null for empty, mean otherwise', () => {
    expect(averageLatLng([])).toBeNull()
    expect(averageLatLng([{ lat: 0, lng: 0 }, { lat: 2, lng: 4 }])).toEqual({ lat: 1, lng: 2 })
  })

  it('property: average latitude lies within bounds', () => {
    fc.assert(
      fc.property(fc.array(point, { minLength: 1, maxLength: 20 }), (points) => {
        const mean = averageLatLng(points)
        if (!mean) {
          throw new Error('Expected non-empty points to have an average')
        }
        const latitudes = points.map((item) => item.lat)

        expect(mean.lat).toBeGreaterThanOrEqual(Math.min(...latitudes) - 1e-9)
        expect(mean.lat).toBeLessThanOrEqual(Math.max(...latitudes) + 1e-9)
      }),
    )
  })
})

describe('parseCoordinates', () => {
  it('reads plain coordinates and Google Maps links', () => {
    const expected = { lat: -6.2437, lng: 106.6291 }

    expect(parseCoordinates('-6.2008, 106.7861')).toEqual({ lat: -6.2008, lng: 106.7861 })
    expect(
      parseCoordinates('https://www.google.com/maps/place/Kos/@-6.2437,106.6291,17z/data=!3m1'),
    ).toEqual(expected)
    expect(
      parseCoordinates('https://www.google.com/maps/place/x/data=!3d-6.2437!4d106.6291'),
    ).toEqual(expected)
    expect(parseCoordinates('https://maps.google.com/?q=-6.2437,106.6291')).toEqual(expected)
  })

  it('rejects text without a point, swapped values and places outside Indonesia', () => {
    expect(parseCoordinates('Jl. Melati No. 3')).toBeNull()
    expect(parseCoordinates('106.7861, -6.2008')).toBeNull()
    expect(parseCoordinates('51.5, -0.12')).toBeNull()
    expect(parseCoordinates('https://maps.app.goo.gl/abc123')).toBeNull()
  })
})
