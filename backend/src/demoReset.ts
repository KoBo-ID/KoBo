import { DEMO_EMAILS, DEMO_STUDENT_EMAILS } from './demo.ts'
import type { PrismaClient } from './db/client.ts'
import { buildSeed } from './db/seed.ts'

let running: Promise<void> = Promise.resolve()

export function resetDemo(prisma: PrismaClient, now: Date = new Date()): Promise<void> {
  const run = running.then(() => doReset(prisma, now))
  running = run.catch(() => undefined)
  return run
}

const LIVE = ['PENDING', 'ACTIVE'] as const

async function doReset(prisma: PrismaClient, now: Date): Promise<void> {
  const seed = buildSeed(now)
  const demoStudentEmailSet = new Set<string>(DEMO_STUDENT_EMAILS)
  const demoStudents = seed.users.filter((u) => demoStudentEmailSet.has(u.email as string))
  const demoStudentIds = demoStudents.map((u) => u.id)
  const demoStudentIdSet = new Set(demoStudentIds)
  const demoOwnerUser = seed.users.find((u) => u.email === DEMO_EMAILS.owner)!
  const demoProfile = seed.ownerProfiles.find((p) => p.userId === demoOwnerUser.id)!
  const seedKos = seed.kos.filter((k) => k.ownerId === demoProfile.id)
  const seedKosIds = seedKos.map((k) => k.id)
  const inKos = <T extends { kosId: string }>(rows: T[]) => rows.filter((r) => seedKosIds.includes(r.kosId))
  const seedUserIds = seed.users.map((u) => u.id)
  const seedRooms = inKos(seed.rooms)
  const seedRoomIds = seedRooms.map((r) => r.id)

  await prisma.$transaction(
    async (tx) => {
      const outsider = { id: { notIn: seedUserIds } }
      const dropped = (
        await tx.kos.findMany({
          where: {
            ownerId: demoProfile.id,
            id: { notIn: seedKosIds },
            NOT: {
              OR: [
                { rooms: { some: { tenancies: { some: { user: outsider } } } } },
                { rooms: { some: { rentalApplications: { some: { user: outsider } } } } },
              ],
            },
          },
          select: { id: true },
        })
      ).map((k) => k.id)

      await tx.paymentRefund.deleteMany({
        where: {
          payment: {
            invoice: {
              tenancy: {
                OR: [
                  { userId: { in: demoStudentIds } },
                  { userId: { in: seedUserIds }, room: { kosId: { in: seedKosIds } } },
                  { room: { kosId: { in: dropped } } },
                ],
              },
            },
          },
        },
      })

      await tx.visit.deleteMany({ where: { userId: { in: demoStudentIds } } })

      const scope = { OR: [{ userId: { in: demoStudentIds } }, { userId: { in: seedUserIds }, room: { kosId: { in: seedKosIds } } }] }
      const doomed = await tx.tenancy.findMany({ where: scope, select: { roomId: true } })
      await tx.tenancy.deleteMany({ where: scope })

      await tx.waitlistEntry.deleteMany({ where: { OR: [{ userId: { in: demoStudentIds } }, { userId: { in: seedUserIds }, kosId: { in: seedKosIds } }] } })

      await tx.rentalApplication.deleteMany({ where: { OR: [{ userId: { in: demoStudentIds } }, { userId: { in: seedUserIds }, room: { kosId: { in: seedKosIds } } }] } })

      await tx.kos.deleteMany({ where: { id: { in: dropped } } })

      for (const { id, ...fields } of seedKos) await tx.kos.update({ where: { id }, data: fields as never })
      await tx.kosImage.deleteMany({ where: { kosId: { in: seedKosIds } } })
      await tx.houseRule.deleteMany({ where: { kosId: { in: seedKosIds } } })
      await tx.poi.deleteMany({ where: { kosId: { in: seedKosIds } } })
      await tx.kosImage.createMany({ data: inKos(seed.images) as never })
      await tx.houseRule.createMany({ data: inKos(seed.rules) as never })
      await tx.poi.createMany({ data: inKos(seed.pois) as never })

      await tx.room.deleteMany({ where: { kosId: { in: seedKosIds }, id: { notIn: seedRoomIds }, tenancies: { none: {} }, rentalApplications: { none: {} } } })
      for (const { id, ...fields } of seedRooms) await tx.room.upsert({ where: { id }, create: { id, ...fields } as never, update: { ...fields, archivedAt: null } as never })

      const held = new Set(
        (await tx.tenancy.findMany({ where: { roomId: { in: seedRoomIds }, status: { in: [...LIVE] } }, select: { roomId: true } })).map((t) => t.roomId),
      )
      const tenancies = seed.tenancies.filter((t) => seedRoomIds.includes(t.roomId) && !(t.status !== 'ENDED' && held.has(t.roomId)))
      const tenancyIds = new Set(tenancies.map((t) => t.id))
      const invoices = seed.invoices.filter((i) => tenancyIds.has(i.tenancyId))
      const invoiceIds = new Set(invoices.map((i) => i.id))
      await tx.tenancy.createMany({ data: tenancies as never })
      await tx.invoice.createMany({ data: invoices as never })
      await tx.payment.createMany({ data: seed.payments.filter((p) => invoiceIds.has(p.invoiceId)) as never })
      await tx.review.createMany({ data: seed.reviews.filter((r) => tenancyIds.has(r.tenancyId)) as never })

      const present = new Set((await tx.user.findMany({ where: { id: { in: seedUserIds } }, select: { id: true } })).map((u) => u.id))
      for (const u of [...demoStudents, demoOwnerUser]) {
        if (!present.has(u.id)) continue
        await tx.user.update({
          where: { id: u.id },
          data: {
            name: u.name as string,
            image: (u.image as string | undefined) ?? null,
            phone: (u.phone as string | undefined) ?? null,
            campus: (u.campus as string | undefined) ?? null,
            campusEmail: (u.campusEmail as string | undefined) ?? null,
            campusEmailVerifiedAt: (u.campusEmailVerifiedAt as Date | undefined) ?? null,
            campusVerifiedVia: (u.campusVerifiedVia as 'EMAIL' | undefined) ?? null,
            campusVerifiedUntil: (u.campusVerifiedUntil as Date | undefined) ?? null,
            verifiedCampusId: (u.verifiedCampusId as string | undefined) ?? null,
            campusIdpTenant: null,
            campusIdpSubject: null,
          },
        })
      }
      const { id: _id, userId: _userId, ...profileFields } = demoProfile
      await tx.ownerProfile.update({ where: { id: demoProfile.id }, data: { ...profileFields, verificationStatus: 'DISETUJUI', verificationReason: null, verificationAttempts: 0 } as never })

      const presentDemoIds = demoStudentIds.filter((id) => present.has(id))
      const demoReqs = { OR: [{ fromUserId: { in: presentDemoIds } }, { toUserId: { in: presentDemoIds } }] }
      await tx.userReport.deleteMany({ where: { reporterId: { in: presentDemoIds } } })
      await tx.userBlock.deleteMany({ where: { OR: [{ blockerId: { in: presentDemoIds } }, { blockedId: { in: presentDemoIds } }] } })
      await tx.partnerConnection.deleteMany({ where: { OR: [{ userAId: { in: presentDemoIds } }, { userBId: { in: presentDemoIds } }] } })
      await tx.partnerRequest.deleteMany({ where: demoReqs })
      await tx.matchingProfile.deleteMany({ where: { userId: { in: presentDemoIds } } })
      const mine = (userId: string) => present.has(userId)
      await tx.matchingProfile.createMany({ data: seed.matchingProfiles.filter((p) => demoStudentIdSet.has(p.userId) && present.has(p.userId)) as never })
      const requests = seed.partnerRequests.filter((r) => mine(r.fromUserId) && mine(r.toUserId))
      const connections = seed.partnerConnections.filter((c) => mine(c.userAId) && mine(c.userBId))
      const connIds = new Set(connections.map((c) => c.id))
      await tx.partnerRequest.createMany({ data: requests as never })
      await tx.partnerConnection.createMany({ data: connections as never })
      await tx.partnerMessage.createMany({ data: seed.partnerMessages.filter((m) => connIds.has(m.connectionId)) as never })
      await tx.connectionReadState.createMany({ data: seed.connectionReadStates.filter((s) => connIds.has(s.connectionId)) as never })
      await tx.sharedShortlistItem.createMany({ data: seed.sharedShortlistItems.filter((s) => connIds.has(s.connectionId)) as never })

      const touched = [...new Set([...doomed.map((d) => d.roomId), ...seedRoomIds])]
      await tx.$executeRaw`
        UPDATE "Room" r SET occupancy = CASE
          WHEN EXISTS (SELECT 1 FROM "Tenancy" t WHERE t."roomId" = r.id AND t.status = 'ACTIVE') THEN 'OCCUPIED'::"Occupancy"
          WHEN EXISTS (SELECT 1 FROM "Tenancy" t WHERE t."roomId" = r.id AND t.status = 'PENDING' AND t."expiresAt" > ${now}) THEN 'BOOKED'::"Occupancy"
          ELSE 'VACANT'::"Occupancy" END
        WHERE r.id = ANY(${touched})`
    },
    { timeout: 60_000, maxWait: 10_000 },
  )
}
