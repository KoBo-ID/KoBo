export const STUDENT_VERIFICATION_MAX_DAYS = 365

export const STUDENT_VERIFICATION_REQUIRED = 'STUDENT_VERIFICATION_REQUIRED'

interface VerificationState {
  campusEmailVerifiedAt: Date | string | null
  campusVerifiedUntil?: Date | string | null
}

export function isStudentVerified(user: VerificationState, now: Date): boolean {
  if (!user.campusEmailVerifiedAt) {
    return false
  }
  if (user.campusVerifiedUntil == null) {
    return true
  }
  return new Date(user.campusVerifiedUntil).getTime() > now.getTime()
}
