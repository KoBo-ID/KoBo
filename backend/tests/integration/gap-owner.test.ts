import { beforeEach, describe, expect, it } from 'vitest'

import { resetDb } from '../../src/db/seed.ts'
import { callerFor, newStudent, prisma } from '../helpers.ts'
import { err, kosInput, newOwner, roomInput, startIn } from './gap-helpers.ts'

beforeEach(() => resetDb(prisma))

describe('deleting a kos or room that still has a pending application', () => {
  it('is refused until the application is decided, then succeeds', async () => {
    const owner = await newOwner()
    const kos = await owner.c.owner.kos.create(kosInput() as never)
    const room = await owner.c.owner.room.create({ ...roomInput(), kosId: kos.id } as never)
    const renter = await newStudent()
    const application = await callerFor(renter.id).application.create({
      roomId: room.id,
      startDate: startIn(4),
      durationMonths: 3,
    })

    const roomError = await err(owner.c.owner.room.delete({ kosId: kos.id, roomId: room.id }))
    const kosError = await err(owner.c.owner.kos.delete({ kosId: kos.id }))

    expect([roomError?.code, kosError?.code]).toEqual(['CONFLICT', 'CONFLICT'])
    expect(roomError?.message).toBe(
      'Kamar ini masih memiliki pengajuan sewa yang perlu diputuskan.',
    )
    expect(kosError?.message).toBe('Kos ini masih memiliki pengajuan sewa yang perlu diputuskan.')
    expect(await prisma.room.count({ where: { id: room.id } })).toBe(1)
    expect(await prisma.kos.count({ where: { id: kos.id } })).toBe(1)

    await owner.c.application.decide({
      kosId: kos.id,
      applicationId: application.id,
      decision: 'REJECT',
    })
    await owner.c.owner.room.delete({ kosId: kos.id, roomId: room.id })
    await owner.c.owner.kos.delete({ kosId: kos.id })
    expect(await prisma.kos.count({ where: { id: kos.id } })).toBe(0)
  })
})
