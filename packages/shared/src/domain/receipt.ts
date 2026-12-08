import { terbilang } from './terbilang.ts'
import { todayWIB } from './wib.ts'

const RECEIPT_NUMBER_WIDTH = 4

export function formatReceiptNo(receiptNo: number, paidAt: Date): string {
  const [year, month] = todayWIB(paidAt).split('-')
  return `KB/${year}/${month}/${String(receiptNo).padStart(RECEIPT_NUMBER_WIDTH, '0')}`
}

export function receiptTerbilang(amount: number): string | null {
  try {
    return terbilang(amount)
  } catch {
    return null
  }
}

const MONTHS = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
]

export function formatDayId(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return `${day} ${MONTHS[(month ?? 1) - 1]} ${year}`
}

export function formatReceiptPeriod(periodStart: string, periodEnd: string): string {
  return `${formatDayId(periodStart)} – ${formatDayId(periodEnd)}`
}
