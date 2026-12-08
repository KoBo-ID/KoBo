import {
  ageBand,
  anchorDistanceKm,
  matchBand,
  matchScore,
  todayWIB,
  type MatchInput,
} from '@kobo/shared/domain'
import type { MatchCandidate, MatchScoreView, MyMatchingProfile } from '@kobo/shared/types'

import type { PrismaClient } from '../db/client.ts'
import { demoIsolationOn } from '../demoIsolation.ts'
import type { MatchingProfile, Prisma } from '../generated/prisma/client.ts'

export type Db = PrismaClient | Prisma.TransactionClient

export const IDLE_DAYS = 30
export const MAX_RADIUS_KM = 15
export const DAY_MS = 86_400_000
export const TOUCH_INTERVAL_MS = 3_600_000

const DEFAULT_DURATION_MONTHS = 12
const DEFAULT_ROOM_SHARE = 2
const DEFAULT_RADIUS_KM = 3

export const dayString = (date: Date): string => date.toISOString().slice(0, 10)

export function toMatchInput(profile: MatchingProfile): MatchInput {
  return {
    gender: profile.gender,
    budgetMin: profile.budgetMin,
    budgetMax: profile.budgetMax,
    anchorLat: profile.anchorLat,
    anchorLng: profile.anchorLng,
    radiusKm: profile.radiusKm,
    moveInDate: dayString(profile.moveInDate),
    durationMonths: profile.durationMonths,
    kosType: profile.kosType,
    roomShare: profile.roomShare,
    sleep: profile.sleep,
    tidiness: profile.tidiness,
    smoking: profile.smoking,
    guests: profile.guests,
    noise: profile.noise,
    social: profile.social,
    study: profile.study,
    ac: profile.ac,
    expenses: profile.expenses,
  }
}

export function visibleWhere(
  now: Date,
  isViewerDemo: boolean,
): Prisma.MatchingProfileWhereInput {
  const verified: Prisma.UserWhereInput = {
    AND: [
      { campusEmailVerifiedAt: { not: null } },
      { OR: [{ campusVerifiedUntil: null }, { campusVerifiedUntil: { gt: now } }] },
    ],
  }

  let userFilter: Prisma.UserWhereInput
  if (!isViewerDemo) {
    userFilter = { isDemo: false, ...verified }
  } else if (demoIsolationOn()) {
    userFilter = {
      OR: [{ isDemo: true }, { isDemo: false, accounts: { none: {} }, ...verified }],
    }
  } else {
    userFilter = { OR: [{ isDemo: true }, verified] }
  }

  return {
    active: true,
    pausedAt: null,
    hiddenByReportsAt: null,
    lastActiveAt: { gte: new Date(now.getTime() - IDLE_DAYS * DAY_MS) },
    moveInDate: { gte: new Date(`${todayWIB(now)}T00:00:00.000Z`) },
    user: userFilter,
  }
}

export async function touchActive(db: Db, userId: string, now = new Date()): Promise<void> {
  await db.matchingProfile.updateMany({
    where: { userId, lastActiveAt: { lt: new Date(now.getTime() - TOUCH_INTERVAL_MS) } },
    data: { lastActiveAt: now },
  })
}

export const canSendRequests = (
  profile: Pick<MatchingProfile, 'createdAt'>,
  now = new Date(),
): boolean => now.getTime() - profile.createdAt.getTime() >= DAY_MS

export const defaultKosType = (
  gender: MatchingProfile['gender'],
): MatchingProfile['kosType'] => (gender === 'LAKI_LAKI' ? 'PUTRA' : 'PUTRI')

export function completeness(profile: MatchingProfile): number {
  const checks = [
    profile.intro.length > 0,
    profile.durationMonths !== DEFAULT_DURATION_MONTHS,
    profile.kosType !== defaultKosType(profile.gender),
    profile.roomShare !== DEFAULT_ROOM_SHARE,
    profile.radiusKm !== DEFAULT_RADIUS_KM,
    profile.sleep !== 'BEBAS',
    profile.tidiness !== 'BEBAS',
    profile.guests !== 'BEBAS',
    profile.noise !== 'BEBAS',
    profile.social !== 'BEBAS',
    profile.study !== 'BEBAS',
    profile.ac !== 'BEBAS',
    profile.expenses !== 'BEBAS',
  ]
  return Math.round((checks.filter(Boolean).length / checks.length) * 100)
}

export type MyProfileView = MyMatchingProfile & { canSendRequests: boolean }

export function toMyProfile(profile: MatchingProfile, now = new Date()): MyProfileView {
  return {
    id: profile.id,
    displayName: profile.displayName,
    intro: profile.intro,
    gender: profile.gender,
    birthYear: profile.birthYear,
    campusId: profile.campusId,
    active: profile.active,
    pausedAt: profile.pausedAt ? profile.pausedAt.toISOString() : null,
    hiddenByReportsAt: profile.hiddenByReportsAt ? profile.hiddenByReportsAt.toISOString() : null,
    emailOptOut: profile.emailOptOut,
    budgetMin: profile.budgetMin,
    budgetMax: profile.budgetMax,
    anchorLat: profile.anchorLat,
    anchorLng: profile.anchorLng,
    anchorLabel: profile.anchorLabel,
    radiusKm: profile.radiusKm,
    moveInDate: dayString(profile.moveInDate),
    durationMonths: profile.durationMonths,
    kosType: profile.kosType,
    roomShare: profile.roomShare,
    completeness: completeness(profile),
    sleep: profile.sleep,
    tidiness: profile.tidiness,
    smoking: profile.smoking,
    guests: profile.guests,
    noise: profile.noise,
    social: profile.social,
    study: profile.study,
    ac: profile.ac,
    expenses: profile.expenses,
    canSendRequests: canSendRequests(profile, now),
  }
}

export const roundHalfKm = (km: number): number => Math.round(km * 2) / 2

export function scoreView(mine: MatchingProfile, other: MatchingProfile): MatchScoreView {
  const result = matchScore(toMatchInput(mine), toMatchInput(other))
  return {
    score: result.score,
    band: matchBand(result.score),
    approximate: result.approximate,
    parts: result.parts,
  }
}

export interface Relation {
  relation: MatchCandidate['relation']
  requestId: string | null
  connectionId: string | null
}

export const NO_RELATION: Relation = { relation: 'NONE', requestId: null, connectionId: null }

export function toCandidate(
  mine: MatchingProfile,
  other: MatchingProfile,
  campusNames: Map<string, string>,
  now: Date,
  relation: Relation = NO_RELATION,
): MatchCandidate {
  return {
    profileId: other.id,
    displayName: other.displayName,
    ageBand: ageBand(other.birthYear, now),
    gender: other.gender,
    campusLabel: other.campusId ? (campusNames.get(other.campusId) ?? null) : null,
    intro: other.intro,
    budgetMin: other.budgetMin,
    budgetMax: other.budgetMax,
    anchorLabel: other.anchorLabel,
    radiusKm: other.radiusKm,
    distanceKm: roundHalfKm(anchorDistanceKm(toMatchInput(mine), toMatchInput(other))),
    moveInDate: dayString(other.moveInDate),
    durationMonths: other.durationMonths,
    kosType: other.kosType,
    roomShare: other.roomShare,
    lastActiveAt: dayString(other.lastActiveAt),
    match: scoreView(mine, other),
    relation: relation.relation,
    requestId: relation.requestId,
    connectionId: relation.connectionId,
    sleep: other.sleep,
    tidiness: other.tidiness,
    smoking: other.smoking,
    guests: other.guests,
    noise: other.noise,
    social: other.social,
    study: other.study,
    ac: other.ac,
    expenses: other.expenses,
  }
}

export async function campusNamesFor(
  db: Db,
  ids: (string | null)[],
): Promise<Map<string, string>> {
  const nonNullIds = ids.filter((id): id is string => Boolean(id))
  const uniqueIds = [...new Set(nonNullIds)]
  if (uniqueIds.length === 0) {
    return new Map()
  }

  const rows = await db.campus.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true, name: true, parentId: true },
  })
  const rawParentIds = rows.map((row) => row.parentId)
  const nonNullParentIds = rawParentIds.filter((id): id is string => Boolean(id))
  const parentIds = [...new Set(nonNullParentIds)]
  const parents =
    parentIds.length > 0
      ? await db.campus.findMany({
          where: { id: { in: parentIds } },
          select: { id: true, name: true },
        })
      : []
  const parentMap = new Map(parents.map((parent) => [parent.id, parent.name]))

  return new Map(
    rows.map((row) => [row.id, (row.parentId && parentMap.get(row.parentId)) || row.name]),
  )
}
