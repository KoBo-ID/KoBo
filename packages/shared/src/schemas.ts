import { z } from 'zod'

import { isCalendarDay } from './domain/calendarDay.ts'
import {
  containsContactInfo,
  LIFESTYLE_VALUES,
  MATCH_GENDERS,
  MATCH_KOS_TYPES,
} from './domain/matching.ts'
import { MAX_LEASE_MONTHS } from './domain/pricing.ts'
import { MAX_ROOMS_PER_KOS } from './limits.ts'
import {
  GENDER_FILTERS,
  PRICE_MAX,
  SEARCH_RADIUS_MAX,
  SEARCH_RADIUS_MIN,
  SORT_KEYS,
} from './search.ts'

const calendarDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isCalendarDay, { message: 'Tanggal tidak valid.' })

export const kosListInput = z
  .object({ limit: z.number().int().min(1).max(200).optional() })
  .optional()
export type KosListInput = z.infer<typeof kosListInput>

export const kosSearchInput = z
  .object({
    q: z.string().trim().max(100).default(''),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    radius: z.number().int().min(SEARCH_RADIUS_MIN).max(SEARCH_RADIUS_MAX).optional(),
    locationLabel: z.string().max(80).optional(),
    regionCode: z.string().regex(/^\d{2}(\.\d{2}){0,2}(\.\d{4})?$/).optional(),
    gender: z.enum(GENDER_FILTERS).default('all'),
    maxPrice: z.number().int().min(0).default(PRICE_MAX),
    discountOnly: z.boolean().default(false),
    surveyOnly: z.boolean().default(false),
    sort: z.enum(SORT_KEYS).default('rating'),
  })
  .refine((value) => (value.lat === undefined) === (value.lng === undefined), {
    message: 'lat dan lng harus diisi bersamaan.',
    path: ['lat'],
  })
export type KosSearchInput = z.input<typeof kosSearchInput>

export const idInput = z.object({ id: z.string().min(1).max(64) })

export const bookingCreateInput = z.object({
  roomId: z.string().min(1).max(64),
  startDate: calendarDay,
  durationMonths: z.number().int().min(1).max(MAX_LEASE_MONTHS),
})
export type BookingCreateInput = z.input<typeof bookingCreateInput>

export const rentalApplicationCreateInput = bookingCreateInput.extend({
  program: z.string().trim().max(80).optional(),
  semester: z.number().int().min(1).max(14).optional(),
  note: z.string().trim().max(500).optional(),
})

export const DOCUMENT_IMAGE_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/heic',
  'image/heif',
  'image/bmp',
] as const
export type DocumentImageContentType = (typeof DOCUMENT_IMAGE_CONTENT_TYPES)[number]
export const OWNER_DOC_CONTENT_TYPES = [
  ...DOCUMENT_IMAGE_CONTENT_TYPES,
  'application/pdf',
] as const
export type OwnerDocContentType = (typeof OWNER_DOC_CONTENT_TYPES)[number]

export const ktmPresignInput = z.object({
  contentType: z.enum(DOCUMENT_IMAGE_CONTENT_TYPES),
  contentLength: z.number().int().min(1).max(3_000_000),
})
export const sheeridStartInput = z.object({
  campusId: z.string().min(1),
  consent: z.literal(true),
})
export type SheeridStartInput = z.infer<typeof sheeridStartInput>

export const ktmConfirmInput = z.object({
  key: z.string(),
  campusId: z.string().min(1),
  nim: z.string().trim().min(3).max(30),
  nameOnCard: z.string().trim().min(2).max(80),
  validUntil: calendarDay.optional(),
  program: z.string().trim().max(80).optional(),
  consent: z.literal(true),
})
export const campusEmailCodeInput = z.object({ code: z.string().regex(/^\d{6}$/) })

export const APPLICATION_DECISION_REASONS = [
  'KAMAR_TIDAK_TERSEDIA',
  'MEMILIH_PENGAJU_LAIN',
  'TANGGAL_TIDAK_COCOK',
  'LAINNYA',
] as const
type ApplicationDecisionReasonKey = (typeof APPLICATION_DECISION_REASONS)[number]

export const APPLICATION_DECISION_REASON_LABEL: Record<ApplicationDecisionReasonKey, string> = {
  KAMAR_TIDAK_TERSEDIA: 'Kamar tidak tersedia',
  MEMILIH_PENGAJU_LAIN: 'Memilih pengaju lain',
  TANGGAL_TIDAK_COCOK: 'Tanggal mulai tidak cocok',
  LAINNYA: 'Alasan lain',
}
export const APPLICATION_DECISION_REASON_STUDENT_TEXT: Record<
  ApplicationDecisionReasonKey,
  string
> = {
  KAMAR_TIDAK_TERSEDIA: 'Kamar ini tidak tersedia untuk tanggal yang Anda ajukan.',
  MEMILIH_PENGAJU_LAIN: 'Pemilik menerima pengajuan lain untuk kamar ini.',
  TANGGAL_TIDAK_COCOK: 'Tanggal mulai sewa yang Anda ajukan tidak cocok untuk pemilik.',
  LAINNYA: 'Pemilik menolak dengan alasan lain.',
}

export const rentalApplicationDecisionInput = z.object({
  kosId: z.string().min(1).max(64),
  applicationId: z.string().min(1).max(64),
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.enum(APPLICATION_DECISION_REASONS).optional(),
  note: z.string().trim().max(200).optional(),
})

export const paymentIdInput = z.object({ paymentId: z.string().min(1).max(64) })
export const invoiceIdInput = z.object({ invoiceId: z.string().min(1).max(64) })

export const manualPaymentMethod = z.enum(['CASH', 'BANK_TRANSFER'])
export const recordManualInput = z
  .object({
    kosId: z.string().min(1).max(64),
    invoiceId: z.string().min(1).max(64),
    method: manualPaymentMethod,
    confirmedAmount: z.number().int().min(1),
    reference: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(
        /^[A-Za-z0-9 ./_-]+$/,
        'Nomor referensi hanya boleh huruf, angka, spasi, titik, garis miring, garis bawah, atau tanda hubung.',
      )
      .optional(),
    note: z.string().trim().max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.method === 'BANK_TRANSFER' && !value.reference) {
      ctx.addIssue({
        code: 'custom',
        path: ['reference'],
        message: 'Nomor referensi transfer wajib diisi.',
      })
    }

    if (value.method === 'CASH' && value.reference) {
      ctx.addIssue({
        code: 'custom',
        path: ['reference'],
        message: 'Pembayaran tunai tidak memakai nomor referensi.',
      })
    }
  })

export const OWNERSHIP_TYPES = ['PEMILIK', 'PENGELOLA_KUASA', 'LAINNYA'] as const
export const ownerRegisterInput = z.object({
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9][0-9 ()-]{7,18}$/, 'Nomor WhatsApp tidak valid. Contoh: 0812 3456 7890.'),
  ownershipType: z.enum(OWNERSHIP_TYPES).optional(),
})

export { MAX_ROOMS_PER_KOS, MAX_KOS_PER_OWNER } from './limits.ts'

const createTextSchema = (maxLength: number) => z.string().trim().min(1).max(maxLength)
const rupiah = z.number().int().min(1).max(50_000_000)

export const kosIdOnly = z.object({ kosId: z.string().min(1).max(64) })

export const facilityItemInput = z.object({
  label: createTextSchema(60),
  scope: z.enum(['KAMAR', 'GEDUNG']),
  group: z.enum([
    'KAMAR',
    'KEAMANAN',
    'PARKIR',
    'UTILITAS',
    'LAYANAN',
    'DAPUR',
    'LAINNYA',
  ]),
  status: z.enum(['INCLUDED', 'PAID']),
  fee: z.number().int().min(0).max(10_000_000).nullable().optional(),
  note: z.string().trim().max(80).optional(),
})

export const kosFieldsInput = z.object({
  name: createTextSchema(100),
  gender: z.enum(['CAMPUR', 'PUTRA', 'PUTRI']),
  address: createTextSchema(200),
  district: createTextSchema(80),
  city: createTextSchema(80),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  electricityType: z.enum(['INCLUDED', 'TOKEN']),
  privateAmenities: z.array(createTextSchema(60)).max(30).default([]),
  sharedAmenities: z.array(createTextSchema(60)).max(30).default([]),
  facilities: z.array(facilityItemInput).max(60).optional(),
  floors: z.number().int().min(1).max(60).optional(),
  yearBuilt: z.number().int().min(1900).max(2100).optional(),
  buildingAreaM2: z.number().int().min(1).max(100_000).optional(),
  studentDiscountAmount: z.number().int().min(0).max(5_000_000),
  applicationFee: z.number().int().min(0).max(1_000_000).optional(),
})

export const kosCreateInput = kosFieldsInput.extend({
  imageUrl: z
    .string()
    .trim()
    .max(500)
    .refine((value) => /^https?:\/\/\S+$/i.test(value), 'URL foto tidak valid')
    .optional(),
  initialRooms: z
    .object({
      count: z.number().int().min(1).max(MAX_ROOMS_PER_KOS),
      priceMonthly: rupiah,
    })
    .optional(),
})
export type KosCreateInput = z.input<typeof kosCreateInput>

export const kosUpdateInput = kosFieldsInput.extend({ kosId: z.string().min(1).max(64) })
export type KosUpdateInput = z.input<typeof kosUpdateInput>

export const roomFieldsInput = z.object({
  roomNumber: createTextSchema(20),
  floor: z.number().int().min(1).max(60),
  type: createTextSchema(60),
  size: createTextSchema(30),
  bedType: createTextSchema(60),
  priceMonthly: rupiah,
  maxOccupants: z.number().int().min(1).max(4).optional(),
  pricePerPersonMonthly: rupiah.nullable().optional(),
})
export const roomCreateInput = roomFieldsInput.extend({ kosId: z.string().min(1).max(64) })
export const roomUpdateInput = roomFieldsInput.extend({
  kosId: z.string().min(1).max(64),
  roomId: z.string().min(1).max(64),
})
export const roomDeleteInput = z.object({
  kosId: z.string().min(1).max(64),
  roomId: z.string().min(1).max(64),
})
export type RoomFieldsInput = z.input<typeof roomFieldsInput>

export const houseRuleInput = z.object({
  categoryTitle: createTextSchema(60),
  rules: z.array(createTextSchema(140)).min(1).max(15),
  penaltyAmount: z.number().int().min(0).max(10_000_000).optional(),
  penaltyClause: z.string().trim().max(300).optional(),
})
export const rulesSetInput = z.object({
  kosId: z.string().min(1).max(64),
  groups: z.array(houseRuleInput).max(10),
})

export const tenancyEndPreviewInput = z.object({
  kosId: z.string().min(1).max(64),
  tenancyId: z.string().min(1).max(64),
})

export const tenancyEndInput = z
  .object({
    kosId: z.string().min(1).max(64),
    tenancyId: z.string().min(1).max(64),
    arrears: z.enum(['KEEP', 'WAIVE']).optional(),
    waiverReason: z.string().trim().max(200).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.arrears === 'WAIVE' && (value.waiverReason?.length ?? 0) < 5) {
      ctx.addIssue({
        code: 'custom',
        path: ['waiverReason'],
        message: 'Alasan penghapusan tunggakan wajib diisi minimal 5 karakter.',
      })
    }
  })

export const kuitansiGetInput = z.object({
  receiptNo: z.number().int().min(1).max(2_000_000_000),
})

const rating = z.number().int().min(1).max(5)
export const reviewSubRatingsInput = z
  .object({
    cleanliness: rating.optional(),
    wifi: rating.optional(),
    owner: rating.optional(),
    quietness: rating.optional(),
  })
  .default({})
export const reviewFieldsInput = z.object({
  rating,
  subRatings: reviewSubRatingsInput,
  comment: z.string().trim().min(1).max(1500),
})
export const reviewCreateInput = reviewFieldsInput.extend({ tenancyId: z.string().min(1).max(64) })
export const reviewUpdateInput = reviewFieldsInput.extend({ reviewId: z.string().min(1).max(64) })
export type ReviewCreateInput = z.input<typeof reviewCreateInput>

export const reviewReplyInput = z.object({
  kosId: z.string().min(1).max(64),
  reviewId: z.string().min(1).max(64),
  text: z.string().trim().min(1).max(1000),
})

export const IMAGE_CONTENT_TYPES = ['image/webp', 'image/jpeg'] as const
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024
export const IMAGE_MAX_PER_KOS = 12

export const imagePresignInput = z.object({
  kosId: z.string().min(1).max(64),
  contentType: z.enum(IMAGE_CONTENT_TYPES),
  contentLength: z.number().int().min(1).max(IMAGE_MAX_BYTES),
  width: z.number().int().min(100).max(4000),
  baseId: z.uuid().optional(),
})
export const imageConfirmInput = z.object({
  kosId: z.string().min(1).max(64),
  key: z.string().min(1).max(200),
  width: z.number().int().min(100).max(4000),
  height: z.number().int().min(1).max(8000),
  order: z.number().int().min(0).max(100),
})
export const imageDeleteInput = z.object({
  kosId: z.string().min(1).max(64),
  imageId: z.string().min(1).max(64),
})
export const imageReorderInput = z.object({
  kosId: z.string().min(1).max(64),
  imageIds: z.array(z.string().min(1).max(64)).min(1).max(IMAGE_MAX_PER_KOS * 2),
})

export const VISIT_SLOTS = ['PAGI', 'SIANG'] as const
export const visitCreateInput = z.object({
  kosId: z.string().min(1).max(64),
  date: calendarDay,
  timeSlot: z.enum(VISIT_SLOTS),
  notes: z.string().trim().max(300).optional(),
})
export type VisitCreateInput = z.input<typeof visitCreateInput>
export const visitIdInput = z.object({ visitId: z.string().min(1).max(64) })
export const visitCompleteInput = z.object({
  kosId: z.string().min(1).max(64),
  visitId: z.string().min(1).max(64),
})

export const waitlistJoinInput = z.object({
  kosId: z.string().min(1).max(64),
  roomType: z.string().trim().min(1).max(60).nullable(),
})
export const waitlistEntryInput = z.object({ entryId: z.string().min(1).max(64) })
export const ownerWaitlistRemoveInput = z.object({
  kosId: z.string().min(1).max(64),
  entryId: z.string().min(1).max(64),
})

export const profilePhoneField = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 ()-]{7,18}$/, 'Nomor telepon tidak valid')
  .nullable()
export const profileCampusField = z.string().trim().max(80).nullable()
export const profileUpdateInput = z.object({
  name: z.string().trim().min(1).max(80),
  phone: profilePhoneField,
  campus: profileCampusField,
})
export type ProfileUpdateInput = z.input<typeof profileUpdateInput>

export const emergencyContactInput = z.object({
  name: z.string().trim().min(2).max(80),
  relation: z.string().trim().min(2).max(40),
  phone: z.string().trim().regex(/^\+?[0-9][0-9 ()-]{7,18}$/, 'Nomor telepon tidak valid'),
  consent: z.literal(true, {
    message: 'Persetujuan diperlukan agar kontak darurat dapat dihubungi.',
  }),
})
export type EmergencyContactInput = z.input<typeof emergencyContactInput>

export const acceptTermsInput = z.object({ version: z.string().min(1).max(40) })
export const notifyPrefInput = z.object({ optOut: z.boolean() })

export const tenantProfileInput = z
  .object({
    kosId: z.string().min(1).max(64),
    applicationId: z.string().min(1).max(64).optional(),
    tenancyId: z.string().min(1).max(64).optional(),
  })
  .refine((value) => (value.applicationId === undefined) !== (value.tenancyId === undefined), {
    message: 'Pilih satu pengajuan atau satu sewa.',
    path: ['applicationId'],
  })

const latitude = z.number().min(-11).max(6)
const longitude = z.number().min(95).max(141)

const createOwnerPlaceTextSchema = (maxLength: number) => z.string().trim().min(2).max(maxLength)

export const placeReverseInput = z.object({ lat: latitude, lng: longitude })
export type PlaceReverseInput = z.input<typeof placeReverseInput>

export const regionChildrenInput = z.object({
  parentCode: z.string().regex(/^\d{2}(\.\d{2}){0,2}(\.\d{4})?$/).optional(),
})
export const regionSearchInput = z.object({
  q: z.string().trim().min(2).max(60),
  level: z.number().int().min(1).max(4).optional(),
  limit: z.number().int().min(1).max(20).default(10),
})
export const regionLookupInput = z.object({
  code: z.string().regex(/^\d{2}(\.\d{2}){0,2}(\.\d{4})?$/),
})

export const campusBoxInput = z.object({
  minLat: z.number().min(-12).max(8),
  maxLat: z.number().min(-12).max(8),
  minLng: z.number().min(94).max(142),
  maxLng: z.number().min(94).max(142),
  limit: z.number().int().min(1).max(60).default(40),
})

export const campusSearchInput = z.object({
  q: z.string().trim().min(2).max(60),
  limit: z.number().int().min(1).max(20).default(10),
  scope: z.enum(['location', 'institution']).default('location'),
})

const PLACE_CATEGORY_ENUM = [
  'campus',
  'food',
  'minimarket',
  'laundry',
  'print',
  'atm',
  'pharmacy',
  'clinic',
  'hospital',
  'police',
  'worship',
  'gym',
  'cafe',
  'transit',
  'pasar',
] as const
export const placeCategoryEnum = z.enum(PLACE_CATEGORY_ENUM)

export const ownerPlaceKosInput = z.object({ kosId: z.string().min(1).max(64) })
export const ownerPlaceRefInput = ownerPlaceKosInput.extend({
  placeId: z.string().min(1).max(80),
})
export const ownerPlaceAddInput = ownerPlaceKosInput.extend({
  name: createOwnerPlaceTextSchema(80),
  category: placeCategoryEnum,
  lat: latitude,
  lng: longitude,
  note: createOwnerPlaceTextSchema(140).optional(),
})
export type OwnerPlaceAddInput = z.input<typeof ownerPlaceAddInput>

export const OWNER_DOC_KINDS = [
  'KTP',
  'SHM',
  'SHGB',
  'AJB',
  'GIRIK',
  'SPPT_PBB',
  'SURAT_KUASA',
  'SURAT_KETERANGAN',
] as const
export type OwnerDocKind = (typeof OWNER_DOC_KINDS)[number]
export const OWNER_DOC_LABEL: Record<OwnerDocKind, string> = {
  KTP: 'KTP pemilik',
  SHM: 'Sertifikat Hak Milik (SHM)',
  SHGB: 'Sertifikat Hak Guna Bangunan (SHGB)',
  AJB: 'Akta Jual Beli (AJB)',
  GIRIK: 'Girik / Letter C',
  SPPT_PBB: 'SPPT PBB',
  SURAT_KUASA: 'Surat kuasa dari pemilik',
  SURAT_KETERANGAN: 'Surat keterangan dari RT/RW atau kelurahan',
}
export const OWNER_PROOF_KINDS = [
  'SHM',
  'SHGB',
  'AJB',
  'GIRIK',
  'SPPT_PBB',
  'SURAT_KUASA',
  'SURAT_KETERANGAN',
] as const

export const ownerDocPresignInput = z.object({
  kind: z.enum(OWNER_DOC_KINDS),
  contentType: z.enum(OWNER_DOC_CONTENT_TYPES),
  contentLength: z.number().int().positive().max(10_000_000),
})
export const ownerDocSubmitInput = z.object({
  documents: z
    .array(z.object({ kind: z.enum(OWNER_DOC_KINDS), key: z.string().min(1).max(300) }))
    .min(1)
    .max(4),
  consent: z.literal(true),
})
export type OwnerDocPresignInput = z.infer<typeof ownerDocPresignInput>
export type OwnerDocSubmitInput = z.infer<typeof ownerDocSubmitInput>

const NO_CONTACT =
  'Jangan cantumkan nomor telepon, email, atau tautan. Gunakan obrolan KoBo setelah permintaan diterima.'
const hasNoContactInfo = (text: string) => !containsContactInfo(text)
const budgetStep = z
  .number()
  .int()
  .min(100_000)
  .max(PRICE_MAX)
  .refine((amount) => amount % 100_000 === 0, { message: 'Anggaran kelipatan Rp 100.000.' })
const rowId = z.string().min(1).max(64)

export const matchingProfileUpsertInput = z
  .object({
    displayName: z.string().trim().min(2, 'Nama tampilan minimal 2 karakter.').max(40),
    gender: z.enum(MATCH_GENDERS),
    birthYear: z.number().int().min(1950).max(2020),
    budgetMin: budgetStep,
    budgetMax: budgetStep,
    anchorLat: z.number().min(-11).max(6),
    anchorLng: z.number().min(95).max(141),
    anchorLabel: z.string().trim().min(1).max(80),
    radiusKm: z.number().int().min(1).max(15).default(3),
    moveInDate: calendarDay,
    smoking: z.enum(LIFESTYLE_VALUES.smoking),
    intro: z.string().trim().max(300).refine(hasNoContactInfo, { message: NO_CONTACT }).default(''),
    durationMonths: z.number().int().min(1).max(12).default(12),
    kosType: z.enum(MATCH_KOS_TYPES).optional(),
    roomShare: z.union([z.literal(2), z.literal(3)]).default(2),
    sleep: z.enum(LIFESTYLE_VALUES.sleep).default('BEBAS'),
    tidiness: z.enum(LIFESTYLE_VALUES.tidiness).default('BEBAS'),
    guests: z.enum(LIFESTYLE_VALUES.guests).default('BEBAS'),
    noise: z.enum(LIFESTYLE_VALUES.noise).default('BEBAS'),
    social: z.enum(LIFESTYLE_VALUES.social).default('BEBAS'),
    study: z.enum(LIFESTYLE_VALUES.study).default('BEBAS'),
    ac: z.enum(LIFESTYLE_VALUES.ac).default('BEBAS'),
    expenses: z.enum(LIFESTYLE_VALUES.expenses).default('BEBAS'),
  })
  .refine((value) => value.budgetMin <= value.budgetMax, {
    message: 'Anggaran minimum tidak boleh melebihi maksimum.',
    path: ['budgetMax'],
  })
export type MatchingProfileUpsertInput = z.input<typeof matchingProfileUpsertInput>

export const matchingSetActiveInput = z.object({ active: z.boolean() })
export const matchingMarkFoundInput = z.object({}).optional()
export const matchingEmailOptOutInput = z.object({ emailOptOut: z.boolean() })

export const DISCOVER_SORTS = ['skor', 'jarak'] as const
export const discoverInput = z
  .object({
    maxDistanceKm: z.number().min(1).max(15).optional(),
    budgetMin: z.number().int().min(0).max(PRICE_MAX).optional(),
    budgetMax: z.number().int().min(0).max(PRICE_MAX).optional(),
    moveInBefore: calendarDay.optional(),
    sort: z.enum(DISCOVER_SORTS).default('skor'),
    cursor: z.string().max(200).optional(),
  })
  .default({ sort: 'skor' })
export type DiscoverInput = z.input<typeof discoverInput>

export const matchingDetailInput = z.object({ profileId: rowId })

export const requestSendInput = z.object({
  profileId: rowId,
  message: z.string().trim().max(300).refine(hasNoContactInfo, { message: NO_CONTACT }).optional(),
})
export const requestIdInput = z.object({ requestId: rowId })
export const requestListInput = z.object({
  box: z.enum(['sent', 'received']),
  cursor: rowId.optional(),
})

export const connectionIdInput = z.object({ connectionId: rowId })
export const messageListInput = z.object({
  connectionId: rowId,
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(100).default(50),
})
export const messageSendInput = z.object({
  connectionId: rowId,
  body: z.string().trim().min(1, 'Pesan tidak boleh kosong.').max(1000),
  confirmContact: z.boolean().optional(),
})

export const shortlistAddInput = z.object({ connectionId: rowId, kosId: rowId })
export const shortlistRemoveInput = shortlistAddInput

export const blockInput = z.object({ profileId: rowId })
export const unblockInput = z.object({ blockId: rowId })
export const REPORT_REASONS = [
  'PELECEHAN',
  'SPAM_PENIPUAN',
  'PROFIL_PALSU',
  'KONTEN_TIDAK_PANTAS',
  'LAINNYA',
] as const
export const REPORT_REASON_LABEL: Record<(typeof REPORT_REASONS)[number], string> = {
  PELECEHAN: 'Pelecehan',
  SPAM_PENIPUAN: 'Spam atau penipuan',
  PROFIL_PALSU: 'Profil palsu (termasuk gender tidak sesuai)',
  KONTEN_TIDAK_PANTAS: 'Konten tidak pantas',
  LAINNYA: 'Alasan lain',
}
export const reportInput = z.object({
  profileId: rowId,
  reason: z.enum(REPORT_REASONS),
  detail: z.string().trim().max(500).default(''),
  connectionId: rowId.optional(),
  messageId: rowId.optional(),
})
export type ReportInput = z.input<typeof reportInput>
