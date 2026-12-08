export type RoomStatus = 'paid' | 'due' | 'overdue' | 'vacant' | 'booking'
export type InvoiceStatusName = 'UNPAID' | 'PAID' | 'WAIVED'
export type InvoiceBillingState = 'PAID' | 'OWED' | 'OVERDUE' | 'WAIVED' | 'NOT_BILLED'
export type ApplicationDecisionReason =
  | 'KAMAR_TIDAK_TERSEDIA'
  | 'MEMILIH_PENGAJU_LAIN'
  | 'TANGGAL_TIDAK_COCOK'
  | 'LAINNYA'
export type CampusVerifyMethod = 'EMAIL' | 'MICROSOFT' | 'GOOGLE' | 'KTM' | 'SHEERID'
export interface StudentVerificationStatus {
  state: 'NONE' | 'PENDING' | 'VERIFIED' | 'REJECTED' | 'EXPIRED'
  via: CampusVerifyMethod | null
  until: string | null
  campus: string | null
  reason: string | null
  attemptsLeft: number
  submittedAt: string | null
  slaText: string
  providers: { microsoft: boolean; google: boolean; sheerid?: boolean }
  accountCampusEmail: string | null
  campusId: string | null
  campusName: string | null
  lastRejectedDraft: {
    campusId: string | null
    campusName: string | null
    nameOnCard: string | null
    nim: string | null
    program: string | null
  } | null
}
export type WaitlistStatus =
  | 'WAITING'
  | 'OFFERED'
  | 'FULFILLED'
  | 'EXPIRED'
  | 'DECLINED'
  | 'LEFT'
  | 'REMOVED'

export type OwnerVerificationStatusName = 'BELUM_KIRIM' | 'MENUNGGU' | 'DISETUJUI' | 'DITOLAK'
export interface OwnerVerificationState {
  status: OwnerVerificationStatusName
  ownershipType: 'PEMILIK' | 'PENGELOLA_KUASA' | 'LAINNYA'
  reason: string | null
  attemptsLeft: number
  slaText: string
  documents: {
    kind:
      | 'KTP'
      | 'SHM'
      | 'SHGB'
      | 'AJB'
      | 'GIRIK'
      | 'SPPT_PBB'
      | 'SURAT_KUASA'
      | 'SURAT_KETERANGAN'
    status: 'PENDING' | 'APPROVED' | 'REJECTED'
    createdAt: string
  }[]
}
export interface OwnerDocPresign {
  key: string
  url: string
  headers: Record<string, string>
  expiresInSeconds: number
}

export type MatchGenderName = 'LAKI_LAKI' | 'PEREMPUAN'
export type MatchKosTypeName = 'CAMPUR' | 'PUTRA' | 'PUTRI'
export type MatchAgeBand = '<18' | '18-20' | '21-23' | '24-26' | '27+'
export type MatchBandName = 'COCOK_BANGET' | 'CUKUP_COCOK' | 'MUNGKIN_COCOK'
export type MatchPartKeyName = 'budget' | 'location' | 'moveIn' | 'duration' | 'lifestyle' | 'room'

export interface MatchLifestyle {
  sleep: 'AWAL' | 'NORMAL' | 'MALAM' | 'BEBAS'
  tidiness: 'SANTAI' | 'CUKUP' | 'RAPI' | 'BEBAS'
  smoking: 'MEROKOK' | 'TIDAK_MEROKOK_TOLERAN' | 'TIDAK_MAU_PEROKOK' | 'BEBAS'
  guests: 'JARANG' | 'KADANG' | 'SERING' | 'BEBAS'
  noise: 'TENANG' | 'SEDANG' | 'RAMAI' | 'BEBAS'
  social: 'INTROVERT' | 'SEIMBANG' | 'EKSTROVERT' | 'BEBAS'
  study: 'DI_KAMAR' | 'CAMPUR' | 'DI_LUAR' | 'BEBAS'
  ac: 'SELALU' | 'MALAM_SAJA' | 'TANPA_AC' | 'BEBAS'
  expenses: 'PATUNGAN' | 'SEBAGIAN' | 'TERPISAH' | 'BEBAS'
}

export interface MatchScorePart {
  key: MatchPartKeyName
  points: number
  max: number
  reason: string
}
export interface MatchScoreView {
  score: number
  band: MatchBandName
  approximate: boolean
  parts: MatchScorePart[]
}

export interface MyMatchingProfile extends MatchLifestyle {
  id: string
  displayName: string
  canSendRequests: boolean
  intro: string
  gender: MatchGenderName
  birthYear: number
  campusId: string | null
  active: boolean
  pausedAt: string | null
  hiddenByReportsAt: string | null
  emailOptOut: boolean
  budgetMin: number
  budgetMax: number
  anchorLat: number
  anchorLng: number
  anchorLabel: string
  radiusKm: number
  moveInDate: string
  durationMonths: number
  kosType: MatchKosTypeName
  roomShare: number
  completeness: number
}

export interface MatchCandidate extends MatchLifestyle {
  profileId: string
  displayName: string
  ageBand: MatchAgeBand
  gender: MatchGenderName
  campusLabel: string | null
  intro: string
  budgetMin: number
  budgetMax: number
  anchorLabel: string
  radiusKm: number
  distanceKm: number
  moveInDate: string
  durationMonths: number
  kosType: MatchKosTypeName
  roomShare: number
  lastActiveAt: string
  match: MatchScoreView
  relation: 'NONE' | 'REQUEST_SENT' | 'REQUEST_RECEIVED' | 'CONNECTED'
  requestId: string | null
  connectionId: string | null
}

export type DiscoverEmptyReason = 'NO_PROFILE' | 'INACTIVE' | 'COLD_START' | 'TOO_NARROW'
export interface DiscoverResult {
  items: MatchCandidate[]
  nextCursor: string | null
  emptyReason: DiscoverEmptyReason | null
  widenHint?: { radiusKm: number; extra: number }
}

export type PartnerRequestStatusName = 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'CANCELLED' | 'EXPIRED'
export interface PartnerRef {
  profileId: string | null
  displayName: string
  deleted: boolean
  ageBand: MatchAgeBand | null
}
export interface PartnerRequestView {
  id: string
  direction: 'sent' | 'received'
  partner: PartnerRef
  message: string
  status: PartnerRequestStatusName
  createdAt: string
  expiresAt: string
  match: MatchScoreView | null
  blockedByCap: boolean
}
export interface PartnerRequestList {
  items: PartnerRequestView[]
  nextCursor: string | null
  pendingSlotsLeft: number
  sentTodayLeft: number
}

export type PartnerEndReasonName = 'ENDED_BY_USER' | 'BLOCKED' | 'PROFILE_DELETED' | 'SELESAI'
export interface PartnerConnectionView {
  id: string
  partner: PartnerRef
  createdAt: string
  endedAt: string | null
  endReason: PartnerEndReasonName | null
  unread: number
  lastMessage: { body: string; mine: boolean; createdAt: string } | null
  match: MatchScoreView | null
}

export interface PartnerMessageView {
  id: string
  mine: boolean
  body: string
  createdAt: string
}
export interface PartnerMessagePage {
  items: PartnerMessageView[]
  nextCursor: string | null
  canSend: boolean
}
export type PartnerMessageSendResult =
  | { sent: true; message: PartnerMessageView }
  | { sent: false; needsConfirm: true }

export interface ShortlistShareableRoom {
  roomId: string
  type: string
  pricePerPerson: number | null
  priceMonthly: number
  maxOccupants: number
}

export interface SharedShortlistEntry {
  kosId: string
  addedBy: string
  slug: string
  name: string
  city: string
  district: string
  priceFrom: number
  shareable: ShortlistShareableRoom | null
  addedByMe: boolean
  createdAt: string
}
export interface KosCandidate {
  kosId: string
  slug: string
  name: string
  city: string
  district: string
  status: 'SHAREABLE' | 'ASK_OWNER'
  price: number
  priceUnit: 'PER_KAMAR' | 'PER_ORANG'
  roomsFitting: number
  inShortlist: boolean
}

export interface MatchBlockView {
  id: string
  profileId: string | null
  displayName: string
  createdAt: string
}

export interface MatchingUnread {
  messages: number
  requests: number
  perConnection: Record<string, number>
}
