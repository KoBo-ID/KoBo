export const STUDENT_VERIFICATION_MAX_DAYS = 365

export const STUDENT_VERIFICATION_REQUIRED = 'STUDENT_VERIFICATION_REQUIRED'

export function isStudentVerified(
  u: { campusEmailVerifiedAt: Date | string | null; campusVerifiedUntil?: Date | string | null },
  now: Date,
): boolean {
  if (!u.campusEmailVerifiedAt) return false
  if (u.campusVerifiedUntil == null) return true
  return new Date(u.campusVerifiedUntil).getTime() > now.getTime()
}
