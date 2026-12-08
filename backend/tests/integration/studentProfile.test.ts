import { TERMS_VERSION, addDays, todayWIB } from '@kobo/shared/domain'
import type { TRPCError } from '@trpc/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { approveApplication, callerFor, newStudent, prisma, vacantRoom } from '../helpers.ts'

const EMERGENCY_CONTACT = {
  name: 'Ibu Sari',
  relation: 'Ibu',
  phone: '0812 3456 7890',
  consent: true as const,
}

beforeEach(() => resetDb(prisma))

afterEach(() => {
  delete process.env.REQUIRE_PROFILE_CONSENTS
})

async function getErrorCode(promise: Promise<unknown>) {
  try {
    await promise
    return undefined
  } catch (error: unknown) {
    return (error as TRPCError).code
  }
}

function applyToRoom(userId: string, roomId: string) {
  return callerFor(userId).application.create(
    { roomId, startDate: addDays(todayWIB(new Date()), 3), durationMonths: 3 },
  )
}

describe('emergency contact and terms', () => {
  it('stores the contact only with consent, shows it in auth.me, and can withdraw it', async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    expect((await studentCaller.auth.me())?.emergencyContact).toBeNull()
    expect(
      await getErrorCode(
        studentCaller.auth.updateEmergencyContact(
          { ...EMERGENCY_CONTACT, consent: false as never },
        ),
      ),
    ).toBe('BAD_REQUEST')

    await studentCaller.auth.updateEmergencyContact(EMERGENCY_CONTACT)
    expect((await studentCaller.auth.me())?.emergencyContact).toEqual(
      { name: 'Ibu Sari', relation: 'Ibu', phone: '0812 3456 7890' },
    )
    const savedUser = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(savedUser.emergencyContactConsentAt).not.toBeNull()

    await studentCaller.auth.clearEmergencyContact()
    const clearedUser = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(
      [
        clearedUser.emergencyContactName,
        clearedUser.emergencyContactPhone,
        clearedUser.emergencyContactConsentAt,
      ],
    ).toEqual([null, null, null])
  })

  it('refuses a stale terms version and records the current one', async () => {
    const student = await newStudent()
    const studentCaller = callerFor(student.id)

    expect((await studentCaller.auth.me())?.termsCurrent).toBe(false)
    expect(await getErrorCode(studentCaller.auth.acceptTerms({ version: 'lama' }))).toBe('CONFLICT')

    await studentCaller.auth.acceptTerms({ version: TERMS_VERSION })
    expect((await studentCaller.auth.me())?.termsCurrent).toBe(true)
    const updatedUser = await prisma.user.findUniqueOrThrow({ where: { id: student.id } })
    expect(updatedUser.termsAcceptedAt).not.toBeNull()
  })

  it('application.create needs the contact and the current terms when consents are required', async () => {
    process.env.REQUIRE_PROFILE_CONSENTS = '1'
    const student = await newStudent()
    const room = await vacantRoom()

    expect(await getErrorCode(applyToRoom(student.id, room.id))).toBe('PRECONDITION_FAILED')

    await callerFor(student.id).auth.updateEmergencyContact(EMERGENCY_CONTACT)
    expect(await getErrorCode(applyToRoom(student.id, room.id))).toBe('PRECONDITION_FAILED')

    await callerFor(student.id).auth.acceptTerms({ version: TERMS_VERSION })
    expect((await applyToRoom(student.id, room.id)).status).toBe('PENDING')

    delete process.env.REQUIRE_PROFILE_CONSENTS
    const otherStudent = await newStudent()
    const secondRoom = await vacantRoom(1)
    expect((await applyToRoom(otherStudent.id, secondRoom.id)).status).toBe('PENDING')
  })

  it('becomeOwner stores a self-declared ownership type', async () => {
    const student = await newStudent()

    await callerFor(student.id).owner.becomeOwner(
      { phone: '081234567890', ownershipType: 'PENGELOLA_KUASA' },
    )

    const ownerProfile = await prisma.ownerProfile.findUniqueOrThrow(
      { where: { userId: student.id } },
    )
    expect(ownerProfile.ownershipType).toBe('PENGELOLA_KUASA')
    expect(ownerProfile.ownershipDeclaredAt).not.toBeNull()
  })
})

describe('owner.tenant.tenantProfile', () => {
  async function createTenantProfileFixture() {
    const room = await vacantRoom()
    const kos = await prisma.kos.findUniqueOrThrow(
      { where: { id: room.kosId }, include: { owner: true } },
    )
    const student = await newStudent()
    await prisma.user.update({
      where: { id: student.id },
      data: {
        phone: '081200000001',
        campus: 'BINUS',
        emergencyContactName: 'Pak Budi',
        emergencyContactRelation: 'Ayah',
        emergencyContactPhone: '081200000002',
        emergencyContactConsentAt: new Date(),
      },
    })
    const application = await applyToRoom(student.id, room.id)
    const stranger = await prisma.ownerProfile.findFirstOrThrow(
      { where: { id: { not: kos.ownerId } } },
    )

    return {
      room,
      kos,
      student,
      application,
      ownerUserId: kos.owner.userId,
      strangerUserId: stranger.userId,
    }
  }

  it('hides phone and emergency contact until the application is approved, and audits each view', async () => {
    const fixture = await createTenantProfileFixture()
    const ownerCaller = callerFor(fixture.ownerUserId)

    const pendingProfile = await ownerCaller.owner.tenant.tenantProfile(
      { kosId: fixture.kos.id, applicationId: fixture.application.id },
    )

    expect(pendingProfile).toMatchObject(
      {
        name: fixture.student.name,
        campus: 'BINUS',
        phone: null,
        emergencyContact: null,
        accepted: false,
        basis: 'APPLICATION',
      },
    )

    await ownerCaller.application.decide(
      { kosId: fixture.kos.id, applicationId: fixture.application.id, decision: 'APPROVE' },
    )
    const approvedProfile = await ownerCaller.owner.tenant.tenantProfile(
      { kosId: fixture.kos.id, applicationId: fixture.application.id },
    )

    expect(approvedProfile).toMatchObject(
      {
        phone: '081200000001',
        accepted: true,
        emergencyContact: { name: 'Pak Budi', relation: 'Ayah', phone: '081200000002' },
      },
    )
    expect(
      await prisma.tenantProfileView.count(
        { where: { ownerUserId: fixture.ownerUserId, tenantUserId: fixture.student.id } },
      ),
    ).toBe(2)
  })

  it('hides a contact the student never consented to', async () => {
    const fixture = await createTenantProfileFixture()
    await prisma.user.update(
      { where: { id: fixture.student.id }, data: { emergencyContactConsentAt: null } },
    )
    const ownerCaller = callerFor(fixture.ownerUserId)

    await ownerCaller.application.decide(
      { kosId: fixture.kos.id, applicationId: fixture.application.id, decision: 'APPROVE' },
    )
    const profile = await ownerCaller.owner.tenant.tenantProfile(
      { kosId: fixture.kos.id, applicationId: fixture.application.id },
    )

    expect(profile.emergencyContact).toBeNull()
  })

  it('refuses the owner of another kos and a foreign application id', async () => {
    const fixture = await createTenantProfileFixture()
    const otherKos = await prisma.kos.findFirstOrThrow(
      { where: { ownerId: { not: fixture.kos.ownerId } } },
    )

    expect(
      await getErrorCode(
        callerFor(fixture.strangerUserId).owner.tenant.tenantProfile(
          { kosId: fixture.kos.id, applicationId: fixture.application.id },
        ),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await getErrorCode(
        callerFor(fixture.strangerUserId).owner.tenant.tenantProfile(
          { kosId: otherKos.id, applicationId: fixture.application.id },
        ),
      ),
    ).toBe('NOT_FOUND')
    expect(await prisma.tenantProfileView.count()).toBe(0)
  })

  it('counts payment punctuality across the tenant history', async () => {
    const student = await newStudent()
    const room = await vacantRoom()
    const approved = await approveApplication(student.id, room.id)
    const kos = await prisma.kos.findUniqueOrThrow(
      { where: { id: room.kosId }, include: { owner: true } },
    )
    const ownerCaller = callerFor(kos.owner.userId)

    const profile = await ownerCaller.owner.tenant.tenantProfile(
      { kosId: kos.id, tenancyId: approved.tenancyId },
    )

    expect(profile.basis).toBe('TENANCY')
    expect(profile.payments).toEqual({ onTime: 0, late: 0, overdue: 0 })

    await prisma.invoice.update(
      {
        where: { id: approved.invoiceId },
        data: { dueDate: new Date(`${addDays(todayWIB(new Date()), -3)}T00:00:00Z`) },
      },
    )
    const overdueProfile = await ownerCaller.owner.tenant.tenantProfile(
      { kosId: kos.id, tenancyId: approved.tenancyId },
    )
    expect(overdueProfile.payments.overdue).toBe(1)
  })
})
