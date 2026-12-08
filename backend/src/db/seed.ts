import { readFileSync } from 'node:fs'

import { addDays, addMonths, todayWIB } from '@kobo/shared/domain'
import { itemsFromArrays, type FacilityItem } from '@kobo/shared/facilities'

import { DEMO_EMAILS, DEMO_TEMAN_CONNECTION_ID } from '../demo.ts'
import type { PrismaClient } from './client.ts'
import rawData from './seedData.json' with { type: 'json' }

interface MockRoom {
  id: string
  roomNumber: string
  floor: number
  roomType: string
  size: string
  bedType: string
  priceMonthly: number
  status: 'paid' | 'due' | 'overdue' | 'vacant' | 'booking'
  tenantName?: string
  tenantPhone?: string
  tenantCampus?: string
  daysOverdue?: number
}

interface MockKos {
  id: string
  name: string
  slug: string
  gender: 'campur' | 'putra' | 'putri'
  address: string
  district: string
  city: string
  coordinates: { lat: number; lng: number }
  campusProximity: { campusId: string; distanceMeters: number }
  rating: number
  reviewCount: number
  priceMonthlyStart: number
  studentDiscountAmount: number
  images: string[]
  privateAmenities: string[]
  sharedAmenities: string[]
  electricityType: 'included' | 'token'
  totalRooms: number
  availableRooms: number
  owner: {
    id: string
    name: string
    phone: string
    avatar: string
    responseRate: string
    memberSince: string
    verified: boolean
    bio?: string
  }
  rules: {
    id: string
    tier: number
    categoryTitle: string
    rules: string[]
    penaltyAmount?: number
    penaltyClause?: string
  }[]
  pois: {
    id: string
    category: string
    name: string
    distanceMeters: number
    walkMinutes: number
    description: string
  }[]
  rooms: MockRoom[]
}

interface MockReview {
  kosId: string
  authorName: string
  authorCampus: string
  ratingOverall: number
  subRatings: { cleanliness: number; wifi: number; owner: number; quietness: number }
  comment: string
  ownerReply?: { text: string }
}

type SeedInput = {
  campuses: {
    id: string
    name: string
    shortName: string
    city: string
    coordinates: { lat: number; lng: number }
  }[]
  kos: MockKos[]
  reviews: MockReview[]
}

function seedInput(): SeedInput {
  const filePath = process.env.KOBO_SEED_FILE
  const data = filePath ? JSON.parse(readFileSync(filePath, 'utf8')) : rawData
  return data as unknown as SeedInput
}

const EMAIL_DOMAINS: Record<string, string[]> = {
  'binus-syahdan': ['binus.ac.id'],
  'binus-anggrek': ['binus.ac.id'],
  'binus-kijang': ['binus.ac.id'],
  'ui-depok': ['ui.ac.id'],
  'itb-ganesha': ['itb.ac.id', 'students.itb.ac.id'],
  'ipb-dramaga': ['apps.ipb.ac.id'],
  'umn-gading-serpong': ['student.umn.ac.id'],
  'president-university': ['student.president.ac.id'],
  'undip-tembalang': ['students.undip.ac.id'],
  'ugm-bulaksumur': ['mail.ugm.ac.id'],
  'uns-kentingan': ['student.uns.ac.id'],
  'its-sukolilo': ['student.its.ac.id'],
  'ub-malang': ['student.ub.ac.id'],
  'untirta-serang': ['untirta.ac.id'],
  'unsil-tasikmalaya': ['student.unsil.ac.id'],
  'unsoed-purwokerto': ['mhs.unsoed.ac.id'],
  'uksw-salatiga': ['student.uksw.edu'],
  'unej-jember': ['mail.unej.ac.id'],
}

const STUDENT_EMAIL_DOMAINS: Record<string, string[]> = {
  'binus-syahdan': ['binus.ac.id'],
  'binus-anggrek': ['binus.ac.id'],
  'binus-kijang': ['binus.ac.id'],
  'itb-ganesha': ['students.itb.ac.id'],
  'ipb-dramaga': ['apps.ipb.ac.id'],
  'umn-gading-serpong': ['student.umn.ac.id'],
  'ugm-bulaksumur': ['mail.ugm.ac.id'],
  'uns-kentingan': ['student.uns.ac.id'],
  'its-sukolilo': ['student.its.ac.id'],
  'ub-malang': ['student.ub.ac.id'],
  'unsoed-purwokerto': ['student.unsoed.ac.id', 'mhs.unsoed.ac.id'],
  'undip-tembalang': ['students.undip.ac.id'],
  'president-university': ['student.president.ac.id'],
  'unsil-tasikmalaya': ['student.unsil.ac.id'],
  'uksw-salatiga': ['student.uksw.edu'],
}

export const AFFILIATED_CAMPUSES = [
  { campusId: 'binus', label: 'BINUS University' },
]

const CAMPUS_PARENT: Record<string, string> = {
  'binus-syahdan': 'binus',
  'binus-anggrek': 'binus',
  'binus-kijang': 'binus',
}

const BINUS_TENANT = '3485b963-82ba-4a6f-810f-b5cc226ff898'
const ENTRA_TENANT_IDS: Record<string, string[]> = {
  'binus-syahdan': [BINUS_TENANT],
  'binus-anggrek': [BINUS_TENANT],
  'binus-kijang': [BINUS_TENANT],
  'itb-ganesha': ['db6e1183-4c65-405c-82ce-7cd53fa6e9dc'],
  'undip-tembalang': ['03290435-ff74-45d1-aeaa-173677221cf8'],
  'its-sukolilo': ['1d5169ac-c7cb-4275-9764-bf8c9c364a4c'],
}

const INSTITUTION_CAMPUSES = [
  {
    id: 'binus',
    name: 'BINUS University',
    shortName: 'BINUS University',
    city: '',
    lat: -6.2001,
    lng: 106.7852,
    kind: 'institution',
    parentId: null,
    emailDomains: ['binus.ac.id'],
    studentEmailDomains: ['binus.ac.id'],
    entraTenantIds: [BINUS_TENANT],
    aliases: ['binus', 'bina nusantara', 'universitas bina nusantara', 'binus university'],
  },
]

const MONTHS: Record<string, number> = {
  Januari: 1, Februari: 2, Maret: 3, April: 4, Mei: 5, Juni: 6, Juli: 7, Agustus: 8,
  September: 9, Oktober: 10, November: 11, Desember: 12,
}

const FIRST = ['Aditya', 'Bagas', 'Citra', 'Dewi', 'Eko', 'Farah', 'Galih', 'Hana', 'Indra', 'Jihan', 'Kirana', 'Lukman', 'Maya', 'Naufal', 'Oki', 'Putri', 'Qori', 'Rina', 'Satria', 'Tiara']
const LAST = ['Pratama', 'Wijaya', 'Santoso', 'Lestari', 'Hidayat', 'Kusuma', 'Saputra', 'Nugroho', 'Rahma', 'Utami', 'Firmansyah', 'Anggraini']
const COMMENTS = [
  'Kamar bersih dan pemilik kos responsif. Cocok untuk mahasiswa.',
  'Lokasi dekat kampus, tinggal jalan kaki. Wi-Fi lancar untuk kuliah daring.',
  'Lingkungan tenang dan aman, akses 24 jam. Sangat nyaman untuk belajar.',
  'Fasilitas sesuai deskripsi, air selalu lancar, dan area parkir luas.',
  'Penghuni lain ramah dan kos selalu rapi. Akan merekomendasikan ke teman.',
  'Harga sebanding dengan fasilitas. Pengelola cepat menangani keluhan.',
  'Dapur bersama bersih dan banyak warung makan murah di sekitar kos.',
  'Pernah ada gangguan Wi-Fi sebentar, tapi segera diperbaiki. Secara umum puas.',
]

function makeRng(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }

  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
  }
}

const dateOnly = (dateText: string) => new Date(`${dateText}T00:00:00Z`)
const atWIB = (dateText: string, hour = 10) =>
  new Date(`${dateText}T${String(hour).padStart(2, '0')}:00:00+07:00`)

function parseMemberSince(memberSinceText: string): Date {
  const [monthName, yearText] = memberSinceText.split(' ')
  return new Date(Date.UTC(Number(yearText), (MONTHS[monthName] ?? 1) - 1, 1))
}

interface OwnerDocumentSeed {
  id: string
  userId: string
  kind: 'KTP' | 'SHM'
  key: string
  contentType: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  consentAt: Date
  createdAt: Date
  decidedAt?: Date
  reviewer?: string
  reason?: string | null
}

export interface SeedRows {
  users: { id: string; isDemo?: boolean; [k: string]: unknown }[]
  campuses: object[]
  ownerProfiles: { id: string; userId: string; [k: string]: unknown }[]
  ownerDocuments: OwnerDocumentSeed[]
  kos: { id: string; ownerId: string; [k: string]: unknown }[]
  images: { id: string; kosId: string }[]
  rules: { id: string; kosId: string }[]
  pois: { id: string; kosId: string }[]
  rooms: {
    id: string
    kosId: string
    occupancy: 'VACANT' | 'BOOKED' | 'OCCUPIED'
    [k: string]: unknown
  }[]
  tenancies: {
    id: string
    roomId: string
    userId: string
    status: 'PENDING' | 'ACTIVE' | 'ENDED'
    [k: string]: unknown
  }[]
  invoices: { id: string; tenancyId: string; [k: string]: unknown }[]
  payments: { id: string; invoiceId: string; [k: string]: unknown }[]
  reviews: { id: string; tenancyId: string; [k: string]: unknown }[]
  matchingProfiles: { id: string; userId: string; [k: string]: unknown }[]
  partnerRequests: { id: string; fromUserId: string; toUserId: string; [k: string]: unknown }[]
  partnerConnections: { id: string; userAId: string; userBId: string; [k: string]: unknown }[]
  partnerMessages: { id: string; connectionId: string; [k: string]: unknown }[]
  connectionReadStates: { connectionId: string; userId: string; [k: string]: unknown }[]
  sharedShortlistItems: {
    id: string
    connectionId: string
    kosId: string
    addedById: string
    createdAt: Date
  }[]
}

interface Lifestyle {
  sleep: string
  tidiness: string
  smoking: string
  guests: string
  noise: string
  social: string
  study: string
  ac: string
  expenses: string
}
interface MatchSeedPerson {
  key: string
  name: string
  gender: 'LAKI_LAKI' | 'PEREMPUAN'
  birthYear: number
  campusId: string
  budget: [number, number]
  moveIn: string
  intro: string
  life: Lifestyle
}
const makeLifestyle = (
  sleep: string,
  tidiness: string,
  smoking: string,
  guests: string,
  noise: string,
  social: string,
  study: string,
  ac: string,
  expenses: string,
): Lifestyle => ({
  sleep,
  tidiness,
  smoking,
  guests,
  noise,
  social,
  study,
  ac,
  expenses,
})

const DEMO_MATCH: MatchSeedPerson = {
  key: 'demo',
  name: 'Dimas',
  gender: 'LAKI_LAKI',
  birthYear: 2004,
  campusId: 'binus-syahdan',
  budget: [1_200_000, 2_200_000],
  moveIn: '2027-01-10',
  intro: 'Mahasiswa Teknik Informatika semester 3. Cari teman sekamar yang santai dan suka patungan wifi.',
  life: makeLifestyle('MALAM', 'CUKUP', 'TIDAK_MAU_PEROKOK', 'KADANG', 'SEDANG', 'SEIMBANG', 'CAMPUR', 'MALAM_SAJA', 'PATUNGAN'),
}
const MATCH_PEOPLE: MatchSeedPerson[] = [
  { key: 'bayu', name: 'Bayu', gender: 'LAKI_LAKI', birthYear: 2003, campusId: 'binus-syahdan', budget: [1_000_000, 1_800_000], moveIn: '2027-01-05', intro: 'Anak rantau dari Lampung, jurusan Sistem Informasi. Jarang di kos kalau siang.', life: makeLifestyle('NORMAL', 'RAPI', 'TIDAK_MAU_PEROKOK', 'JARANG', 'TENANG', 'INTROVERT', 'DI_LUAR', 'SELALU', 'PATUNGAN') },
  { key: 'rizky', name: 'Rizky', gender: 'LAKI_LAKI', birthYear: 2004, campusId: 'binus-anggrek', budget: [1_500_000, 2_500_000], moveIn: '2027-01-15', intro: 'Suka main gitar, tapi tahu waktu. Bisa bagi tugas bersih-bersih.', life: makeLifestyle('MALAM', 'CUKUP', 'TIDAK_MEROKOK_TOLERAN', 'SERING', 'RAMAI', 'EKSTROVERT', 'DI_KAMAR', 'MALAM_SAJA', 'SEBAGIAN') },
  { key: 'fajar', name: 'Fajar', gender: 'LAKI_LAKI', birthYear: 2002, campusId: 'binus-syahdan', budget: [900_000, 1_500_000], moveIn: '2027-02-01', intro: 'Semester akhir, lagi skripsi. Butuh kamar yang tenang dan bebas rokok.', life: makeLifestyle('AWAL', 'RAPI', 'TIDAK_MAU_PEROKOK', 'JARANG', 'TENANG', 'INTROVERT', 'DI_KAMAR', 'TANPA_AC', 'TERPISAH') },
  { key: 'kevin', name: 'Kevin', gender: 'LAKI_LAKI', birthYear: 2005, campusId: 'binus-kijang', budget: [1_300_000, 2_000_000], moveIn: '2027-01-20', intro: 'Mahasiswa baru DKV. Santai, suka nonton dan masak mi bareng.', life: makeLifestyle('MALAM', 'SANTAI', 'BEBAS', 'KADANG', 'SEDANG', 'SEIMBANG', 'CAMPUR', 'SELALU', 'PATUNGAN') },
  { key: 'agus', name: 'Agus', gender: 'LAKI_LAKI', birthYear: 2003, campusId: 'binus-anggrek', budget: [1_100_000, 1_900_000], moveIn: '2027-01-08', intro: 'Aktif di UKM basket, sering pulang malam. Tidak mengganggu kalau tidur.', life: makeLifestyle('MALAM', 'CUKUP', 'TIDAK_MEROKOK_TOLERAN', 'KADANG', 'SEDANG', 'EKSTROVERT', 'DI_LUAR', 'MALAM_SAJA', 'SEBAGIAN') },
  { key: 'yoga', name: 'Yoga', gender: 'LAKI_LAKI', birthYear: 2004, campusId: 'binus-syahdan', budget: [1_400_000, 2_300_000], moveIn: '2027-03-01', intro: 'Ngoding sampai larut, tapi pakai headset. Suka kamar rapi.', life: makeLifestyle('MALAM', 'RAPI', 'TIDAK_MAU_PEROKOK', 'JARANG', 'TENANG', 'INTROVERT', 'DI_KAMAR', 'SELALU', 'PATUNGAN') },
  { key: 'salsa', name: 'Salsabila', gender: 'PEREMPUAN', birthYear: 2004, campusId: 'binus-syahdan', budget: [1_300_000, 2_200_000], moveIn: '2027-01-12', intro: 'Jurusan Akuntansi. Rajin bangun pagi, suka kamar bersih dan wangi.', life: makeLifestyle('AWAL', 'RAPI', 'TIDAK_MAU_PEROKOK', 'KADANG', 'TENANG', 'SEIMBANG', 'CAMPUR', 'SELALU', 'PATUNGAN') },
  { key: 'putri', name: 'Putri Ayu', gender: 'PEREMPUAN', birthYear: 2003, campusId: 'binus-anggrek', budget: [1_000_000, 1_700_000], moveIn: '2027-02-10', intro: 'Dari Medan, semester 5 Manajemen. Ramah dan gampang cocok.', life: makeLifestyle('NORMAL', 'CUKUP', 'TIDAK_MAU_PEROKOK', 'SERING', 'SEDANG', 'EKSTROVERT', 'DI_LUAR', 'MALAM_SAJA', 'SEBAGIAN') },
]

const DEMO_TEMAN_PAIR: MatchSeedPerson[] = [
  {
    key: 'demo-teman-a',
    name: 'Nadia',
    gender: 'PEREMPUAN',
    birthYear: 2004,
    campusId: 'binus-syahdan',
    budget: [1_200_000, 2_200_000],
    moveIn: '2027-01-15',
    intro: 'Mahasiswa Manajemen BINUS semester 4. Cari teman sekamar yang rapi dan mau patungan kamar berdua dekat Syahdan.',
    life: makeLifestyle('NORMAL', 'RAPI', 'TIDAK_MAU_PEROKOK', 'JARANG', 'TENANG', 'SEIMBANG', 'CAMPUR', 'MALAM_SAJA', 'PATUNGAN'),
  },
  {
    key: 'demo-teman-b',
    name: 'Clara',
    gender: 'PEREMPUAN',
    birthYear: 2004,
    campusId: 'binus-anggrek',
    budget: [1_300_000, 2_300_000],
    moveIn: '2027-01-18',
    intro: 'Jurusan Desain Interior BINUS. Rapi, tidak merokok, dan mau sewa kamar berdua bareng teman dekat kampus.',
    life: makeLifestyle('NORMAL', 'RAPI', 'TIDAK_MAU_PEROKOK', 'KADANG', 'TENANG', 'SEIMBANG', 'DI_KAMAR', 'MALAM_SAJA', 'PATUNGAN'),
  },
]

function resolveMatchUserId(person: MatchSeedPerson): string {
  if (person.key === 'demo') {
    return 'user-demo-student'
  }
  if (person.key === 'demo-teman-a') {
    return 'user-demo-teman-a'
  }
  if (person.key === 'demo-teman-b') {
    return 'user-demo-teman-b'
  }
  return `user-match-${person.key}`
}

function buildMatchingSeed(
  now: Date,
  baseCreated: Date,
  coords: (campusId: string) => { lat: number; lng: number } | undefined,
  users: { id: string }[],
  kosIds: Set<string>,
): Pick<
  SeedRows,
  | 'matchingProfiles'
  | 'partnerRequests'
  | 'partnerConnections'
  | 'partnerMessages'
  | 'connectionReadStates'
  | 'sharedShortlistItems'
> {
  const msPerDay = 86_400_000
  const ago = (ms: number) => new Date(now.getTime() - ms)
  const campusName: Record<string, string> = {
    'binus-syahdan': 'BINUS Syahdan',
    'binus-anggrek': 'BINUS Anggrek',
    'binus-kijang': 'BINUS Kijang',
  }
  const demoKeys = new Set(['demo', 'demo-teman-a', 'demo-teman-b'])

  const profiles = [DEMO_MATCH, ...MATCH_PEOPLE, ...DEMO_TEMAN_PAIR].map((person) => {
    const userId = resolveMatchUserId(person)
    if (!demoKeys.has(person.key)) {
      users.push({
        id: userId,
        name: `${person.name} ${person.gender === 'LAKI_LAKI' ? 'Saputra' : 'Lestari'}`,
        email: `match-${person.key}@kobo.test`,
        emailVerified: true,
        campus: 'BINUS University',
        campusEmailVerifiedAt: baseCreated,
        campusVerifiedVia: 'KTM',
        campusVerifiedUntil: new Date(now.getTime() + 365 * msPerDay),
        verifiedCampusId: 'binus',
        createdAt: baseCreated,
      } as { id: string })
    }
    const coordinates = coords(person.campusId) ?? { lat: -6.2, lng: 106.78 }
    return {
      id: `match-profile-${person.key}`,
      userId,
      createdAt: baseCreated,
      displayName: person.name,
      intro: person.intro,
      gender: person.gender,
      birthYear: person.birthYear,
      campusId: 'binus',
      active: true,
      lastActiveAt: now,
      budgetMin: person.budget[0],
      budgetMax: person.budget[1],
      anchorLat: coordinates.lat,
      anchorLng: coordinates.lng,
      anchorLabel: campusName[person.campusId] ?? 'Kampus',
      radiusKm: 3,
      moveInDate: new Date(`${person.moveIn}T00:00:00Z`),
      durationMonths: 12,
      kosType: person.gender === 'LAKI_LAKI' ? 'PUTRA' : 'PUTRI',
      roomShare: 2,
      ...person.life,
    }
  })

  const demoId = 'user-demo-student'
  const temanAId = 'user-demo-teman-a'
  const temanBId = 'user-demo-teman-b'
  const partnerRequests = [
    { id: 'match-req-pending', fromUserId: 'user-match-bayu', toUserId: demoId, message: 'Halo Dimas, kita sama-sama di Syahdan dan budget mirip. Mau coba cocokkan?', status: 'PENDING', createdAt: ago(1 * msPerDay), expiresAt: new Date(now.getTime() + 13 * msPerDay) },
    { id: 'match-req-accepted', fromUserId: demoId, toUserId: 'user-match-fajar', message: 'Halo Fajar, saya juga cari kamar tenang untuk semester depan.', status: 'ACCEPTED', createdAt: ago(5 * msPerDay), expiresAt: new Date(now.getTime() + 9 * msPerDay), decidedAt: ago(4 * msPerDay) },
    { id: 'match-req-demo-teman', fromUserId: temanAId, toUserId: temanBId, message: 'Halo Clara! Budget dan jadwal kuliah kita cocok, mau cari kamar berdua dekat BINUS?', status: 'ACCEPTED', createdAt: ago(3 * msPerDay), expiresAt: new Date(now.getTime() + 11 * msPerDay), decidedAt: ago(2 * msPerDay) },
  ]
  const [firstUserId, secondUserId] =
    demoId < 'user-match-fajar' ? [demoId, 'user-match-fajar'] : ['user-match-fajar', demoId]
  const [temanFirstId, temanSecondId] =
    temanAId < temanBId ? [temanAId, temanBId] : [temanBId, temanAId]
  const partnerConnections = [
    {
      id: 'match-conn-1',
      userAId: firstUserId,
      userBId: secondUserId,
      requestId: 'match-req-accepted',
      createdAt: ago(4 * msPerDay),
    },
    {
      id: DEMO_TEMAN_CONNECTION_ID,
      userAId: temanFirstId,
      userBId: temanSecondId,
      requestId: 'match-req-demo-teman',
      createdAt: ago(2 * msPerDay),
    },
  ]
  const chat: [string, string, number][] = [
    ['user-match-fajar', 'Makasih sudah diterima ya. Kamu biasanya kuliah jam berapa?', 4 * msPerDay - 600_000],
    [demoId, 'Sama-sama. Biasanya siang, tapi kadang ada kelas pagi.', 4 * msPerDay - 3_600_000],
    ['user-match-fajar', 'Oke cocok. Aku lagi skripsi jadi lebih banyak di kamar, nggak masalah?', 3 * msPerDay],
    [demoId, 'Nggak masalah, aku pakai headset kalau ngoding. Mau lihat kos bareng minggu ini?', 3 * msPerDay - 3_600_000],
    ['user-match-fajar', 'Boleh, nanti kita lihat dua kos dekat Syahdan bareng.', 2 * msPerDay],
  ]
  const temanChat: [string, string, number][] = [
    [temanBId, 'Hai Nadia! Cocok banget nih, aku juga cari kamar berdua dekat Anggrek/Syahdan.', 2 * msPerDay - 1_200_000],
    [temanAId, 'Asyik! Aku sudah masukkan Kost Cempaka Anggrek ke daftar kos bersama kita.', 2 * msPerDay - 3_600_000],
    [temanBId, 'Keren, nanti kita cek juga Kost Wisma Sakura di Cari Kos Bersama ya.', 1 * msPerDay],
    [temanAId, 'Siap! Kalau sudah oke, kita langsung ajukan sewa dengan catatan teman sekamar.', 12 * 3_600_000],
  ]
  const partnerMessages = [
    ...chat.map(([senderId, body, agoMs], index) => ({
      id: `match-msg-${index + 1}`,
      connectionId: 'match-conn-1',
      senderId,
      body,
      createdAt: ago(agoMs),
    })),
    ...temanChat.map(([senderId, body, agoMs], index) => ({
      id: `match-msg-teman-${index + 1}`,
      connectionId: DEMO_TEMAN_CONNECTION_ID,
      senderId,
      body,
      createdAt: ago(agoMs),
    })),
  ]
  const connectionReadStates = [
    { connectionId: 'match-conn-1', userId: demoId, lastReadAt: ago(2 * msPerDay + 3_600_000), lastDigestAt: now },
    { connectionId: 'match-conn-1', userId: 'user-match-fajar', lastReadAt: now },
    { connectionId: DEMO_TEMAN_CONNECTION_ID, userId: temanAId, lastReadAt: now, lastDigestAt: now },
    { connectionId: DEMO_TEMAN_CONNECTION_ID, userId: temanBId, lastReadAt: ago(18 * 3_600_000), lastDigestAt: now },
  ]
  const sharedShortlistItems = kosIds.has('kos-2')
    ? [{ id: 'match-shortlist-demo-1', connectionId: DEMO_TEMAN_CONNECTION_ID, kosId: 'kos-2', addedById: temanAId, createdAt: ago(2 * msPerDay - 3_600_000) }]
    : []

  return {
    matchingProfiles: profiles,
    partnerRequests,
    partnerConnections,
    partnerMessages,
    connectionReadStates,
    sharedShortlistItems,
  }
}

export function buildSeed(now: Date): SeedRows {
  const data = seedInput()
  const today = todayWIB(now)
  const rng = makeRng(20261001)

  const campuses = [
    ...INSTITUTION_CAMPUSES,
    ...data.campuses.map((campus) => ({
      id: campus.id,
      name: campus.name,
      shortName: campus.shortName,
      city: campus.city,
      lat: campus.coordinates.lat,
      lng: campus.coordinates.lng,
      emailDomains: EMAIL_DOMAINS[campus.id] ?? [],
      parentId: CAMPUS_PARENT[campus.id] ?? null,
      studentEmailDomains: STUDENT_EMAIL_DOMAINS[campus.id] ?? [],
      entraTenantIds: ENTRA_TENANT_IDS[campus.id] ?? [],
    })),
  ]

  type UserRow = {
    id: string
    name: string
    email: string
    emailVerified: boolean
    image?: string
    phone?: string
    campus?: string
    campusEmail?: string
    campusEmailVerifiedAt?: Date
    campusVerifiedVia?: 'EMAIL' | 'MICROSOFT' | 'GOOGLE' | 'KTM' | 'SHEERID'
    campusVerifiedUntil?: Date
    verifiedCampusId?: string
    isDemo?: boolean
    createdAt: Date
  }
  const users: UserRow[] = []
  const baseCreated = new Date('2026-01-01T00:00:00Z')

  const owners = new Map<string, MockKos['owner']>()
  for (const kos of data.kos) {
    owners.set(kos.owner.id, kos.owner)
  }
  const ownerProfiles: SeedRows['ownerProfiles'] = [...owners.values()].map((owner, index) => {
    const isDemo = index === 0
    users.push({
      id: `user-${owner.id}`,
      name: owner.name,
      email: isDemo ? DEMO_EMAILS.owner : `${owner.id}@kobo.test`,
      emailVerified: true,
      image: owner.avatar,
      phone: owner.phone,
      isDemo,
      createdAt: baseCreated,
    })
    return {
      id: owner.id,
      userId: `user-${owner.id}`,
      bio: owner.bio ?? null,
      verified: owner.verified,
      approvedAt: baseCreated,
      verificationStatus: 'DISETUJUI',
      responseRate: owner.responseRate,
      memberSince: parseMemberSince(owner.memberSince),
    }
  })

  const ownerDocuments: OwnerDocumentSeed[] = []
  const pendingOwners = [
    { id: 'owner-sample-menunggu', name: 'Hendra Kusuma', status: 'MENUNGGU', docStatus: 'PENDING', reason: null },
    { id: 'owner-sample-ditolak', name: 'Sari Wulandari', status: 'DITOLAK', docStatus: 'REJECTED', reason: 'KTP_BURAM' },
  ] as const
  for (const pendingOwner of pendingOwners) {
    users.push({
      id: `user-${pendingOwner.id}`,
      name: pendingOwner.name,
      email: `${pendingOwner.id}@kobo.test`,
      emailVerified: true,
      phone: '081200000000',
      createdAt: baseCreated,
    })
    ownerProfiles.push({
      id: pendingOwner.id,
      userId: `user-${pendingOwner.id}`,
      verificationStatus: pendingOwner.status,
      verificationReason:
        pendingOwner.status === 'DITOLAK'
          ? 'Foto KTP buram atau tidak terbaca. Unggah ulang KTP dengan foto yang jelas.'
          : null,
      verificationAttempts: 1,
      ownershipType: 'PEMILIK',
      ownershipDeclaredAt: baseCreated,
      memberSince: baseCreated,
    })
    for (const kind of ['KTP', 'SHM'] as const) {
      const isRejectedKtp = pendingOwner.status === 'DITOLAK' && kind === 'KTP'
      let documentStatus: OwnerDocumentSeed['status'] = pendingOwner.docStatus
      if (pendingOwner.status === 'DITOLAK' && kind !== 'KTP') {
        documentStatus = 'PENDING'
      }
      ownerDocuments.push({
        id: `ownerdoc-${pendingOwner.id}-${kind.toLowerCase()}`,
        userId: `user-${pendingOwner.id}`,
        kind,
        key: `owner-docs/seed/${pendingOwner.id}/${kind.toLowerCase()}.jpg`,
        contentType: 'image/jpeg',
        status: documentStatus,
        consentAt: baseCreated,
        createdAt: baseCreated,
        ...(isRejectedKtp
          ? { decidedAt: baseCreated, reviewer: 'seed', reason: pendingOwner.reason }
          : {}),
      })
    }
  }

  users.push(
    {
      id: 'user-demo-student',
      name: 'Dimas Pratama',
      email: DEMO_EMAILS.student,
      emailVerified: true,
      campus: 'BINUS University',
      campusEmail: 'dimas.pratama@binus.ac.id',
      campusEmailVerifiedAt: baseCreated,
      campusVerifiedVia: 'EMAIL',
      campusVerifiedUntil: new Date(now.getTime() + 365 * 86_400_000),
      verifiedCampusId: 'binus',
      isDemo: true,
      createdAt: baseCreated,
    },
    {
      id: 'user-demo-teman-a',
      name: 'Nadia Putri',
      email: DEMO_EMAILS.temanA,
      emailVerified: true,
      campus: 'BINUS University',
      campusEmail: 'nadia.putri@binus.ac.id',
      campusEmailVerifiedAt: baseCreated,
      campusVerifiedVia: 'EMAIL',
      campusVerifiedUntil: new Date(now.getTime() + 365 * 86_400_000),
      verifiedCampusId: 'binus',
      isDemo: true,
      createdAt: baseCreated,
    },
    {
      id: 'user-demo-teman-b',
      name: 'Clara Wijaya',
      email: DEMO_EMAILS.temanB,
      emailVerified: true,
      campus: 'BINUS University',
      campusEmail: 'clara.wijaya@binus.ac.id',
      campusEmailVerifiedAt: baseCreated,
      campusVerifiedVia: 'EMAIL',
      campusVerifiedUntil: new Date(now.getTime() + 365 * 86_400_000),
      verifiedCampusId: 'binus',
      isDemo: true,
      createdAt: baseCreated,
    },
  )

  const nonAffiliatedCampus =
    data.campuses.find((campus) => campus.id === 'ui-depok') ??
    data.campuses.find(
      (campus) => !AFFILIATED_CAMPUSES.some((affiliated) => affiliated.campusId === campus.id),
    )
  if (nonAffiliatedCampus) {
    users.push({
      id: 'user-student-non-mitra',
      name: 'Rafi Ananda',
      email: 'rafi.ananda@kobo.test',
      emailVerified: true,
      campus: nonAffiliatedCampus.shortName,
      campusEmailVerifiedAt: baseCreated,
      campusVerifiedVia: 'KTM',
      campusVerifiedUntil: new Date(now.getTime() + 365 * 86_400_000),
      verifiedCampusId: nonAffiliatedCampus.id,
      createdAt: baseCreated,
    })
  }

  const pool: UserRow[] = []
  for (let i = 0; i < 40; i++) {
    const name = `${FIRST[i % FIRST.length]} ${LAST[(i * 7 + 3) % LAST.length]}`
    const student: UserRow = {
      id: `user-student-${i + 1}`,
      name,
      email: `student-${i + 1}@kobo.test`,
      emailVerified: true,
      createdAt: baseCreated,
    }
    pool.push(student)
    users.push(student)
  }

  const kosRows: object[] = []
  const imageRows: object[] = []
  const ruleRows: object[] = []
  const poiRows: object[] = []
  type RoomRow = {
    id: string
    kosId: string
    roomNumber: string
    floor: number
    type: string
    size: string
    bedType: string
    priceMonthly: number
    occupancy: 'VACANT' | 'BOOKED' | 'OCCUPIED'
    maxOccupants?: number
    pricePerPersonMonthly?: number
  }
  const roomRows: RoomRow[] = []
  const tenancyRows: object[] = []
  const invoiceRows: object[] = []
  const paymentRows: object[] = []
  const reviewRows: object[] = []
  let seq = 0

  const addActiveTenancy = (
    room: RoomRow,
    userId: string,
    status: 'paid' | 'due' | 'overdue',
    overdueDays: number,
    kosFee: number,
  ) => {
    const durationMonths = 6
    let currentDue: string
    if (status === 'paid') {
      currentDue = addDays(today, rng.int(10, 25))
    } else if (status === 'due') {
      currentDue = addDays(today, rng.int(0, 2))
    } else {
      currentDue = addDays(today, -Math.max(1, overdueDays))
    }

    const id = `ten-${++seq}`
    const firstDue = addMonths(currentDue, -1)
    tenancyRows.push({
      id,
      roomId: room.id,
      userId,
      status: 'ACTIVE',
      startDate: atWIB(firstDue),
      durationMonths,
      createdAt: atWIB(addDays(firstDue, -2)),
    })

    for (let monthIndex = 0; monthIndex < durationMonths; monthIndex++) {
      const due = addMonths(firstDue, monthIndex)
      const invoiceId = `inv-${id}-${monthIndex + 1}`
      const isPaid = monthIndex === 0
      const applicationFeeAmount = monthIndex === 0 ? kosFee : 0
      invoiceRows.push({
        id: invoiceId,
        tenancyId: id,
        periodStart: dateOnly(due),
        dueDate: dateOnly(due),
        amount: room.priceMonthly + applicationFeeAmount,
        rentAmount: room.priceMonthly,
        discountAmount: 0,
        applicationFeeAmount,
        ownerReceivableAmount: room.priceMonthly,
        gatewayFeeBearer: 'PLATFORM',
        status: isPaid ? 'PAID' : 'UNPAID',
      })
      if (isPaid) {
        paymentRows.push({
          id: `pay-${invoiceId}`,
          invoiceId,
          provider: 'MOCK',
          externalId: `seed-${invoiceId}`,
          amount: room.priceMonthly + (monthIndex === 0 ? kosFee : 0),
          status: 'PAID',
          paidAt: atWIB(addDays(due, -1), 14),
        })
      }
    }
    room.occupancy = 'OCCUPIED'
  }

  const addPendingTenancy = (room: RoomRow, userId: string, kosFee: number) => {
    const id = `ten-${++seq}`
    const created = new Date(now.getTime() - 2 * 3600_000)
    tenancyRows.push({
      id,
      roomId: room.id,
      userId,
      status: 'PENDING',
      startDate: atWIB(addDays(today, 7)),
      durationMonths: 6,
      expiresAt: new Date(created.getTime() + 24 * 3600_000),
      createdAt: created,
    })

    const invoiceId = `inv-${id}-1`
    invoiceRows.push({
      id: invoiceId,
      tenancyId: id,
      periodStart: dateOnly(addDays(today, 7)),
      dueDate: dateOnly(addDays(today, 7)),
      amount: room.priceMonthly + kosFee,
      rentAmount: room.priceMonthly,
      discountAmount: 0,
      applicationFeeAmount: kosFee,
      ownerReceivableAmount: room.priceMonthly,
      gatewayFeeBearer: 'PLATFORM',
      status: 'UNPAID',
    })
    room.occupancy = 'BOOKED'
  }

  data.kos.forEach((kos, kosIndex) => {
    const fee = 25000
    const richFields =
      kosIndex === 0
        ? {
            yearBuilt: 2019,
            buildingAreaM2: 320,
            facilities: richFacilities(kos.privateAmenities, kos.sharedAmenities),
          }
        : {}
    kosRows.push({
      id: kos.id,
      slug: kos.slug,
      name: kos.name,
      gender: kos.gender.toUpperCase(),
      address: kos.address,
      district: kos.district,
      city: kos.city,
      lat: kos.coordinates.lat,
      lng: kos.coordinates.lng,
      ownerId: kos.owner.id,
      electricityType: kos.electricityType.toUpperCase(),
      privateAmenities: kos.privateAmenities,
      sharedAmenities: kos.sharedAmenities,
      floors: Math.max(1, ...kos.rooms.map((room) => room.floor)),
      ...richFields,
      studentDiscountAmount: kos.studentDiscountAmount,
      applicationFee: fee,
      nearestCampusId: kos.campusProximity.campusId,
      nearestCampusMeters: kos.campusProximity.distanceMeters,
      createdAt: new Date(baseCreated.getTime() + kosIndex * 60_000),
    })

    kos.images.forEach((url, imageIndex) => {
      imageRows.push({ id: `${kos.id}-img-${imageIndex + 1}`, kosId: kos.id, url, order: imageIndex })
    })
    kos.rules.forEach((rule) => {
      ruleRows.push({
        id: `${kos.id}-rule-${rule.id}`,
        kosId: kos.id,
        tier: rule.tier,
        categoryTitle: rule.categoryTitle,
        rules: rule.rules,
        penaltyAmount: rule.penaltyAmount ?? null,
        penaltyClause: rule.penaltyClause ?? null,
      })
    })
    kos.pois.forEach((poi) => {
      poiRows.push({
        id: `${kos.id}-${poi.id}`,
        kosId: kos.id,
        category: poi.category,
        name: poi.name,
        distanceMeters: poi.distanceMeters,
        walkMinutes: poi.walkMinutes,
        description: poi.description,
      })
    })

    const kosRooms: RoomRow[] = []
    for (const room of kos.rooms) {
      const row: RoomRow = {
        id: room.id,
        kosId: kos.id,
        roomNumber: room.roomNumber,
        floor: room.floor,
        type: room.roomType,
        size: room.size,
        bedType: room.bedType,
        priceMonthly: room.priceMonthly,
        occupancy: 'VACANT',
      }
      kosRooms.push(row)
      if (room.status === 'vacant') {
        continue
      }

      const tenantId = `user-tenant-${room.id}`
      const campus = room.tenantCampus
      users.push({
        id: tenantId,
        name: (room.tenantName ?? 'Penyewa').replace(/\s*\(.*\)\s*$/, ''),
        email: `tenant-${room.id}@kobo.test`,
        emailVerified: true,
        phone: room.tenantPhone,
        campus,
        createdAt: baseCreated,
      })
      if (room.status === 'booking') {
        addPendingTenancy(row, tenantId, fee)
      } else {
        addActiveTenancy(row, tenantId, room.status, room.daysOverdue ?? 3, fee)
      }
    }

    const vacantNow = kosRooms.filter((room) => room.occupancy === 'VACANT').length
    const fillerCount = Math.max(0, kos.totalRooms - kosRooms.length)
    let fillerVacant = Math.max(0, Math.min(fillerCount, kos.availableRooms - vacantNow))
    const usedNumbers = new Set(kosRooms.map((room) => room.roomNumber))
    const templates = kos.rooms
    const kosCampus = data.campuses.find(
      (campus) => campus.id === kos.campusProximity.campusId,
    )?.shortName

    for (let i = 0; i < fillerCount; i++) {
      const template = templates[i % templates.length]
      const floor = 1 + (i % 3)
      let suffix = 10 + i
      while (usedNumbers.has(`${floor}${suffix}`)) {
        suffix++
      }
      const roomNumber = `${floor}${suffix}`
      usedNumbers.add(roomNumber)

      const minTemplatePrice = Math.min(...templates.map((room) => room.priceMonthly))
      const price =
        i === 0 && minTemplatePrice > kos.priceMonthlyStart
          ? kos.priceMonthlyStart
          : template.priceMonthly
      const row: RoomRow = {
        id: `${kos.id}-fill-${i + 1}`,
        kosId: kos.id,
        roomNumber,
        floor,
        type: template.roomType,
        size: template.size,
        bedType: template.bedType,
        priceMonthly: price,
        occupancy: 'VACANT',
      }
      kosRooms.push(row)
      if (fillerVacant > 0) {
        fillerVacant--
        continue
      }
      const student = rng.pick(pool)
      student.campus ??= kosCampus
      addActiveTenancy(row, student.id, 'paid', 0, fee)
    }

    if (kos.campusProximity.campusId.startsWith('binus-')) {
      const vacantRooms = kosRooms.filter((room) => room.occupancy === 'VACANT')
      const shareableRooms = vacantRooms.slice(0, 3)
      shareableRooms.forEach((room, index) => {
        room.maxOccupants = index === 2 ? 3 : 2
        if (index !== 1) {
          room.pricePerPersonMonthly = Math.max(
            50_000,
            Math.round((room.priceMonthly * 0.6) / 50_000) * 50_000,
          )
        }
      })
    }
    roomRows.push(...kosRooms)

    const realReviews = data.reviews.filter((review) => review.kosId === kos.id)
    const fillerReviews = Math.max(0, kos.reviewCount - realReviews.length)
    const targetSum = Math.round(kos.rating * kos.reviewCount)
    const realSum = realReviews.reduce(
      (sum, review) => sum + Math.round(review.ratingOverall),
      0,
    )
    const ratings: number[] = new Array(fillerReviews).fill(5)
    let deficit = 5 * fillerReviews - (targetSum - realSum)
    for (let guard = 0; deficit > 0 && guard < 10_000; guard++) {
      const index = rng.int(0, Math.max(0, ratings.length - 1))
      if (ratings[index] > 1) {
        ratings[index]--
        deficit--
      }
    }

    const clamp = (value: number) => Math.max(1, Math.min(5, value))
    const emitReview = (
      userId: string,
      rating: number,
      comment: string,
      subRatings: [number, number, number, number],
      reply?: string,
    ) => {
      const room = rng.pick(kosRooms)
      const id = `ten-${++seq}`
      const endedDays = rng.int(20, 300)
      const ended = addDays(today, -endedDays)
      const startDate = addMonths(ended, -6)
      tenancyRows.push({
        id,
        roomId: room.id,
        userId,
        status: 'ENDED',
        startDate: atWIB(startDate),
        durationMonths: 6,
        endedAt: atWIB(ended),
        createdAt: atWIB(addDays(startDate, -2)),
      })
      reviewRows.push({
        id: `rev-${id}`,
        tenancyId: id,
        rating,
        cleanliness: subRatings[0],
        wifi: subRatings[1],
        ownerRating: subRatings[2],
        quietness: subRatings[3],
        comment,
        verifiedStudent: true,
        ownerReply: reply ?? null,
        ownerReplyAt: reply ? atWIB(addDays(ended, 1)) : null,
        createdAt: atWIB(addDays(ended, 2)),
      })
    }

    realReviews.forEach((review, index) => {
      const reviewerId = `user-reviewer-${kos.id}-${index + 1}`
      users.push({
        id: reviewerId,
        name: review.authorName,
        email: `reviewer-${kos.id}-${index + 1}@kobo.test`,
        emailVerified: true,
        campus: review.authorCampus,
        createdAt: baseCreated,
      })
      const subRatings = review.subRatings
      emitReview(
        reviewerId,
        clamp(Math.round(review.ratingOverall)),
        review.comment,
        [
          clamp(Math.round(subRatings.cleanliness)),
          clamp(Math.round(subRatings.wifi)),
          clamp(Math.round(subRatings.owner)),
          clamp(Math.round(subRatings.quietness)),
        ],
        review.ownerReply?.text,
      )
    })

    ratings.forEach((rating) => {
      const subRating = (): number => clamp(rating + rng.int(-1, 0))
      emitReview(rng.pick(pool).id, rating, rng.pick(COMMENTS), [
        subRating(),
        subRating(),
        subRating(),
        subRating(),
      ])
    })
  })

  const matching = buildMatchingSeed(
    now,
    baseCreated,
    (id) => data.campuses.find((campus) => campus.id === id)?.coordinates,
    users,
    new Set(data.kos.map((kos) => kos.id)),
  )

  return {
    users,
    campuses,
    ownerProfiles,
    ownerDocuments,
    kos: kosRows as SeedRows['kos'],
    images: imageRows as SeedRows['images'],
    rules: ruleRows as SeedRows['rules'],
    pois: poiRows as SeedRows['pois'],
    rooms: roomRows,
    tenancies: tenancyRows as SeedRows['tenancies'],
    invoices: invoiceRows as SeedRows['invoices'],
    payments: paymentRows as SeedRows['payments'],
    reviews: reviewRows as SeedRows['reviews'],
    ...matching,
  }
}

export async function seed(prisma: PrismaClient, options: { now?: Date } = {}): Promise<void> {
  const seedRows = buildSeed(options.now ?? new Date())
  await prisma.$transaction([
    prisma.user.createMany({ data: seedRows.users as never }),
    prisma.campus.createMany({ data: seedRows.campuses as never, skipDuplicates: true }),
    prisma.campusAffiliation.createMany({ data: AFFILIATED_CAMPUSES, skipDuplicates: true }),
    prisma.ownerProfile.createMany({ data: seedRows.ownerProfiles as never }),
    prisma.ownerDocument.createMany({ data: seedRows.ownerDocuments as never }),
    prisma.kos.createMany({ data: seedRows.kos as never }),
    prisma.kosImage.createMany({ data: seedRows.images as never }),
    prisma.houseRule.createMany({ data: seedRows.rules as never }),
    prisma.poi.createMany({ data: seedRows.pois as never }),
    prisma.room.createMany({ data: seedRows.rooms as never }),
    prisma.tenancy.createMany({ data: seedRows.tenancies as never }),
    prisma.invoice.createMany({ data: seedRows.invoices as never }),
    prisma.payment.createMany({ data: seedRows.payments as never }),
    prisma.review.createMany({ data: seedRows.reviews as never }),
    prisma.matchingProfile.createMany({ data: seedRows.matchingProfiles as never }),
    prisma.partnerRequest.createMany({ data: seedRows.partnerRequests as never }),
    prisma.partnerConnection.createMany({ data: seedRows.partnerConnections as never }),
    prisma.partnerMessage.createMany({ data: seedRows.partnerMessages as never }),
    prisma.connectionReadState.createMany({ data: seedRows.connectionReadStates as never }),
    prisma.sharedShortlistItem.createMany({ data: seedRows.sharedShortlistItems as never }),
  ])
}

function richFacilities(privateAmenities: string[], sharedAmenities: string[]): FacilityItem[] {
  const notes: [RegExp, Partial<FacilityItem>][] = [
    [/wi-?fi/i, { note: 'Fiber, stabil untuk kuliah daring' }],
    [/parkir/i, { note: 'Motor 15 unit, mobil 2 unit' }],
    [/cuci/i, { status: 'PAID', fee: 5000, note: 'Per cucian, token di mesin' }],
    [/cctv/i, { note: 'Aktif 24 jam' }],
  ]
  return itemsFromArrays(privateAmenities, sharedAmenities).map((item) => {
    const matched = notes.find(([pattern]) => pattern.test(item.label))
    return { ...item, ...(matched?.[1] ?? {}) }
  })
}

export const REFERENCE_TABLES = ['Region', 'PlaceCatalog', 'CatalogMeta', 'Campus'] as const

export async function resetDb(prisma: PrismaClient, options: { now?: Date } = {}): Promise<void> {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`
  const referenceTables: readonly string[] = REFERENCE_TABLES
  const tablesToTruncate = tables.filter((table) => !referenceTables.includes(table.tablename))
  const quotedTables = tablesToTruncate.map((table) => `"public"."${table.tablename}"`)
  const tableList = quotedTables.join(', ')

  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tableList} RESTART IDENTITY CASCADE`)
  await prisma.$executeRaw`DELETE FROM "Campus" WHERE "dataVersion" IS NULL`
  await seed(prisma, options)
}
