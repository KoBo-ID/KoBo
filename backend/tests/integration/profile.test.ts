import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { caller, callerFor, DEMO_STUDENT_ID, newStudent, prisma } from '../helpers.ts'

beforeEach(() => resetDb(prisma))

async function getErrorCode(promise: Promise<unknown>) {
  try {
    await promise
    return undefined
  } catch (error: unknown) {
    return (error as TRPCError).code
  }
}

describe('auth.updateProfile', () => {
  it('updates name, phone and campus of the caller only', async () => {
    const student = await newStudent()
    const other = await newStudent()

    await callerFor(student.id).auth.updateProfile({
      name: 'Nama Baru',
      phone: '0812 3456 7890',
      campus: 'UI Depok',
    })

    expect(await prisma.user.findUniqueOrThrow({ where: { id: student.id } })).toMatchObject({
      name: 'Nama Baru',
      phone: '0812 3456 7890',
      campus: 'UI Depok',
    })
    expect((await prisma.user.findUniqueOrThrow({ where: { id: other.id } })).name).toBe(other.name)
  })

  it('exposes the phone through auth.me', async () => {
    const student = await newStudent()

    await callerFor(student.id).auth.updateProfile({
      name: student.name,
      phone: '081234567890',
      campus: null,
    })

    expect((await callerFor(student.id).auth.me())?.user.phone).toBe('081234567890')
  })

  it('accepts clearing phone and campus', async () => {
    await callerFor(DEMO_STUDENT_ID).auth.updateProfile({
      name: 'Dimas Pratama',
      phone: null,
      campus: null,
    })

    expect(
      await prisma.user.findUniqueOrThrow({ where: { id: DEMO_STUDENT_ID } }),
    ).toMatchObject({ phone: null, campus: null })
  })

  it('rejects an empty name, a junk phone number and anonymous callers, and never changes email', async () => {
    const student = await newStudent()

    expect(
      await getErrorCode(
        callerFor(student.id).auth.updateProfile({ name: ' ', phone: null, campus: null }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(
        callerFor(student.id).auth.updateProfile({ name: 'A', phone: 'abc', campus: null }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await getErrorCode(caller.auth.updateProfile({ name: 'A', phone: null, campus: null })),
    ).toBe('UNAUTHORIZED')

    await callerFor(student.id).auth.updateProfile({
      name: 'B',
      phone: null,
      campus: null,
      email: 'x@evil.test',
    } as never)

    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: student.id } })).email,
    ).toBe(student.email)
  })
})
