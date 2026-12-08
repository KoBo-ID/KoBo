import type { PrismaClient } from './db/client.ts'
import { buildSeed } from './db/seed.ts'
import { DEMO_EMAILS, DEMO_STUDENT_EMAILS } from './demo.ts'

const LIVE = ['PENDING', 'ACTIVE'] as const
const RESET_TRANSACTION_TIMEOUT_MS = 60_000
const RESET_TRANSACTION_MAX_WAIT_MS = 10_000

let running: Promise<void> = Promise.resolve()

export function resetDemo(prisma: PrismaClient, now: Date = new Date()): Promise<void> {
  const run = running.then(() => doReset(prisma, now))
  running = run.catch(() => undefined)
  return run
}

async function doReset(prisma: PrismaClient, now: Date): Promise<void> {
  const seed = buildSeed(now)
  const demoStudentEmailSet = new Set<string>(DEMO_STUDENT_EMAILS)
  const demoStudents = seed.users.filter((user) => demoStudentEmailSet.has(user.email as string))
  const demoStudentIds = demoStudents.map((user) => user.id)
  const demoStudentIdSet = new Set(demoStudentIds)
  const demoOwnerUser = seed.users.find((user) => user.email === DEMO_EMAILS.owner)
  if (!demoOwnerUser) {
    throw new Error(`Seed has no demo owner user with email ${DEMO_EMAILS.owner}`)
  }

  const demoProfile = seed.ownerProfiles.find((profile) => profile.userId === demoOwnerUser.id)
  if (!demoProfile) {
    throw new Error(`Seed has no owner profile for demo owner ${demoOwnerUser.id}`)
  }

  const seedKos = seed.kos.filter((kos) => kos.ownerId === demoProfile.id)
  const seedKosIds = seedKos.map((kos) => kos.id)
  const inSeedKos = <T extends { kosId: string }>(rows: T[]) =>
    rows.filter((row) => seedKosIds.includes(row.kosId))
  const seedUserIds = seed.users.map((user) => user.id)
  const seedRooms = inSeedKos(seed.rooms)
  const seedRoomIds = seedRooms.map((room) => room.id)

  await prisma.$transaction(
    async (tx) => {
      const outsider = { id: { notIn: seedUserIds } }
      const droppedKos = await tx.kos.findMany({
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
      const dropped = droppedKos.map((kos) => kos.id)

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

      const scope = {
        OR: [
          { userId: { in: demoStudentIds } },
          { userId: { in: seedUserIds }, room: { kosId: { in: seedKosIds } } },
        ],
      }
      const doomed = await tx.tenancy.findMany({ where: scope, select: { roomId: true } })
      await tx.tenancy.deleteMany({ where: scope })

      await tx.waitlistEntry.deleteMany({
        where: {
          OR: [
            { userId: { in: demoStudentIds } },
            { userId: { in: seedUserIds }, kosId: { in: seedKosIds } },
          ],
        },
      })

      await tx.rentalApplication.deleteMany({
        where: {
          OR: [
            { userId: { in: demoStudentIds } },
            { userId: { in: seedUserIds }, room: { kosId: { in: seedKosIds } } },
          ],
        },
      })

      await tx.kos.deleteMany({ where: { id: { in: dropped } } })

      for (const { id, ...fields } of seedKos) {
        await tx.kos.update({ where: { id }, data: fields as never })
      }
      await tx.kosImage.deleteMany({ where: { kosId: { in: seedKosIds } } })
      await tx.houseRule.deleteMany({ where: { kosId: { in: seedKosIds } } })
      await tx.poi.deleteMany({ where: { kosId: { in: seedKosIds } } })
      await tx.kosImage.createMany({ data: inSeedKos(seed.images) as never })
      await tx.houseRule.createMany({ data: inSeedKos(seed.rules) as never })
      await tx.poi.createMany({ data: inSeedKos(seed.pois) as never })

      await tx.room.deleteMany({
        where: {
          kosId: { in: seedKosIds },
          id: { notIn: seedRoomIds },
          tenancies: { none: {} },
          rentalApplications: { none: {} },
        },
      })
      for (const { id, ...fields } of seedRooms) {
        await tx.room.upsert({
          where: { id },
          create: { id, ...fields } as never,
          update: { ...fields, archivedAt: null } as never,
        })
      }

      const liveTenancies = await tx.tenancy.findMany({
        where: { roomId: { in: seedRoomIds }, status: { in: [...LIVE] } },
        select: { roomId: true },
      })
      const held = new Set(liveTenancies.map((tenancy) => tenancy.roomId))
      const isRestorable = (tenancy: (typeof seed.tenancies)[number]) => {
        const isInSeedRooms = seedRoomIds.includes(tenancy.roomId)
        const isHeldLive = tenancy.status !== 'ENDED' && held.has(tenancy.roomId)
        return isInSeedRooms && !isHeldLive
      }
      const tenancies = seed.tenancies.filter(isRestorable)
      const tenancyIds = new Set(tenancies.map((tenancy) => tenancy.id))
      const invoices = seed.invoices.filter((invoice) => tenancyIds.has(invoice.tenancyId))
      const invoiceIds = new Set(invoices.map((invoice) => invoice.id))
      const payments = seed.payments.filter((payment) => invoiceIds.has(payment.invoiceId))
      const reviews = seed.reviews.filter((review) => tenancyIds.has(review.tenancyId))
      await tx.tenancy.createMany({ data: tenancies as never })
      await tx.invoice.createMany({ data: invoices as never })
      await tx.payment.createMany({ data: payments as never })
      await tx.review.createMany({ data: reviews as never })

      const seededUsers = await tx.user.findMany({
        where: { id: { in: seedUserIds } },
        select: { id: true },
      })
      const present = new Set(seededUsers.map((user) => user.id))
      for (const user of [...demoStudents, demoOwnerUser]) {
        if (!present.has(user.id)) {
          continue
        }

        await tx.user.update({
          where: { id: user.id },
          data: {
            name: user.name as string,
            image: (user.image as string | undefined) ?? null,
            phone: (user.phone as string | undefined) ?? null,
            campus: (user.campus as string | undefined) ?? null,
            campusEmail: (user.campusEmail as string | undefined) ?? null,
            campusEmailVerifiedAt: (user.campusEmailVerifiedAt as Date | undefined) ?? null,
            campusVerifiedVia: (user.campusVerifiedVia as 'EMAIL' | undefined) ?? null,
            campusVerifiedUntil: (user.campusVerifiedUntil as Date | undefined) ?? null,
            verifiedCampusId: (user.verifiedCampusId as string | undefined) ?? null,
            campusIdpTenant: null,
            campusIdpSubject: null,
          },
        })
      }
      const { id: _id, userId: _userId, ...profileFields } = demoProfile
      await tx.ownerProfile.update({
        where: { id: demoProfile.id },
        data: {
          ...profileFields,
          verificationStatus: 'DISETUJUI',
          verificationReason: null,
          verificationAttempts: 0,
        } as never,
      })

      const presentDemoIds = demoStudentIds.filter((id) => present.has(id))
      const demoRequests = {
        OR: [{ fromUserId: { in: presentDemoIds } }, { toUserId: { in: presentDemoIds } }],
      }
      await tx.userReport.deleteMany({ where: { reporterId: { in: presentDemoIds } } })
      await tx.userBlock.deleteMany({
        where: {
          OR: [
            { blockerId: { in: presentDemoIds } },
            { blockedId: { in: presentDemoIds } },
          ],
        },
      })
      await tx.partnerConnection.deleteMany({
        where: { OR: [{ userAId: { in: presentDemoIds } }, { userBId: { in: presentDemoIds } }] },
      })
      await tx.partnerRequest.deleteMany({ where: demoRequests })
      await tx.matchingProfile.deleteMany({ where: { userId: { in: presentDemoIds } } })

      const isPresent = (userId: string) => present.has(userId)
      const matchingProfiles = seed.matchingProfiles.filter(
        (profile) => demoStudentIdSet.has(profile.userId) && present.has(profile.userId),
      )
      const requests = seed.partnerRequests.filter(
        (request) => isPresent(request.fromUserId) && isPresent(request.toUserId),
      )
      const connections = seed.partnerConnections.filter(
        (connection) => isPresent(connection.userAId) && isPresent(connection.userBId),
      )
      const connectionIds = new Set(connections.map((connection) => connection.id))
      const messages = seed.partnerMessages.filter((message) =>
        connectionIds.has(message.connectionId),
      )
      const readStates = seed.connectionReadStates.filter((state) =>
        connectionIds.has(state.connectionId),
      )
      const shortlistItems = seed.sharedShortlistItems.filter((item) =>
        connectionIds.has(item.connectionId),
      )
      await tx.matchingProfile.createMany({ data: matchingProfiles as never })
      await tx.partnerRequest.createMany({ data: requests as never })
      await tx.partnerConnection.createMany({ data: connections as never })
      await tx.partnerMessage.createMany({ data: messages as never })
      await tx.connectionReadState.createMany({ data: readStates as never })
      await tx.sharedShortlistItem.createMany({ data: shortlistItems as never })

      const doomedRoomIds = doomed.map((tenancy) => tenancy.roomId)
      const touched = [...new Set([...doomedRoomIds, ...seedRoomIds])]
      await tx.$executeRaw`
        UPDATE "Room" r SET occupancy = CASE
          WHEN EXISTS (SELECT 1 FROM "Tenancy" t WHERE t."roomId" = r.id AND t.status = 'ACTIVE') THEN 'OCCUPIED'::"Occupancy"
          WHEN EXISTS (SELECT 1 FROM "Tenancy" t WHERE t."roomId" = r.id AND t.status = 'PENDING' AND t."expiresAt" > ${now}) THEN 'BOOKED'::"Occupancy"
          ELSE 'VACANT'::"Occupancy" END
        WHERE r.id = ANY(${touched})`
    },
    { timeout: RESET_TRANSACTION_TIMEOUT_MS, maxWait: RESET_TRANSACTION_MAX_WAIT_MS },
  )
}
