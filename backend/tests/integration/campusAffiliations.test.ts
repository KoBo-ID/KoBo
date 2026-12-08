import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { caller, callerFor, newStudent, prisma } from '../helpers.ts'
import { err, verifyAtCampus } from './gap-helpers.ts'

beforeEach(() => resetDb(prisma))

describe('campus.affiliations', () => {
  it('is public and lists the active partner campuses with label and short name', async () => {
    const list = await caller.campus.affiliations()

    expect(list.map((affiliation) => affiliation.campusId)).toEqual(
      expect.arrayContaining(['binus']),
    )
    for (const affiliation of list) {
      expect(affiliation.label).toBeTruthy()
      expect(affiliation.shortName).toBeTruthy()
    }
  })

  it('omits inactive rows and returns [] when none is active', async () => {
    await prisma.campusAffiliation.updateMany({
      where: { campusId: 'binus' },
      data: { active: false },
    })
    const remaining = await caller.campus.affiliations()
    expect(remaining.map((affiliation) => affiliation.campusId)).not.toContain('binus')

    await prisma.campusAffiliation.updateMany({ data: { active: false } })
    expect(await caller.campus.affiliations()).toEqual([])
  })
})

describe('campus.myDiscountStatus', () => {
  it('refuses a signed-out caller', async () => {
    expect((await err(caller.campus.myDiscountStatus()))?.code).toBe('UNAUTHORIZED')
  })

  it('reports an unverified student', async () => {
    const student = await newStudent()
    expect(await callerFor(student.id).campus.myDiscountStatus()).toEqual({
      campusId: null,
      campusName: null,
      affiliated: false,
      verified: false,
    })
  })

  it('reports a verified student at a partner campus as affiliated with institution name', async () => {
    const student = await newStudent()
    await verifyAtCampus(student.id, 'binus-anggrek')

    const status = await callerFor(student.id).campus.myDiscountStatus()

    expect(status).toMatchObject({
      campusId: 'binus-anggrek',
      campusName: 'BINUS University',
      affiliated: true,
      verified: true,
    })
  })

  it('institution search returns only BINUS University, never location-specific BINUS branches', async () => {
    const institutions = await caller.campus.search({ q: 'binus', scope: 'institution' })
    const locations = await caller.campus.search({ q: 'binus', scope: 'location' })

    expect(institutions.map((campus) => ({ id: campus.id, name: campus.name }))).toEqual([
      { id: 'binus', name: 'BINUS University' },
    ])
    expect(locations.some((campus) => campus.id === 'binus')).toBe(false)
  })

  it('reports a verified student at a non-partner campus as not affiliated', async () => {
    const student = await newStudent()
    await verifyAtCampus(student.id, 'ui-depok')

    const status = await callerFor(student.id).campus.myDiscountStatus()

    expect(status).toMatchObject({ campusId: 'ui-depok', affiliated: false, verified: true })
  })

  it('is not affiliated once the verification has expired', async () => {
    const student = await newStudent()
    await verifyAtCampus(student.id, 'binus-syahdan', new Date(Date.now() - 86_400_000))

    const status = await callerFor(student.id).campus.myDiscountStatus()

    expect(status).toMatchObject({ campusId: 'binus-syahdan', affiliated: false, verified: false })
  })
})
