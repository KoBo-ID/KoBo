const MONTHS_PER_YEAR = 12

export function parseCalendarDay(text: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) {
    return null
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > MONTHS_PER_YEAR || day < 1) {
    return null
  }

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (day > daysInMonth) {
    return null
  }

  return { y: year, m: month, d: day }
}

export function isCalendarDay(text: string): boolean {
  return parseCalendarDay(text) !== null
}
