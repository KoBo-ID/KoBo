import { TRPCError } from '@trpc/server'
import type { PrismaClient } from '../db/client.ts'
import { consentsRequired } from '../consents.ts'
import { isStudentVerified, TERMS_VERSION } from '@kobo/shared/domain'
import type { StudentVerificationStatus } from '@kobo/shared/types'
import { getStudentVerificationStatus } from '../studentVerification/verifier.ts'
import { acceptTermsInput, emergencyContactInput, notifyPrefInput, profileUpdateInput } from '@kobo/shared/schemas'
import { studentVerificationRequired } from '../studentGate.ts'
import { authedProcedure, publicProcedure, router } from './trpc.ts'

export interface MeResult {
  user: { id: string; name: string; email: string; image: string | null; phone: string | null; campus: string | null; campusEmail: string | null; isDemo: boolean }
  isOwner: boolean
  ownerProfileId: string | null
  ownerApproved: boolean | null
  ownerStatus: 'BELUM_KIRIM' | 'MENUNGGU' | 'DISETUJUI' | 'DITOLAK' | null
  campusVerified: boolean
  studentVerification: StudentVerificationStatus
  emergencyContact: { name: string; relation: string; phone: string } | null
  termsCurrent: boolean
  termsVersion: string
  profileConsentsRequired: boolean
  notifyOptOut: boolean
  studentVerificationRequired: boolean
}

export interface ProvidersResult {
  google: boolean
}

async function refuseDemo(prisma: PrismaClient, userId: string, message: string): Promise<void> {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { isDemo: true } })
  if (u.isDemo) throw new TRPCError({ code: 'FORBIDDEN', message })
}

export const authRouter = router({
  providers: publicProcedure.query(({ ctx }): ProvidersResult => ({ google: Boolean(ctx.auth.options.socialProviders?.google) })),

  me: publicProcedure.query(async ({ ctx }): Promise<MeResult | null> => {
    const session = await ctx.getSession()
    if (!session) return null
    const u = await ctx.prisma.user.findUnique({ where: { id: session.user.id }, include: { ownerProfile: { select: { id: true, verificationStatus: true } } } })
    if (!u) return null
    const now = new Date()
    const providers = { ...ctx.auth.campusIdpProviders, sheerid: !!ctx.sheerid }
    const studentVerification = await getStudentVerificationStatus(ctx.prisma, u.id, now, providers)
    return {
      user: { id: u.id, name: u.name, email: u.email, image: u.image, phone: u.phone, campus: u.campus, campusEmail: u.campusEmail, isDemo: u.isDemo },
      isOwner: u.ownerProfile !== null,
      ownerProfileId: u.ownerProfile?.id ?? null,
      ownerApproved: u.ownerProfile ? u.ownerProfile.verificationStatus === 'DISETUJUI' : null,
      ownerStatus: u.ownerProfile?.verificationStatus ?? null,
      campusVerified: isStudentVerified(u, now),
      studentVerification,
      emergencyContact: u.emergencyContactName && u.emergencyContactPhone && u.emergencyContactConsentAt
        ? { name: u.emergencyContactName, relation: u.emergencyContactRelation ?? '', phone: u.emergencyContactPhone }
        : null,
      termsCurrent: u.termsVersion === TERMS_VERSION,
      termsVersion: TERMS_VERSION,
      profileConsentsRequired: consentsRequired() && !u.isDemo,
      notifyOptOut: u.notifyOptOut,
      studentVerificationRequired: studentVerificationRequired() && !u.isDemo,
    }
  }),

  updateProfile: authedProcedure.input(profileUpdateInput).mutation(async ({ ctx, input }): Promise<{ id: string }> => {
    await ctx.prisma.user.update({ where: { id: ctx.user.id }, data: { name: input.name, phone: input.phone, campus: input.campus || null } })
    return { id: ctx.user.id }
  }),

  updateEmergencyContact: authedProcedure.input(emergencyContactInput).mutation(async ({ ctx, input }): Promise<{ id: string }> => {
    const u = await ctx.prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id }, select: { isDemo: true } })
    if (u.isDemo) throw new TRPCError({ code: 'FORBIDDEN', message: 'Akun demo bersifat hanya-baca dan tidak dapat menyimpan kontak darurat.' })
    await ctx.prisma.user.update({
      where: { id: ctx.user.id },
      data: { emergencyContactName: input.name, emergencyContactRelation: input.relation, emergencyContactPhone: input.phone, emergencyContactConsentAt: new Date() },
    })
    return { id: ctx.user.id }
  }),

  clearEmergencyContact: authedProcedure.mutation(async ({ ctx }): Promise<{ id: string }> => {
    await refuseDemo(ctx.prisma, ctx.user.id, 'Akun demo bersifat hanya-baca dan tidak dapat mengubah kontak darurat.')
    await ctx.prisma.user.update({
      where: { id: ctx.user.id },
      data: { emergencyContactName: null, emergencyContactRelation: null, emergencyContactPhone: null, emergencyContactConsentAt: null },
    })
    return { id: ctx.user.id }
  }),

  acceptTerms: authedProcedure.input(acceptTermsInput).mutation(async ({ ctx, input }): Promise<{ version: string }> => {
    await refuseDemo(ctx.prisma, ctx.user.id, 'Akun demo bersifat hanya-baca dan tidak dapat menyetujui syarat.')
    if (input.version !== TERMS_VERSION) throw new TRPCError({ code: 'CONFLICT', message: 'Syarat telah diperbarui. Muat ulang halaman lalu baca versi terbaru.' })
    await ctx.prisma.user.update({ where: { id: ctx.user.id }, data: { termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() } })
    return { version: TERMS_VERSION }
  }),

  setNotifyOptOut: authedProcedure.input(notifyPrefInput).mutation(async ({ ctx, input }): Promise<{ optOut: boolean }> => {
    await refuseDemo(ctx.prisma, ctx.user.id, 'Akun demo bersifat hanya-baca dan tidak dapat mengubah pengaturan notifikasi.')
    await ctx.prisma.user.update({ where: { id: ctx.user.id }, data: { notifyOptOut: input.optOut } })
    return { optOut: input.optOut }
  }),
})
