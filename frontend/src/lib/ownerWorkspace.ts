import { useOutletContext } from 'react-router-dom';

import type { OwnerKos } from '../../../backend/src/trpc/router';

export interface OwnerWorkspace {
  kosList: OwnerKos[];
  selectedKos: OwnerKos | null;
  selectKos: (id: string) => void;
}

export const useOwnerWorkspace = () => useOutletContext<OwnerWorkspace>();

export function pickKos(kosList: OwnerKos[], id: string | null): OwnerKos | null {
  return kosList.find((kos) => kos.id === id) ?? kosList[0] ?? null;
}

export { formatRupiah } from './format';

export const formatDueDate = (value?: string | null): string => {
  if (!value) {
    return '-';
  }

  const date = new Date(`${value}T00:00:00+07:00`);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Jakarta',
  });
};
