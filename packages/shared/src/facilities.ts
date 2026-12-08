export type FacilityScope = 'KAMAR' | 'GEDUNG'
export type FacilityGroup =
  | 'KAMAR'
  | 'KEAMANAN'
  | 'PARKIR'
  | 'UTILITAS'
  | 'LAYANAN'
  | 'DAPUR'
  | 'LAINNYA'
export type FacilityStatus = 'INCLUDED' | 'PAID'

export interface FacilityItem {
  label: string
  scope: FacilityScope
  group: FacilityGroup
  status: FacilityStatus
  fee?: number | null
  note?: string
}

export const FACILITY_SCOPES: { id: FacilityScope; label: string }[] = [
  { id: 'KAMAR', label: 'Kamar' },
  { id: 'GEDUNG', label: 'Gedung' },
]

export const FACILITY_GROUPS: { id: FacilityGroup; label: string; scope: FacilityScope }[] = [
  { id: 'KAMAR', label: 'Isi kamar', scope: 'KAMAR' },
  { id: 'KEAMANAN', label: 'Keamanan', scope: 'GEDUNG' },
  { id: 'PARKIR', label: 'Parkir', scope: 'GEDUNG' },
  { id: 'UTILITAS', label: 'Utilitas', scope: 'GEDUNG' },
  { id: 'LAYANAN', label: 'Layanan', scope: 'GEDUNG' },
  { id: 'DAPUR', label: 'Dapur dan area bersama', scope: 'GEDUNG' },
  { id: 'LAINNYA', label: 'Lainnya', scope: 'GEDUNG' },
]

export const FACILITY_PRESETS: { label: string; group: FacilityGroup }[] = [
  { label: 'AC', group: 'KAMAR' },
  { label: 'Kamar mandi dalam', group: 'KAMAR' },
  { label: 'Water heater', group: 'KAMAR' },
  { label: 'Kasur', group: 'KAMAR' },
  { label: 'Lemari pakaian', group: 'KAMAR' },
  { label: 'Meja dan kursi belajar', group: 'KAMAR' },
  { label: 'CCTV', group: 'KEAMANAN' },
  { label: 'Penjaga kos', group: 'KEAMANAN' },
  { label: 'Akses kartu', group: 'KEAMANAN' },
  { label: 'Parkir motor', group: 'PARKIR' },
  { label: 'Parkir mobil', group: 'PARKIR' },
  { label: 'Wi-Fi', group: 'UTILITAS' },
  { label: 'Listrik', group: 'UTILITAS' },
  { label: 'Air', group: 'UTILITAS' },
  { label: 'Laundry', group: 'LAYANAN' },
  { label: 'Kebersihan kamar', group: 'LAYANAN' },
  { label: 'Dapur bersama', group: 'DAPUR' },
  { label: 'Kulkas bersama', group: 'DAPUR' },
  { label: 'Dispenser air minum', group: 'DAPUR' },
  { label: 'Mesin cuci', group: 'DAPUR' },
  { label: 'Jemuran', group: 'DAPUR' },
  { label: 'Ruang tamu', group: 'DAPUR' },
]

export const groupLabel = (group: FacilityGroup) => {
  return FACILITY_GROUPS.find((candidate) => candidate.id === group)?.label ?? 'Lainnya'
}
export const scopeOfGroup = (group: FacilityGroup): FacilityScope => {
  return group === 'KAMAR' ? 'KAMAR' : 'GEDUNG'
}

export function amenityArrays(items: readonly FacilityItem[]): {
  privateAmenities: string[]
  sharedAmenities: string[]
} {
  const roomItems = items.filter((item) => item.scope === 'KAMAR')
  const buildingItems = items.filter((item) => item.scope === 'GEDUNG')
  return {
    privateAmenities: roomItems.map((item) => item.label),
    sharedAmenities: buildingItems.map((item) => item.label),
  }
}

const GROUP_HINTS: [RegExp, FacilityGroup][] = [
  [/cctv|security|satpam|penjaga|kartu|akses/i, 'KEAMANAN'],
  [/parkir/i, 'PARKIR'],
  [/wi-?fi|internet|listrik|token|air\b/i, 'UTILITAS'],
  [/laundry|kebersihan|cleaning|setrika/i, 'LAYANAN'],
  [/dapur|kulkas|dispenser|galon|cuci|jemur|tamu|rooftop|mushola/i, 'DAPUR'],
]

export function itemsFromArrays(
  privateAmenities: readonly string[],
  sharedAmenities: readonly string[],
): FacilityItem[] {
  const roomItems = privateAmenities.map((label): FacilityItem => {
    return { label, scope: 'KAMAR', group: 'KAMAR', status: 'INCLUDED' }
  })
  const buildingItems = sharedAmenities.map((label): FacilityItem => {
    return {
      label,
      scope: 'GEDUNG',
      group: GROUP_HINTS.find(([pattern]) => pattern.test(label))?.[1] ?? 'LAINNYA',
      status: 'INCLUDED',
    }
  })
  return [...roomItems, ...buildingItems]
}

export function statusLabel(
  item: Pick<FacilityItem, 'status' | 'fee'>,
  formatMoney: (amount: number) => string,
): string {
  if (item.status === 'INCLUDED') {
    return 'Termasuk'
  }
  return item.fee ? formatMoney(item.fee) : 'Berbayar'
}
