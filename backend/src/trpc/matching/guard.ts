import { isStudentVerified } from '@kobo/shared/domain'
import { TRPCError } from '@trpc/server'

import { authedProcedure } from '../trpc.ts'

export const todo = async (): Promise<never> => {
  throw new TRPCError({ code: 'METHOD_NOT_SUPPORTED', message: 'Belum tersedia.' })
}

export const matchingProcedure = authedProcedure.use(async ({ ctx, next }) => {
  const user = await ctx.prisma.user.findUnique({
    where: { id: ctx.user.id },
    select: { isDemo: true, campusEmailVerifiedAt: true, campusVerifiedUntil: true },
  })
  if (!user) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Silakan masuk terlebih dahulu.' })
  }
  if (!user.isDemo && !isStudentVerified(user, new Date())) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Fitur Teman Sekamar khusus mahasiswa terverifikasi. Verifikasi status mahasiswa Anda di halaman Profil.' })
  }
  return next()
})
