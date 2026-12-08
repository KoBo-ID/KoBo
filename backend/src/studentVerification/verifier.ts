import { isStudentVerified, STUDENT_VERIFICATION_MAX_DAYS } from '@kobo/shared/domain'
import type { CampusVerifyMethod, StudentVerificationStatus } from '@kobo/shared/types'

import { campusForDomain, emailDomain } from '../campusEmail.ts'
import type { PrismaClient } from '../db/client.ts'
import { ktmAutoReviewSeconds } from '../env.ts'
import type { Prisma } from '../generated/prisma/client.ts'

export const KTM_MAX_ATTEMPTS = 3

const MS_PER_DAY = 86_400_000
const CAMPUS_DOMAIN_QUERY_LIMIT = 50
const RECENT_DOCUMENTS_LIMIT = 20

export const countedRejectionWhere = (userId: string) => ({
  userId,
  kind: 'KTM' as const,
  status: 'REJECTED' as const,
  AND: [{ reviewer: { not: null } }, { NOT: { reviewer: { startsWith: 'reset:' } } }],
})

export interface ApplyVerificationInput {
  via: CampusVerifyMethod
  until: Date
  campusShortName?: string
  campusId?: string
}

export async function applyVerification(
  tx: Prisma.TransactionClient,
  userId: string,
  input: ApplyVerificationInput,
  now: Date = new Date(),
): Promise<void> {
  const maxUntil = new Date(now.getTime() + STUDENT_VERIFICATION_MAX_DAYS * MS_PER_DAY)
  const until = input.until.getTime() > maxUntil.getTime() ? maxUntil : input.until
  const user = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      campus: true,
      campusEmailVerifiedAt: true,
      campusVerifiedVia: true,
      campusVerifiedUntil: true,
    },
  })

  const data: Prisma.UserUpdateInput = {}
  if (!user.campus && input.campusShortName) {
    data.campus = input.campusShortName
  }
  if (input.campusId) {
    data.verifiedCampusId = input.campusId
  }

  const shouldKeepExisting =
    isStudentVerified(user, now) &&
    user.campusVerifiedVia !== input.via &&
    (user.campusVerifiedUntil === null || user.campusVerifiedUntil.getTime() > until.getTime())
  if (!shouldKeepExisting) {
    data.campusEmailVerifiedAt = now
    data.campusVerifiedVia = input.via
    data.campusVerifiedUntil = until
  }

  if (Object.keys(data).length > 0) {
    await tx.user.update({ where: { id: userId }, data })
  }
}

export async function getStudentVerificationStatus(
  prisma: PrismaClient | Prisma.TransactionClient,
  userId: string,
  now: Date,
  providers: StudentVerificationStatus['providers'],
): Promise<StudentVerificationStatus> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      email: true,
      verifiedCampusId: true,
      campus: true,
      campusEmailVerifiedAt: true,
      campusVerifiedVia: true,
      campusVerifiedUntil: true,
    },
  })
  const rejectedCount = await prisma.studentDocument.count({
    where: countedRejectionWhere(userId),
  })
  const slaText = ktmAutoReviewSeconds()
    ? 'Biasanya selesai dalam ±20 menit'
    : 'Biasanya selesai dalam 1×24 jam'
  const findCampusName = async (id: string | null): Promise<string | null> => {
    if (!id) {
      return null
    }

    const campus = await prisma.campus.findUnique({ where: { id }, select: { name: true } })
    return campus?.name ?? null
  }

  const base = {
    via: user.campusVerifiedVia,
    until: user.campusVerifiedUntil?.toISOString() ?? null,
    campus: user.campus,
    reason: null,
    providers,
    attemptsLeft: Math.max(0, KTM_MAX_ATTEMPTS - rejectedCount),
    submittedAt: null as string | null,
    slaText,
    accountCampusEmail: null as string | null,
    campusId: user.verifiedCampusId,
    campusName: await findCampusName(user.verifiedCampusId),
    lastRejectedDraft: null as StudentVerificationStatus['lastRejectedDraft'],
  }

  if (isStudentVerified(user, now)) {
    return { ...base, state: 'VERIFIED' }
  }

  const domain = emailDomain(user.email)
  if (domain) {
    const campuses = await prisma.campus.findMany({
      where: { studentEmailDomains: { has: domain } },
      select: { studentEmailDomains: true },
      take: CAMPUS_DOMAIN_QUERY_LIMIT,
    })
    if (campusForDomain(domain, campuses)) {
      base.accountCampusEmail = user.email.toLowerCase()
    }
  }

  const documents = await prisma.studentDocument.findMany({
    where: { userId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    take: RECENT_DOCUMENTS_LIMIT,
    select: {
      status: true,
      reason: true,
      createdAt: true,
      campusId: true,
      nameOnCard: true,
      nim: true,
      program: true,
    },
  })
  const pendingDocument = documents.find((document) => document.status === 'PENDING')
  if (pendingDocument) {
    return { ...base, state: 'PENDING', submittedAt: pendingDocument.createdAt.toISOString() }
  }

  const latestDocument = documents[0]
  const isFreshRejection =
    latestDocument &&
    latestDocument.status === 'REJECTED' &&
    (!user.campusEmailVerifiedAt || latestDocument.createdAt > user.campusEmailVerifiedAt)
  if (isFreshRejection) {
    const lastRejectedDraft = {
      campusId: latestDocument.campusId,
      campusName: await findCampusName(latestDocument.campusId),
      nameOnCard: latestDocument.nameOnCard,
      nim: latestDocument.nim,
      program: latestDocument.program,
    }
    return { ...base, state: 'REJECTED', reason: latestDocument.reason, lastRejectedDraft }
  }

  if (user.campusEmailVerifiedAt) {
    return { ...base, state: 'EXPIRED' }
  }

  return { ...base, state: 'NONE', via: null, until: null }
}
