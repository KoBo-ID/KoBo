import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { purgeUnverifiedUsers } from '../../src/unverifiedCleanup.ts'
import { prisma } from '../helpers.ts'

const DAY_MS = 86_400_000
const NOW = new Date()

beforeEach(() => resetDb(prisma))

function createTestUser(
  email: string,
  daysOld: number,
  extra: { emailVerified?: boolean; isDemo?: boolean } = {},
) {
  return prisma.user.create(
    {
      data: {
        name: email,
        email,
        emailVerified: extra.emailVerified ?? false,
        isDemo: extra.isDemo ?? false,
        createdAt: new Date(NOW.getTime() - daysOld * DAY_MS),
      },
    },
  )
}

async function userExists(email: string) {
  return (await prisma.user.count({ where: { email } })) === 1
}

describe('purgeUnverifiedUsers', () => {
  it('deletes an 8-day-old unverified account with its sessions and accounts, and returns the count', async () => {
    const oldUser = await createTestUser('old@example.com', 8)
    await prisma.account.create(
      {
        data: {
          userId: oldUser.id,
          accountId: oldUser.id,
          providerId: 'credential',
          password: 'x',
        },
      },
    )
    await prisma.session.create(
      {
        data: {
          userId: oldUser.id,
          token: 't-old',
          expiresAt: new Date(NOW.getTime() + DAY_MS),
        },
      },
    )

    const purgedCount = await purgeUnverifiedUsers(prisma, NOW)

    expect(purgedCount).toBe(1)
    expect(await userExists('old@example.com')).toBe(false)
    expect(await prisma.account.count({ where: { userId: oldUser.id } })).toBe(0)
    expect(await prisma.session.count({ where: { userId: oldUser.id } })).toBe(0)
  })

  it('keeps a 6-day-old unverified, a verified, a demo and an owner-profile account', async () => {
    await createTestUser('fresh@example.com', 6)
    await createTestUser('verified@example.com', 30, { emailVerified: true })
    await createTestUser('demo@example.com', 30, { isDemo: true })
    const owner = await createTestUser('owner@example.com', 30)
    await prisma.ownerProfile.create({ data: { userId: owner.id } })

    const purgedCount = await purgeUnverifiedUsers(prisma, NOW)

    expect(purgedCount).toBe(0)
    for (const prefix of ['fresh', 'verified', 'demo', 'owner']) {
      expect(await userExists(`${prefix}@example.com`), prefix).toBe(true)
    }
  })

  it('keeps an old unverified account that still has a stored KTM (the object would be orphaned)', async () => {
    const student = await createTestUser('doc@example.com', 30)
    await prisma.studentDocument.create(
      { data: { userId: student.id, key: 'k', contentType: 'image/jpeg', consentAt: new Date() } },
    )

    const purgedCount = await purgeUnverifiedUsers(prisma, NOW)

    expect(purgedCount).toBe(0)
    expect(await userExists('doc@example.com')).toBe(true)
  })
})
