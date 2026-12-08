import { isCalendarDay } from './calendarDay.ts'

const WIB_ZONE = 'Asia/Jakarta'
const MONTHS_PER_YEAR = 12
const MILLISECONDS_PER_DAY = 86_400_000
const DEFAULT_PAD_WIDTH = 2
const YEAR_PAD_WIDTH = 4

const MONTHS_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
] as const

const wibFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: WIB_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const wibTimeFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: WIB_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function todayWIB(now: Date): string {
  const parts = wibFormatter.formatToParts(now)
  const readPart = (type: string): string => {
    const part = parts.find((item) => item.type === type)
    if (!part) {
      throw new Error(`Missing date part: ${type}`)
    }
    return part.value
  }

  return `${readPart('year')}-${readPart('month')}-${readPart('day')}`
}

export function compareDates(first: string, second: string): number {
  if (first < second) {
    return -1
  }
  return first > second ? 1 : 0
}

const parseDateParts = (text: string): [number, number, number] => {
  const [year, month, day] = text.split('-').map(Number)
  return [year, month, day]
}

const padNumber = (value: number, width = DEFAULT_PAD_WIDTH) => String(value).padStart(width, '0')

export function addDays(date: string, days: number): string {
  const [year, month, day] = parseDateParts(date)
  const shifted = new Date(Date.UTC(year, month - 1, day + days))
  const shiftedYear = padNumber(shifted.getUTCFullYear(), YEAR_PAD_WIDTH)
  const shiftedMonth = padNumber(shifted.getUTCMonth() + 1)
  const shiftedDay = padNumber(shifted.getUTCDate())

  return `${shiftedYear}-${shiftedMonth}-${shiftedDay}`
}

export function addMonths(date: string, months: number): string {
  const [year, month, day] = parseDateParts(date)
  const monthIndex = year * MONTHS_PER_YEAR + (month - 1) + months
  const newYear = Math.floor(monthIndex / MONTHS_PER_YEAR)
  const newMonth = monthIndex - newYear * MONTHS_PER_YEAR
  const lastDay = new Date(Date.UTC(newYear, newMonth + 1, 0)).getUTCDate()
  const formattedYear = padNumber(newYear, YEAR_PAD_WIDTH)
  const formattedMonth = padNumber(newMonth + 1)
  const formattedDay = padNumber(Math.min(day, lastDay))

  return `${formattedYear}-${formattedMonth}-${formattedDay}`
}

export function diffDays(from: string, to: string): number {
  const [fromYear, fromMonth, fromDay] = parseDateParts(from)
  const [toYear, toMonth, toDay] = parseDateParts(to)
  const fromMillis = Date.UTC(fromYear, fromMonth - 1, fromDay)
  const toMillis = Date.UTC(toYear, toMonth - 1, toDay)

  return Math.round((toMillis - fromMillis) / MILLISECONDS_PER_DAY)
}

export function formatDateID(day: string): string | null {
  if (!isCalendarDay(day)) {
    return null
  }
  const [year, month, dayOfMonth] = parseDateParts(day)
  return `${dayOfMonth} ${MONTHS_ID[month - 1]} ${year}`
}

export function formatDateTimeWIB(input: string | Date): string | null {
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) {
    return null
  }

  const datePart = formatDateID(todayWIB(date))
  if (!datePart) {
    return null
  }
  return `${datePart} pukul ${wibTimeFormatter.format(date).replace(':', '.')} WIB`
}
