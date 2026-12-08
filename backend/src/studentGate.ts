import { isStudentVerified, STUDENT_VERIFICATION_REQUIRED } from '@kobo/shared/domain'
import { TRPCError } from '@trpc/server'

import type { PrismaClient } from './db/client.ts'

export function studentVerificationRequired(): boolean {
  const flag = process.env.REQUIRE_STUDENT_VERIFICATION
  if (flag === '1') {
    return true
  }

  if (flag === '0') {
    return false
  }

  return process.env.NODE_ENV === 'production'
}

export async function assertStudentVerified(
  prisma: Pick<PrismaClient, 'user'>,
  userId: string,
  now: Date,
): Promise<void> {
  if (!studentVerificationRequired()) {
    return
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { isDemo: true, campusEmailVerifiedAt: true, campusVerifiedUntil: true },
  })
  if (!user || user.isDemo) {
    return
  }

  if (!isStudentVerified(user, now)) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'Verifikasi status mahasiswa Anda dulu di halaman Profil sebelum menyewa.',
      cause: new Error(STUDENT_VERIFICATION_REQUIRED),
    })
  }
}
