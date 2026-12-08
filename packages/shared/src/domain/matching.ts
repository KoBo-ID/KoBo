import { parseCalendarDay } from './calendarDay.ts'
import { haversineMeters } from './geo.ts'

export const MATCH_GENDERS = ['LAKI_LAKI', 'PEREMPUAN'] as const
export type MatchGender = (typeof MATCH_GENDERS)[number]

export const MATCH_KOS_TYPES = ['CAMPUR', 'PUTRA', 'PUTRI'] as const
export type MatchKosType = (typeof MATCH_KOS_TYPES)[number]

export const LIFESTYLE_VALUES = {
  sleep: ['AWAL', 'NORMAL', 'MALAM', 'BEBAS'],
  tidiness: ['SANTAI', 'CUKUP', 'RAPI', 'BEBAS'],
  smoking: ['MEROKOK', 'TIDAK_MEROKOK_TOLERAN', 'TIDAK_MAU_PEROKOK', 'BEBAS'],
  guests: ['JARANG', 'KADANG', 'SERING', 'BEBAS'],
  noise: ['TENANG', 'SEDANG', 'RAMAI', 'BEBAS'],
  social: ['INTROVERT', 'SEIMBANG', 'EKSTROVERT', 'BEBAS'],
  study: ['DI_KAMAR', 'CAMPUR', 'DI_LUAR', 'BEBAS'],
  ac: ['SELALU', 'MALAM_SAJA', 'TANPA_AC', 'BEBAS'],
  expenses: ['PATUNGAN', 'SEBAGIAN', 'TERPISAH', 'BEBAS'],
} as const
export type LifestyleKey = keyof typeof LIFESTYLE_VALUES
export const LIFESTYLE_KEYS = Object.keys(LIFESTYLE_VALUES) as LifestyleKey[]
export type LifestyleValue<K extends LifestyleKey> = (typeof LIFESTYLE_VALUES)[K][number]
export type LifestyleAnswers = { [K in LifestyleKey]: LifestyleValue<K> }

export const LIFESTYLE_LABEL: Record<LifestyleKey, string> = {
  sleep: 'Jam tidur',
  tidiness: 'Kerapian',
  smoking: 'Merokok',
  guests: 'Tamu',
  noise: 'Kebisingan',
  social: 'Sifat sosial',
  study: 'Tempat belajar',
  ac: 'Pemakaian AC',
  expenses: 'Pengeluaran bersama',
}
export const LIFESTYLE_VALUE_LABEL: { [K in LifestyleKey]: Record<LifestyleValue<K>, string> } = {
  sleep: { AWAL: 'Tidur awal', NORMAL: 'Tidur normal', MALAM: 'Begadang', BEBAS: 'Bebas' },
  tidiness: { SANTAI: 'Santai', CUKUP: 'Cukup rapi', RAPI: 'Sangat rapi', BEBAS: 'Bebas' },
  smoking: {
    MEROKOK: 'Merokok',
    TIDAK_MEROKOK_TOLERAN: 'Tidak merokok, toleran',
    TIDAK_MAU_PEROKOK: 'Tidak mau teman perokok',
    BEBAS: 'Bebas',
  },
  guests: {
    JARANG: 'Jarang ada tamu',
    KADANG: 'Kadang-kadang',
    SERING: 'Sering ada tamu',
    BEBAS: 'Bebas',
  },
  noise: { TENANG: 'Tenang', SEDANG: 'Sedang', RAMAI: 'Ramai', BEBAS: 'Bebas' },
  social: {
    INTROVERT: 'Lebih suka sendiri',
    SEIMBANG: 'Seimbang',
    EKSTROVERT: 'Suka bersosialisasi',
    BEBAS: 'Bebas',
  },
  study: {
    DI_KAMAR: 'Belajar di kamar',
    CAMPUR: 'Campur',
    DI_LUAR: 'Belajar di luar',
    BEBAS: 'Bebas',
  },
  ac: {
    SELALU: 'AC selalu menyala',
    MALAM_SAJA: 'AC malam saja',
    TANPA_AC: 'Tanpa AC',
    BEBAS: 'Bebas',
  },
  expenses: {
    PATUNGAN: 'Patungan',
    SEBAGIAN: 'Sebagian dibagi',
    TERPISAH: 'Terpisah',
    BEBAS: 'Bebas',
  },
}

export const LIFESTYLE_DEFAULTS: Omit<LifestyleAnswers, 'smoking'> = {
  sleep: 'BEBAS',
  tidiness: 'BEBAS',
  guests: 'BEBAS',
  noise: 'BEBAS',
  social: 'BEBAS',
  study: 'BEBAS',
  ac: 'BEBAS',
  expenses: 'BEBAS',
}

export interface MatchInput extends LifestyleAnswers {
  gender: MatchGender
  budgetMin: number
  budgetMax: number
  anchorLat: number
  anchorLng: number
  radiusKm: number
  moveInDate: string
  durationMonths: number
  kosType: MatchKosType
  roomShare: number
}

export type MatchPartKey = 'budget' | 'location' | 'moveIn' | 'duration' | 'lifestyle' | 'room'
export interface MatchPart {
  key: MatchPartKey
  points: number
  max: number
  reason: string
}
export interface MatchResult {
  score: number
  parts: MatchPart[]
  approximate: boolean
}

export const MATCH_WEIGHTS: Record<MatchPartKey, number> = {
  budget: 30,
  location: 25,
  moveIn: 15,
  duration: 10,
  lifestyle: 15,
  room: 5,
}
const PART_ORDER: MatchPartKey[] = ['budget', 'location', 'moveIn', 'duration', 'lifestyle', 'room']

export const BUDGET_STEP = 100_000
const MOVE_IN_WINDOW_DAYS = 60
export const BEBAS_SCORE = 0.75
export const APPROXIMATE_BEBAS_FIELDS = 6
const METERS_PER_KILOMETER = 1000
const MILLISECONDS_PER_DAY = 86_400_000
const SAME_ANCHOR_KM = 0.05
const EXACT_BUDGET_FRACTION = 0.999
const CLOSE_BUDGET_FRACTION = 0.6
const ADJACENT_LEVEL_SCORE = 0.5
const BAND_MATCH_SCORE = 75
const BAND_FAIR_SCORE = 50
const MIN_CONTACT_DIGITS = 9
const ROUNDING_EPSILON = 1e-9
const MAX_SCORE = 100

export type HardFilterReason = 'GENDER' | 'BUDGET' | 'JARAK' | 'MEROKOK'

type AnchorPoint = Pick<MatchInput, 'anchorLat' | 'anchorLng'>
type BudgetRange = Pick<MatchInput, 'budgetMin' | 'budgetMax'>

function clamp01(value: number): number {
  if (value < 0) {
    return 0
  }
  return value > 1 ? 1 : value
}

export function anchorDistanceKm(first: AnchorPoint, second: AnchorPoint): number {
  const meters = haversineMeters(
    { lat: first.anchorLat, lng: first.anchorLng },
    { lat: second.anchorLat, lng: second.anchorLng },
  )
  return meters / METERS_PER_KILOMETER
}

export function hardFilter(first: MatchInput, second: MatchInput): HardFilterReason | null {
  if (first.gender !== second.gender) {
    return 'GENDER'
  }
  if (Math.max(first.budgetMin, second.budgetMin) > Math.min(first.budgetMax, second.budgetMax)) {
    return 'BUDGET'
  }
  if (anchorDistanceKm(first, second) > Math.min(first.radiusKm, second.radiusKm)) {
    return 'JARAK'
  }
  const isFirstSmoker = first.smoking === 'MEROKOK'
  const isSecondSmoker = second.smoking === 'MEROKOK'
  const doesFirstAvoidSmokers = first.smoking === 'TIDAK_MAU_PEROKOK'
  const doesSecondAvoidSmokers = second.smoking === 'TIDAK_MAU_PEROKOK'
  if ((isFirstSmoker && doesSecondAvoidSmokers) || (isSecondSmoker && doesFirstAvoidSmokers)) {
    return 'MEROKOK'
  }
  return null
}

export function budgetFraction(first: BudgetRange, second: BudgetRange): number {
  const overlap = Math.max(
    0,
    Math.min(first.budgetMax, second.budgetMax) - Math.max(first.budgetMin, second.budgetMin),
  )
  const union =
    Math.max(first.budgetMax, second.budgetMax) - Math.min(first.budgetMin, second.budgetMin)
  return clamp01(Math.max(overlap, BUDGET_STEP) / Math.max(union, BUDGET_STEP))
}

export function lifestyleFieldScore<K extends LifestyleKey>(
  key: K,
  first: LifestyleValue<K>,
  second: LifestyleValue<K>,
): number {
  if (first === 'BEBAS' || second === 'BEBAS') {
    return BEBAS_SCORE
  }

  const levels: readonly string[] = LIFESTYLE_VALUES[key]
  const gap = Math.abs(levels.indexOf(first) - levels.indexOf(second))
  if (gap === 0) {
    return 1
  }
  return gap === 1 ? ADJACENT_LEVEL_SCORE : 0
}

const dayNumber = (text: string): number => {
  const parsed = parseCalendarDay(text)
  return parsed ? Date.UTC(parsed.y, parsed.m - 1, parsed.d) / MILLISECONDS_PER_DAY : Number.NaN
}

const formatKm = (kilometers: number) => {
  return `${(Math.round(kilometers * 10) / 10).toString().replace('.', ',')} km`
}
const rupiahShort = (amount: number) => `Rp ${(amount / 1_000_000).toString().replace('.', ',')} jt`

function bebasCount(answers: LifestyleAnswers): number {
  return LIFESTYLE_KEYS.filter((key) => answers[key] === 'BEBAS').length
}

export const isLifestyleThin = (answers: LifestyleAnswers): boolean => {
  return bebasCount(answers) >= APPROXIMATE_BEBAS_FIELDS
}

function budgetReason(first: MatchInput, second: MatchInput, fraction: number): string {
  if (fraction >= EXACT_BUDGET_FRACTION) {
    return 'Anggaran sama persis.'
  }
  if (fraction >= CLOSE_BUDGET_FRACTION) {
    return 'Anggaran hampir sama.'
  }
  const overlapMin = rupiahShort(Math.max(first.budgetMin, second.budgetMin))
  const overlapMax = rupiahShort(Math.min(first.budgetMax, second.budgetMax))
  return `Anggaran saling beririsan sebagian (${overlapMin}–${overlapMax}).`
}

function durationReason(first: MatchInput, second: MatchInput): string {
  if (first.durationMonths === second.durationMonths) {
    return `Sama-sama ${first.durationMonths} bulan.`
  }
  const shorter = Math.min(first.durationMonths, second.durationMonths)
  const longer = Math.max(first.durationMonths, second.durationMonths)
  return `Lama sewa ${shorter} dan ${longer} bulan.`
}

function roomReason(isSameShare: boolean, isKosTypeOk: boolean): string {
  if (isSameShare && isKosTypeOk) {
    return 'Jumlah penghuni kamar dan jenis kos cocok.'
  }
  if (isSameShare) {
    return 'Jenis kos berbeda.'
  }
  return isKosTypeOk ? 'Jumlah penghuni kamar berbeda.' : 'Jumlah penghuni dan jenis kos berbeda.'
}

function distributePoints(raw: number[], score: number): number[] {
  const points = raw.map((value) => Math.floor(value + ROUNDING_EPSILON))
  let remainingPoints = score - points.reduce((sum, value) => sum + value, 0)
  const withRemainder = raw.map((value, index) => ({
    index,
    remainder: value - (points[index] ?? 0),
  }))
  const byRemainder = withRemainder.sort((first, second) => {
    return second.remainder - first.remainder || first.index - second.index
  })

  for (const { index, remainder } of byRemainder) {
    if (remainingPoints <= 0 || remainder < ROUNDING_EPSILON) {
      break
    }
    const current = points[index]
    if (current === undefined) {
      continue
    }
    points[index] = current + 1
    remainingPoints -= 1
  }

  return points
}

export function matchScore(first: MatchInput, second: MatchInput): MatchResult {
  const budget = budgetFraction(first, second)
  const distanceKm = anchorDistanceKm(first, second)
  const radius = Math.min(first.radiusKm, second.radiusKm)
  const location = clamp01(1 - distanceKm / radius)
  const days = Math.abs(dayNumber(first.moveInDate) - dayNumber(second.moveInDate))
  const moveIn = Number.isFinite(days) ? clamp01(1 - days / MOVE_IN_WINDOW_DAYS) : 0
  const duration =
    Math.min(first.durationMonths, second.durationMonths) /
    Math.max(first.durationMonths, second.durationMonths)
  const lifestyleSum = LIFESTYLE_KEYS.reduce((sum, key) => {
    return sum + lifestyleFieldScore(key, first[key] as never, second[key] as never)
  }, 0)
  const lifestyle = lifestyleSum / LIFESTYLE_KEYS.length
  const isSameShare = first.roomShare === second.roomShare
  const isKosTypeOk =
    first.kosType === second.kosType || first.kosType === 'CAMPUR' || second.kosType === 'CAMPUR'
  const room = 0.5 * (isSameShare ? 1 : 0) + 0.5 * (isKosTypeOk ? 1 : 0)

  const fractions: Record<MatchPartKey, number> = {
    budget,
    location,
    moveIn,
    duration,
    lifestyle,
    room,
  }
  const approximate = isLifestyleThin(first) || isLifestyleThin(second)

  const reasons: Record<MatchPartKey, string> = {
    budget: budgetReason(first, second, budget),
    location:
      distanceKm < SAME_ANCHOR_KM
        ? 'Titik acuan sama.'
        : `Titik acuan berjarak sekitar ${formatKm(distanceKm)}.`,
    moveIn:
      days < 1
        ? 'Rencana pindah di hari yang sama.'
        : `Rencana pindah berbeda ${Math.round(days)} hari.`,
    duration: durationReason(first, second),
    lifestyle: approximate
      ? 'Gaya hidup belum banyak diisi.'
      : `Kecocokan gaya hidup ${Math.round(lifestyle * 100)}%.`,
    room: roomReason(isSameShare, isKosTypeOk),
  }

  const raw = PART_ORDER.map((key) => MATCH_WEIGHTS[key] * fractions[key])
  const rawTotal = raw.reduce((sum, value) => sum + value, 0)
  const score = Math.max(0, Math.min(MAX_SCORE, Math.round(rawTotal + ROUNDING_EPSILON)))
  const points = distributePoints(raw, score)

  return {
    score,
    approximate,
    parts: PART_ORDER.map((key, index) => ({
      key,
      points: points[index] ?? 0,
      max: MATCH_WEIGHTS[key],
      reason: reasons[key],
    })),
  }
}

export type MatchBand = 'COCOK_BANGET' | 'CUKUP_COCOK' | 'MUNGKIN_COCOK'

export function matchBand(score: number): MatchBand {
  if (score >= BAND_MATCH_SCORE) {
    return 'COCOK_BANGET'
  }
  return score >= BAND_FAIR_SCORE ? 'CUKUP_COCOK' : 'MUNGKIN_COCOK'
}

export const MATCH_BAND_LABEL: Record<MatchBand, string> = {
  COCOK_BANGET: 'Cocok banget',
  CUKUP_COCOK: 'Cukup cocok',
  MUNGKIN_COCOK: 'Mungkin cocok',
}

export const MIN_MATCH_AGE = 18
export type AgeBand = '<18' | '18-20' | '21-23' | '24-26' | '27+'

export const ageOf = (birthYear: number, now: Date): number => now.getUTCFullYear() - birthYear

export function ageBand(birthYear: number, now: Date): AgeBand {
  const age = ageOf(birthYear, now)
  if (age < MIN_MATCH_AGE) {
    return '<18'
  }
  if (age <= 20) {
    return '18-20'
  }
  if (age <= 23) {
    return '21-23'
  }
  if (age <= 26) {
    return '24-26'
  }
  return '27+'
}

const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i
const URL_LIKE = /(https?:\/\/|www\.|\bwa\.me\b|\bt\.me\b|\bwhatsapp\.com\b|\b[a-z0-9-]+\.(?:com|co\.id|id|net|org|me|io|link|ly|gl)\b)/i
const HANDLE = /(?:^|[\s(])@[a-z0-9_.]{2,}/i
const DIGIT_RUN = /\+?\d[\d\s-]{6,}\d/g
const DOTTED_PHONE = /(?:\+62|(?<!\d)0)8[\d.\s-]{7,}\d/g
const digitsIn = (text: string) => text.replace(/\D/g, '').length

export function containsContactInfo(text: string): boolean {
  if (EMAIL.test(text) || URL_LIKE.test(text) || HANDLE.test(text)) {
    return true
  }

  for (const run of text.match(DIGIT_RUN) ?? []) {
    for (const piece of run.split(/\s+-\s+/)) {
      if (digitsIn(piece) >= MIN_CONTACT_DIGITS) {
        return true
      }
    }
  }
  for (const run of text.match(DOTTED_PHONE) ?? []) {
    if (digitsIn(run) >= MIN_CONTACT_DIGITS) {
      return true
    }
  }
  return false
}
