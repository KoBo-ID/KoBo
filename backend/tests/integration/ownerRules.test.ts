import type { TRPCError } from '@trpc/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { callerFor, DEMO_STUDENT_ID, prisma } from '../helpers.ts'

beforeEach(() => resetDb(prisma))

async function errorCode(promise: Promise<unknown>) {
  try {
    await promise

    return undefined
  } catch (error: unknown) {
    return (error as TRPCError).code
  }
}

async function findTwoOwners() {
  const owners = await prisma.ownerProfile.findMany({
    include: { kos: { orderBy: { createdAt: 'asc' } } },
    orderBy: { id: 'asc' },
  })
  const [firstOwner, secondOwner] = owners.filter((owner) => owner.kos.length > 0)

  return { firstOwner, secondOwner }
}

const buildRuleGroup = (overrides: Record<string, unknown> = {}) => ({
  categoryTitle: 'Jam malam',
  rules: ['Pintu dikunci pukul 23.00'],
  ...overrides,
})

describe('owner.rules.set', () => {
  it('stores the groups in submitted order and keeps an omitted fine null', async () => {
    const { firstOwner } = await findTwoOwners()
    const kosId = firstOwner.kos[0].id

    await callerFor(firstOwner.userId).owner.rules.set({
      kosId,
      groups: [
        buildRuleGroup({
          categoryTitle: 'Kedua dulu',
          rules: ['A', 'B'],
          penaltyAmount: 50_000,
          penaltyClause: 'Per pelanggaran',
        }),
        buildRuleGroup({ categoryTitle: 'Ketiga' }),
      ],
    })

    const detail = await callerFor(firstOwner.userId).kos.detail({ id: kosId })

    expect(detail.rules.map((ruleGroup) => ruleGroup.categoryTitle)).toEqual([
      'Kedua dulu',
      'Ketiga',
    ])
    expect(detail.rules[0]).toMatchObject({
      rules: ['A', 'B'],
      penaltyAmount: 50_000,
      penaltyClause: 'Per pelanggaran',
    })
    expect(detail.rules[1]).toMatchObject({ penaltyAmount: null, penaltyClause: null })
  })

  it('replaces earlier groups and clears them with an empty list', async () => {
    const { firstOwner } = await findTwoOwners()
    const kosId = firstOwner.kos[0].id
    const ownerCaller = callerFor(firstOwner.userId)

    await ownerCaller.owner.rules.set({
      kosId,
      groups: [buildRuleGroup({ categoryTitle: 'Lama' })],
    })
    await ownerCaller.owner.rules.set({
      kosId,
      groups: [buildRuleGroup({ categoryTitle: 'Baru' })],
    })

    const replacedDetail = await ownerCaller.kos.detail({ id: kosId })
    expect(replacedDetail.rules.map((ruleGroup) => ruleGroup.categoryTitle)).toEqual(['Baru'])

    await ownerCaller.owner.rules.set({ kosId, groups: [] })
    const clearedDetail = await ownerCaller.kos.detail({ id: kosId })
    expect(clearedDetail.rules).toEqual([])
  })

  it("leaves other kos' rules untouched", async () => {
    const { firstOwner, secondOwner } = await findTwoOwners()
    const before = await prisma.houseRule.count({ where: { kosId: secondOwner.kos[0].id } })

    await callerFor(firstOwner.userId).owner.rules.set({
      kosId: firstOwner.kos[0].id,
      groups: [buildRuleGroup()],
    })

    expect(await prisma.houseRule.count({ where: { kosId: secondOwner.kos[0].id } })).toBe(before)
  })

  it("refuses another owner and a student on someone else's kos", async () => {
    const { firstOwner, secondOwner } = await findTwoOwners()
    const kosId = firstOwner.kos[0].id
    const before = await prisma.houseRule.count({ where: { kosId } })

    expect(
      await errorCode(
        callerFor(secondOwner.userId).owner.rules.set({ kosId, groups: [buildRuleGroup()] }),
      ),
    ).toBe('FORBIDDEN')
    expect(
      await errorCode(
        callerFor(DEMO_STUDENT_ID).owner.rules.set({ kosId, groups: [buildRuleGroup()] }),
      ),
    ).toBe('FORBIDDEN')
    expect(await prisma.houseRule.count({ where: { kosId } })).toBe(before)
  })

  it('rejects invalid groups', async () => {
    const { firstOwner } = await findTwoOwners()
    const kosId = firstOwner.kos[0].id
    const setRules = (groups: unknown[]) =>
      callerFor(firstOwner.userId).owner.rules.set({ kosId, groups } as never)
    const tooManyRules = Array.from({ length: 16 }, (_, index) => `Aturan ${index}`)
    const tooManyGroups = Array.from({ length: 11 }, () => buildRuleGroup())

    expect(await errorCode(setRules([buildRuleGroup({ rules: [] })]))).toBe('BAD_REQUEST')
    expect(await errorCode(setRules([buildRuleGroup({ rules: tooManyRules })]))).toBe('BAD_REQUEST')
    expect(await errorCode(setRules([buildRuleGroup({ rules: ['x'.repeat(141)] })]))).toBe(
      'BAD_REQUEST',
    )
    expect(await errorCode(setRules(tooManyGroups))).toBe('BAD_REQUEST')
    expect(await errorCode(setRules([buildRuleGroup({ penaltyAmount: -1 })]))).toBe('BAD_REQUEST')
  })
})
