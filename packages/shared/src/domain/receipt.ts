import { terbilang } from './terbilang.ts'
import { todayWIB } from './wib.ts'

export function formatReceiptNo(receiptNo: number, paidAt: Date): string {
  const [year, month] = todayWIB(paidAt).split('-')
  return `KB/${year}/${month}/${String(receiptNo).padStart(4, '0')}`
}

export function receiptTerbilang(amount: number): string | null {
  try {
    return terbilang(amount)
  } catch {
    return null
  }
}

const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember']

export function formatDayId(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`
}

export function formatReceiptPeriod(periodStart: string, periodEnd: string): string {
  return `${formatDayId(periodStart)} – ${formatDayId(periodEnd)}`
}
