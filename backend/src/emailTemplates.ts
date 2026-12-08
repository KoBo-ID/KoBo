import { formatDateID, formatDateTimeWIB } from '@kobo/shared/domain'

export interface RenderedEmail {
  subject: string
  html: string
  text: string
}

export interface ApplicationNewPayload {
  ownerName: string
  studentName: string
  kosName: string
  roomNumber: string
  startDate: string
  durationMonths: number
  dashboardUrl: string
}

export interface ApplicationApprovedPayload {
  studentName: string
  kosName: string
  roomNumber: string
  amount: number
  holdExpiresAt: string
  myKosUrl: string
}

export interface ApplicationRejectedPayload {
  studentName: string
  kosName: string
  roomNumber: string
  reasonText?: string
  note?: string
  searchUrl: string
}

export interface HoldExpiringPayload {
  studentName: string
  kosName: string
  roomNumber: string
  amount: number
  holdExpiresAt: string
  myKosUrl: string
}

interface LinkPayload {
  name: string
  url: string
}

interface OfferPayload extends LinkPayload {
  kosName: string
  roomNumber: string
  expiresAt: string
}

const CODE_PATTERN = /^\d{6}$/
const MAX_DIGEST_SENDER_LENGTH = 60

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

interface Copy {
  subject: string
  intro: string
  action: string
  outro: string
}

const COPY: Record<string, Copy> = {
  'reset-password': {
    subject: 'Atur ulang kata sandi KoBo',
    intro: 'Kami menerima permintaan untuk mengatur ulang kata sandi akun KoBo Anda.',
    action: 'Atur Ulang Kata Sandi',
    outro: 'Tautan ini berlaku satu jam. Jika bukan Anda yang meminta, abaikan email ini dan kata sandi Anda tetap aman.',
  },
  'payment-received': {
    subject: 'Pembayaran terverifikasi - KoBo',
    intro: 'Pembayaran sewa kamar Anda sudah terverifikasi. Kuitansi digital Anda siap dilihat dan dicetak.',
    action: 'Lihat Kuitansi',
    outro: 'Simpan email ini sebagai bukti pembayaran. Tagihan bulan berikutnya tersedia di halaman Kos Saya.',
  },
  'owner-approved': {
    subject: 'Verifikasi pemilik kos Anda disetujui - KoBo',
    intro: 'Dokumen kepemilikan Anda sudah diperiksa dan disetujui. Anda sekarang dapat memasang kos di KoBo.',
    action: 'Buka Dasbor Pemilik',
    outro: 'Terima kasih sudah melengkapi verifikasi. Berkas dokumen Anda dihapus otomatis 90 hari setelah keputusan.',
  },
  'owner-rejected': {
    subject: 'Verifikasi pemilik kos perlu diperbaiki - KoBo',
    intro: 'Dokumen kepemilikan Anda belum dapat kami setujui. Alasannya dapat dilihat setelah Anda masuk ke KoBo, lalu Anda dapat mengunggah ulang dokumen yang diminta.',
    action: 'Lihat Alasan dan Unggah Ulang',
    outro: 'Pemeriksaan berikutnya memakan waktu maksimal 2×24 jam kerja. Berkas dokumen Anda dihapus otomatis 90 hari setelah keputusan.',
  },
  'student-approved': {
    subject: 'Status mahasiswa terverifikasi - KoBo',
    intro: 'Status mahasiswa Anda sudah terverifikasi. Anda kini dapat memakai fitur khusus mahasiswa di KoBo.',
    action: 'Cari Kos',
    outro: 'Foto KTM Anda dihapus otomatis 30 hari setelah keputusan.',
  },
  'matching-request': {
    subject: 'Ada permintaan teman sekamar baru - KoBo',
    intro: 'Ada permintaan teman sekamar baru untuk Anda. Buka KoBo untuk melihat profilnya dan memutuskan.',
    action: 'Lihat Permintaan',
    outro: 'Permintaan berlaku 14 hari. Anda dapat mematikan email Teman Sekamar di halaman Pengaturan.',
  },
  'matching-accept': {
    subject: 'Permintaan teman sekamar Anda diterima - KoBo',
    intro: 'Permintaan teman sekamar Anda diterima. Kalian kini terhubung dan bisa saling berkirim pesan di KoBo.',
    action: 'Buka Pesan',
    outro: 'Jaga keamanan: bertemulah di tempat umum dan jangan transfer uang sebelum yakin. Anda dapat mematikan email Teman Sekamar di halaman Pengaturan.',
  },
}

function matchingDigestCopy(payload: { from?: unknown }): Copy {
  const hasSender = typeof payload.from === 'string' && payload.from.trim()
  const from = hasSender
    ? (payload.from as string).trim().slice(0, MAX_DIGEST_SENDER_LENGTH)
    : 'teman sekamar Anda'
  return {
    subject: `Ada pesan baru dari ${from} - KoBo`,
    intro: `Ada pesan baru dari ${from} yang belum Anda baca. Buka KoBo untuk membacanya.`,
    action: 'Buka Pesan',
    outro: 'Kami mengirim maksimal satu email per percakapan setiap 6 jam. Anda dapat mematikan email Teman Sekamar di halaman Pengaturan.',
  }
}

const CODE_COPY: Record<string, Copy> = {
  'verify-email': {
    subject: 'Kode verifikasi KoBo Anda',
    intro: 'Terima kasih sudah mendaftar di KoBo. Masukkan kode ini di KoBo untuk memverifikasi email Anda.',
    action: '',
    outro: 'Berlaku 10 menit. Jangan bagikan kode ini. Jika Anda tidak merasa mendaftar di KoBo, abaikan saja email ini.',
  },
  'campus-email': {
    subject: 'Kode verifikasi email kampus Anda di KoBo',
    intro: 'Masukkan kode ini di halaman Profil KoBo untuk memverifikasi status mahasiswa Anda.',
    action: '',
    outro: 'Berlaku 10 menit dan hanya bisa dipakai sekali. Jangan bagikan kode ini. Jika Anda tidak memintanya, abaikan email ini.',
  },
}

function renderCodeEmail(
  copy: Copy,
  payload: { name?: unknown; code?: unknown },
): RenderedEmail | null {
  if (typeof payload.code !== 'string' || !CODE_PATTERN.test(payload.code)) {
    return null
  }

  const code = payload.code
  const name =
    typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : 'Pengguna KoBo'
  const text = `Halo ${name},

${copy.intro}

Kode verifikasi KoBo Anda: ${code}

${copy.outro}

Tim KoBo`
  const html = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(copy.subject)}</title></head>
<body style="margin:0;background:#f6f8f8;font-family:Arial,Helvetica,sans-serif;color:#1b2a2a">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">Kode verifikasi KoBo Anda: ${escapeHtml(code)}</div>
<div style="max-width:480px;margin:0 auto;padding:32px 20px">
<p style="font-size:22px;font-weight:800;margin:0 0 24px">Ko<span style="color:#0f9d92">Bo</span></p>
<div style="background:#ffffff;border-radius:12px;padding:28px;border:1px solid #e3eaea">
<p style="margin:0 0 12px">Halo ${escapeHtml(name)},</p>
<p style="margin:0 0 16px;line-height:1.55">${escapeHtml(copy.intro)}</p>
<p style="margin:0 0 4px;font-size:13px;color:#5b6b6b">Kode verifikasi KoBo Anda:</p>
<p style="margin:0 0 20px;font-size:32px;font-weight:800;letter-spacing:8px">${escapeHtml(code)}</p>
<p style="margin:16px 0 0;font-size:13px;color:#5b6b6b;line-height:1.5">${escapeHtml(copy.outro)}</p>
<p style="margin:16px 0 0">Tim KoBo</p>
</div></div></body></html>`
  return { subject: copy.subject, html, text }
}

function deadlineWIB(iso: string): string | null {
  return formatDateTimeWIB(iso)
}

function offerCopy(payload: Partial<OfferPayload>): Copy | null {
  const { kosName, roomNumber, expiresAt } = payload
  if (
    typeof kosName !== 'string' ||
    typeof roomNumber !== 'string' ||
    typeof expiresAt !== 'string'
  ) {
    return null
  }

  const deadline = deadlineWIB(expiresAt)
  if (!deadline) {
    return null
  }
  return {
    subject: `Kamar di ${kosName} tersedia untuk Anda`,
    intro: `Kabar baik: kamar ${roomNumber} di ${kosName} sekarang tersedia dan kami simpan khusus untuk Anda. Ajukan sewa sebelum ${deadline}. Tawaran ini ditahan selama pemilik meninjau pengajuan Anda; jika tidak ada pengajuan sampai batas itu, kamar ditawarkan ke pengantre berikutnya.`,
    action: 'Ajukan Sewa',
    outro: 'Anda tidak perlu membalas email ini. Jika sudah tidak berminat, abaikan saja atau pilih Lewati di halaman kos.',
  }
}

interface OwnerPaymentPayload extends LinkPayload {
  tenantName: string
  kosName: string
  roomNumber: string
  amount: number
  provider?: 'XENDIT' | 'MOCK' | 'MANUAL'
}

interface StudentRejectedPayload extends LinkPayload {
  reason: string
  attempt: number
  max: number
}

function studentRejectedCopy(payload: Partial<StudentRejectedPayload>): Copy | null {
  const { reason, attempt, max } = payload
  if (typeof reason !== 'string' || typeof attempt !== 'number' || typeof max !== 'number') {
    return null
  }

  const nextStep =
    attempt >= max
      ? 'Batas percobaan KTM sudah habis. Gunakan Cara lain (email kampus atau akun kampus) atau hubungi KoBo.'
      : 'Anda dapat mengunggah ulang KTM dari halaman Profil.'
  return {
    subject: 'Verifikasi KTM perlu diperbaiki - KoBo',
    intro: `KTM Anda belum dapat kami setujui. ${reason} (Percobaan ${attempt} dari ${max}.)`,
    action: 'Buka Profil',
    outro: `${nextStep} Foto KTM Anda dihapus otomatis 30 hari setelah keputusan.`,
  }
}

const rupiah = (amount: number) => `Rp ${amount.toLocaleString('id-ID')}`

function ownerPaymentCopy(payload: Partial<OwnerPaymentPayload>): Copy | null {
  const { tenantName, kosName, roomNumber, amount } = payload
  const isComplete =
    typeof tenantName === 'string' &&
    typeof kosName === 'string' &&
    typeof roomNumber === 'string' &&
    typeof amount === 'number'
  if (!isComplete) {
    return null
  }

  if (payload.provider === 'MANUAL') {
    return {
      subject: `Pembayaran dicatat manual - Kamar ${roomNumber}`,
      intro: `Pembayaran ${rupiah(amount)} dari ${tenantName} untuk kamar ${roomNumber} di ${kosName} telah Anda catat secara manual. Kamar kini berstatus terisi.`,
      action: 'Lihat Kuitansi',
      outro: 'Email ini adalah salinan pencatatan manual Anda di KoBo. Pembayaran tunai atau transfer langsung tidak diverifikasi oleh KoBo.',
    }
  }
  return {
    subject: `Pembayaran terverifikasi - Kamar ${roomNumber}`,
    intro: `${tenantName} membayar ${rupiah(amount)} untuk kamar ${roomNumber} di ${kosName}, dan pembayaran ini sudah terverifikasi oleh KoBo. Kamar kini berstatus terisi.`,
    action: 'Lihat Kuitansi',
    outro: 'Email ini hanya memastikan pembayaran penyewa terverifikasi. Ini bukan pemberitahuan pencairan dana ke rekening Anda.',
  }
}

interface ReminderPayload extends LinkPayload {
  kosName: string
  roomNumber: string
  amount: number
  dueDate: string
  days: number
}

function dueWhenText(days: number): string {
  if (days <= 0) {
    return 'hari ini'
  }
  if (days === 1) {
    return 'besok'
  }
  return `${days} hari lagi`
}

function reminderCopy(payload: Partial<ReminderPayload>): Copy | null {
  const { kosName, roomNumber, amount, dueDate, days } = payload
  const isComplete =
    typeof kosName === 'string' &&
    typeof roomNumber === 'string' &&
    typeof amount === 'number' &&
    typeof dueDate === 'string' &&
    typeof days === 'number'
  if (!isComplete) {
    return null
  }

  const dueText = formatDateID(dueDate) ?? dueDate
  const when = dueWhenText(days)
  return {
    subject: `Pengingat: tagihan sewa kamar ${roomNumber} jatuh tempo ${when}`,
    intro: `Tagihan sewa ${rupiah(amount)} untuk kamar ${roomNumber} di ${kosName} jatuh tempo ${when} (${dueText}). Bayar lewat KoBo agar kamar Anda tetap aman.`,
    action: 'Bayar di KoBo',
    outro: 'Abaikan email ini jika Anda sudah membayar. Anda dapat mematikan pengingat di halaman Profil.',
  }
}

interface CustomTemplateResult {
  name: string
  url: string
  copy: Copy
}

function applicationNewCopy(payload: Partial<ApplicationNewPayload>): CustomTemplateResult | null {
  const { ownerName, studentName, kosName, roomNumber, startDate, durationMonths, dashboardUrl } =
    payload
  if (
    typeof ownerName !== 'string' ||
    typeof studentName !== 'string' ||
    typeof kosName !== 'string' ||
    typeof roomNumber !== 'string' ||
    typeof startDate !== 'string' ||
    typeof durationMonths !== 'number' ||
    typeof dashboardUrl !== 'string'
  ) {
    return null
  }

  const startFormatted = formatDateID(startDate)
  if (!startFormatted) {
    return null
  }
  return {
    name: ownerName,
    url: dashboardUrl,
    copy: {
      subject: `Pengajuan sewa baru untuk Kamar ${roomNumber}, ${kosName}`,
      intro: `${studentName} mengajukan sewa Kamar ${roomNumber} di ${kosName}, mulai ${startFormatted} selama ${durationMonths} bulan. Kamar belum ditahan sampai Anda menerima pengajuan ini.`,
      action: 'Tinjau Pengajuan',
      outro: 'Jika Anda menerima, kamar ditahan 24 jam untuk pembayaran tagihan pertama. Pengajuan lain untuk kamar yang sama akan otomatis ditolak.',
    },
  }
}

function applicationApprovedCopy(
  payload: Partial<ApplicationApprovedPayload>,
): CustomTemplateResult | null {
  const { studentName, kosName, roomNumber, amount, holdExpiresAt, myKosUrl } = payload
  if (
    typeof studentName !== 'string' ||
    typeof kosName !== 'string' ||
    typeof roomNumber !== 'string' ||
    typeof amount !== 'number' ||
    typeof holdExpiresAt !== 'string' ||
    typeof myKosUrl !== 'string'
  ) {
    return null
  }

  const deadline = deadlineWIB(holdExpiresAt)
  if (!deadline) {
    return null
  }
  return {
    name: studentName,
    url: myKosUrl,
    copy: {
      subject: `Pengajuan diterima: bayar sebelum ${deadline}`,
      intro: `Pengajuan sewa Anda untuk Kamar ${roomNumber} di ${kosName} diterima pemilik. Kamar ditahan untuk Anda sampai ${deadline}. Bayar tagihan pertama sebesar ${rupiah(amount)} sebelum batas waktu itu agar sewa aktif.`,
      action: 'Bayar Tagihan Pertama',
      outro: 'Jika tagihan belum dibayar sampai batas waktu, kamar dilepas untuk pengaju lain. Pembayaran yang masuk setelah batas waktu dikembalikan.',
    },
  }
}

function trimmedOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function applicationRejectedCopy(
  payload: Partial<ApplicationRejectedPayload>,
): CustomTemplateResult | null {
  const { studentName, kosName, roomNumber, searchUrl } = payload
  if (
    typeof studentName !== 'string' ||
    typeof kosName !== 'string' ||
    typeof roomNumber !== 'string' ||
    typeof searchUrl !== 'string'
  ) {
    return null
  }

  const reasonText = trimmedOrNull(payload.reasonText)
  const note = trimmedOrNull(payload.note)
  const endSentence = (sentence: string) => (/[.!?]$/.test(sentence) ? sentence : `${sentence}.`)
  const reasonPart = reasonText ? ` Alasan: ${endSentence(reasonText)}` : ''
  const notePart = note ? ` Catatan pemilik: "${note}"` : ''
  return {
    name: studentName,
    url: searchUrl,
    copy: {
      subject: `Pengajuan sewa Kamar ${roomNumber} di ${kosName} tidak diterima`,
      intro: `Mohon maaf, pengajuan sewa Anda untuk Kamar ${roomNumber} di ${kosName} tidak diterima pemilik.${reasonPart}${notePart} Tidak ada biaya yang ditagihkan untuk pengajuan ini.`,
      action: 'Cari Kos Lain',
      outro: 'Anda dapat mengajukan sewa ke kos lain kapan saja. Status pengajuan ini juga tersimpan di halaman Kos Saya.',
    },
  }
}

function holdExpiringCopy(payload: Partial<HoldExpiringPayload>): CustomTemplateResult | null {
  const { studentName, kosName, roomNumber, amount, holdExpiresAt, myKosUrl } = payload
  if (
    typeof studentName !== 'string' ||
    typeof kosName !== 'string' ||
    typeof roomNumber !== 'string' ||
    typeof amount !== 'number' ||
    typeof holdExpiresAt !== 'string' ||
    typeof myKosUrl !== 'string'
  ) {
    return null
  }

  const deadline = deadlineWIB(holdExpiresAt)
  if (!deadline) {
    return null
  }
  return {
    name: studentName,
    url: myKosUrl,
    copy: {
      subject: `Pengingat: bayar Kamar ${roomNumber} sebelum ${deadline}`,
      intro: `Kamar ${roomNumber} di ${kosName} masih ditahan untuk Anda, tetapi tagihan pertama sebesar ${rupiah(amount)} belum dibayar. Batas pembayaran: ${deadline}.`,
      action: 'Bayar Sekarang',
      outro: 'Setelah batas waktu, kamar dilepas untuk pengaju lain dan pengajuan Anda tidak lagi berlaku. Abaikan email ini jika Anda sudah membayar.',
    },
  }
}

function renderLinkEmail(copy: Copy, rawName: unknown, url: string): RenderedEmail {
  const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : 'Pengguna KoBo'
  const text = `Halo ${name},\n\n${copy.intro}\n\n${copy.action}: ${url}\n\n${copy.outro}\n\nTim KoBo`
  const html = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(copy.subject)}</title></head>
<body style="margin:0;background:#f6f8f8;font-family:Arial,Helvetica,sans-serif;color:#1b2a2a">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(copy.intro)}</div>
<div style="max-width:480px;margin:0 auto;padding:32px 20px">
<p style="font-size:22px;font-weight:800;margin:0 0 24px">Ko<span style="color:#0f9d92">Bo</span></p>
<div style="background:#ffffff;border-radius:12px;padding:28px;border:1px solid #e3eaea">
<p style="margin:0 0 12px">Halo ${escapeHtml(name)},</p>
<p style="margin:0 0 24px;line-height:1.55">${escapeHtml(copy.intro)}</p>
<p style="margin:0 0 24px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#0f9d92;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:8px">${escapeHtml(copy.action)}</a></p>
<p style="margin:0 0 8px;font-size:13px;color:#5b6b6b;line-height:1.5">Atau salin tautan ini ke peramban Anda:<br><span style="word-break:break-all">${escapeHtml(url)}</span></p>
<p style="margin:16px 0 0;font-size:13px;color:#5b6b6b;line-height:1.5">${escapeHtml(copy.outro)}</p>
<p style="margin:16px 0 0">Tim KoBo</p>
</div></div></body></html>`
  return { subject: copy.subject, html, text }
}

type FlatPayload = Partial<OfferPayload> &
  Partial<OwnerPaymentPayload> &
  Partial<ReminderPayload> &
  Partial<StudentRejectedPayload> & { from?: unknown }

function flatTemplateCopy(template: string, fields: FlatPayload): Copy | null | undefined {
  if (template === 'waitlist-offer') {
    return offerCopy(fields)
  }
  if (template === 'payment-received-owner') {
    return ownerPaymentCopy(fields)
  }
  if (template === 'invoice-reminder') {
    return reminderCopy(fields)
  }
  if (template === 'matching-digest') {
    return matchingDigestCopy(fields)
  }
  if (template === 'student-rejected') {
    return studentRejectedCopy(fields)
  }
  return COPY[template]
}

export function renderEmail(template: string, payload: unknown): RenderedEmail | null {
  const codeCopy = CODE_COPY[template]
  if (codeCopy) {
    return payload && typeof payload === 'object' ? renderCodeEmail(codeCopy, payload) : null
  }
  if (!payload || typeof payload !== 'object') {
    return null
  }

  if (template === 'application-new') {
    const built = applicationNewCopy(payload as Partial<ApplicationNewPayload>)
    return built ? renderLinkEmail(built.copy, built.name, built.url) : null
  }
  if (template === 'application-approved') {
    const built = applicationApprovedCopy(payload as Partial<ApplicationApprovedPayload>)
    return built ? renderLinkEmail(built.copy, built.name, built.url) : null
  }
  if (template === 'application-rejected') {
    const built = applicationRejectedCopy(payload as Partial<ApplicationRejectedPayload>)
    return built ? renderLinkEmail(built.copy, built.name, built.url) : null
  }
  if (template === 'hold-expiring') {
    const built = holdExpiringCopy(payload as Partial<HoldExpiringPayload>)
    return built ? renderLinkEmail(built.copy, built.name, built.url) : null
  }

  const fields = payload as FlatPayload
  const copy = flatTemplateCopy(template, fields)
  if (!copy || typeof fields.url !== 'string') {
    return null
  }
  return renderLinkEmail(copy, fields.name, fields.url)
}
