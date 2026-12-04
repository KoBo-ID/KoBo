import type { InvoiceBillingState } from '@kobo/shared/types';
import { diffDays } from '@kobo/shared/domain';

export type BillingTone = 'paid' | 'overdue' | 'muted' | 'default';

export interface BillingLabel {
  label: string;
  tone: BillingTone;
  srSuffix?: string;
}

export const daysLate = (dueDate: string, today: string): number => Math.max(0, diffDays(dueDate, today));

export type EndCause = 'HOLD_LAPSED' | 'CANCELLED_BY_OWNER' | 'MOVED_OUT' | null;

const NOT_BILLED: Record<NonNullable<EndCause> | 'DEFAULT', string> = {
  HOLD_LAPSED: 'Tidak ditagih, masa tahan berakhir',
  CANCELLED_BY_OWNER: 'Tidak ditagih, dibatalkan pemilik',
  MOVED_OUT: 'Tidak ditagih, sewa berakhir',
  DEFAULT: 'Tidak ditagih, sewa berakhir',
};

export function billingStateLabel(state: InvoiceBillingState, opts: { dueDate: string; today: string; endCause?: EndCause; status?: string }): BillingLabel {
  switch (state) {
    case 'PAID':
      return { label: 'Lunas', tone: 'paid' };
    case 'OWED':
      return { label: 'Belum dibayar', tone: 'default' };
    case 'OVERDUE': {
      const n = daysLate(opts.dueDate, opts.today);
      return { label: n === 0 ? 'Jatuh tempo hari ini' : `Terlambat ${n} hari`, tone: 'overdue' };
    }
    case 'WAIVED':
      return { label: 'Dihapus pemilik', tone: 'muted', srSuffix: 'tunggakan dihapus pemilik, tidak ditagih lagi' };
    case 'NOT_BILLED':
      return { label: NOT_BILLED[opts.endCause ?? 'DEFAULT'], tone: 'muted' };
    default:
      return opts.status === 'PAID' ? { label: 'Lunas', tone: 'paid' } : { label: 'Belum dibayar', tone: 'default' };
  }
}
