import { useOutletContext } from 'react-router-dom';
import type { OwnerKos } from '../../../backend/src/trpc/router';

export interface OwnerWorkspace {
  kosList: OwnerKos[];
  selectedKos: OwnerKos | null;
  selectKos: (id: string) => void;
}

export const useOwnerWorkspace = () => useOutletContext<OwnerWorkspace>();

export function pickKos(kosList: OwnerKos[], id: string | null): OwnerKos | null {
  return kosList.find((k) => k.id === id) ?? kosList[0] ?? null;
}

export { formatRupiah } from './format';

export const formatDueDate = (value?: string | null): string => {
  if (!value) return '-';
  const d = new Date(`${value}T00:00:00+07:00`);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' });
};
