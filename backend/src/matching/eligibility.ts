import { hardFilter } from '@kobo/shared/domain'

import { demoIsolationOn } from '../demoIsolation.ts'
import type { MatchingProfile } from '../generated/prisma/client.ts'
import {
  MAX_RADIUS_KM,
  NO_RELATION,
  toMatchInput,
  visibleWhere,
  type Db,
  type Relation,
} from './profiles.ts'

export async function isBlockedEither(
  db: Db,
  firstUserId: string,
  secondUserId: string,
): Promise<boolean> {
  const count = await db.userBlock.count({
    where: {
      OR: [
        { blockerId: firstUserId, blockedId: secondUserId },
        { blockerId: secondUserId, blockedId: firstUserId },
      ],
    },
  })
  return count > 0
}

export async function blockedUserIds(db: Db, userId: string): Promise<Set<string>> {
  const rows = await db.userBlock.findMany({
    where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
    select: { blockerId: true, blockedId: true },
  })
  return new Set(rows.map((row) => (row.blockerId === userId ? row.blockedId : row.blockerId)))
}

export async function engagedUserIds(db: Db, userId: string): Promise<Set<string>> {
  const [requests, connections] = await Promise.all([
    db.partnerRequest.findMany({
      where: { status: 'PENDING', OR: [{ fromUserId: userId }, { toUserId: userId }] },
      select: { fromUserId: true, toUserId: true },
    }),
    db.partnerConnection.findMany({
      where: { endedAt: null, OR: [{ userAId: userId }, { userBId: userId }] },
      select: { userAId: true, userBId: true },
    }),
  ])
  const engagedIds = new Set<string>()

  for (const request of requests) {
    engagedIds.add(request.fromUserId === userId ? request.toUserId : request.fromUserId)
  }
  for (const connection of connections) {
    engagedIds.add(connection.userAId === userId ? connection.userBId : connection.userAId)
  }

  return engagedIds
}

export interface EligiblePair {
  mine: MatchingProfile
  other: MatchingProfile
  eligible: boolean
  related: boolean
  relation: Relation
}

export async function loadEligiblePair(
  db: Db,
  viewerUserId: string,
  profileId: string,
  now = new Date(),
): Promise<EligiblePair | null> {
  const mine = await db.matchingProfile.findUnique({ where: { userId: viewerUserId } })
  const other = await db.matchingProfile.findUnique({ where: { id: profileId } })
  if (!mine || !other || other.userId === viewerUserId) {
    return null
  }
  if (await isBlockedEither(db, viewerUserId, other.userId)) {
    return null
  }

  const [viewer, otherUser] = await Promise.all([
    db.user.findUnique({ where: { id: viewerUserId }, select: { isDemo: true } }),
    db.user.findUnique({
      where: { id: other.userId },
      select: { isDemo: true, accounts: { select: { id: true }, take: 1 } },
    }),
  ])
  const isViewerRealAndOtherDemo = !viewer?.isDemo && otherUser?.isDemo
  const isIsolatedRealAccount =
    viewer?.isDemo &&
    demoIsolationOn() &&
    !otherUser?.isDemo &&
    (otherUser?.accounts.length ?? 0) > 0
  if (isViewerRealAndOtherDemo || isIsolatedRealAccount) {
    return null
  }

  const [requests, connections] = await Promise.all([
    db.partnerRequest.findMany({
      where: {
        OR: [
          { fromUserId: viewerUserId, toUserId: other.userId },
          { fromUserId: other.userId, toUserId: viewerUserId },
        ],
      },
      select: { id: true, fromUserId: true, status: true },
    }),
    db.partnerConnection.findMany({
      where: {
        OR: [
          { userAId: viewerUserId, userBId: other.userId },
          { userAId: other.userId, userBId: viewerUserId },
        ],
      },
      select: { id: true, endedAt: true },
    }),
  ])
  const liveConnection = connections.find((connection) => connection.endedAt === null)
  const pendingRequest = requests.find((request) => request.status === 'PENDING')
  let relation: Relation = NO_RELATION
  if (liveConnection) {
    relation = { relation: 'CONNECTED', requestId: null, connectionId: liveConnection.id }
  } else if (pendingRequest) {
    const requestRelation =
      pendingRequest.fromUserId === viewerUserId ? 'REQUEST_SENT' : 'REQUEST_RECEIVED'
    relation = { relation: requestRelation, requestId: pendingRequest.id, connectionId: null }
  }

  const visibleCount = await db.matchingProfile.count({
    where: { id: other.id, ...visibleWhere(now, viewer?.isDemo ?? false) },
  })
  const mineInput = { ...toMatchInput(mine), radiusKm: MAX_RADIUS_KM }
  const isEligible =
    visibleCount > 0 &&
    mine.active &&
    mine.pausedAt === null &&
    mine.hiddenByReportsAt === null &&
    mine.gender === other.gender &&
    hardFilter(mineInput, toMatchInput(other)) === null &&
    relation.relation === 'NONE'

  return {
    mine,
    other,
    eligible: isEligible,
    related: requests.length > 0 || connections.length > 0,
    relation,
  }
}
