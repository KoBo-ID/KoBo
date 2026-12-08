import type { MatchAgeBand, MatchGenderName, MatchKosTypeName } from '@kobo/shared/types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';

import { messageForError } from './errors';
import { formatRupiah } from './format';
import { errorCode } from './queryErrors';
import { useSession } from './session';
import { useTRPC } from './trpc';

const MS_PER_DAY = 86_400_000;
const WIB_OFFSET_MS = 7 * 3_600_000;
const UNREAD_POLL_MS = 60_000;
const CONNECTIONS_POLL_MS = 15_000;

export const MATCH_BASE = '/teman-sekamar';

export const isUnverifiedError = (error: unknown): boolean => errorCode(error) === 'FORBIDDEN';

export const GENDER_LABEL: Record<MatchGenderName, string> = {
  LAKI_LAKI: 'Laki-laki',
  PEREMPUAN: 'Perempuan',
};
export const KOS_TYPE_LABEL: Record<MatchKosTypeName, string> = {
  CAMPUR: 'Kos campur',
  PUTRA: 'Kos putra',
  PUTRI: 'Kos putri',
};
export const AGE_BAND_LABEL = (band: MatchAgeBand): string =>
  band === '27+' ? '27 tahun ke atas' : `${band} tahun`;
export const PART_LABEL: Record<string, string> = {
  budget: 'Anggaran',
  location: 'Lokasi',
  moveIn: 'Tanggal pindah',
  duration: 'Durasi sewa',
  lifestyle: 'Gaya hidup',
  room: 'Kamar',
};
export const CONTACT_MESSAGE = 'Jangan bagikan nomor/email/tautan di pesan perkenalan.';

export const formatBudget = (min: number, max: number): string =>
  min === max ? formatRupiah(min) : `${formatRupiah(min)} - ${formatRupiah(max)}`;

export const formatMoveIn = (day: string): string =>
  new Date(`${day}T00:00:00+07:00`).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });

export const formatKm = (km: number): string =>
  `${km.toLocaleString('id-ID', { maximumFractionDigits: 1 })} km`;

export function activeAgo(day: string, now: Date = new Date()): string {
  const elapsedMs = now.getTime() - new Date(`${day}T00:00:00+07:00`).getTime();
  const days = Math.max(0, Math.floor(elapsedMs / MS_PER_DAY));
  return days === 0 ? 'Aktif hari ini' : `Aktif ${days} hari lalu`;
}

export function useMatchingProfile() {
  const trpc = useTRPC();
  const { me } = useSession();
  return useQuery({ ...trpc.matching.profile.get.queryOptions(), enabled: !!me, retry: false });
}

export function useMatchingUnread(enabled = true) {
  const trpc = useTRPC();
  const { me } = useSession();
  return useQuery({
    ...trpc.matching.message.unreadCount.queryOptions(),
    enabled: !!me && enabled,
    refetchInterval: UNREAD_POLL_MS,
    refetchIntervalInBackground: false,
    retry: false,
  });
}

export function useInvalidateMatching() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: trpc.matching.pathKey() }),
    [queryClient, trpc],
  );
}

export function refusalMessage(error: unknown): string {
  const matchedError = error as { message?: unknown; data?: { code?: string } } | null;
  const text = typeof matchedError?.message === 'string' ? matchedError.message : '';

  if (/nomor telepon|tautan/i.test(text) && !/^\s*[[{]/.test(text)) {
    return CONTACT_MESSAGE;
  }

  if (matchedError?.data?.code === 'TOO_MANY_REQUESTS' && text) {
    return text;
  }

  return messageForError(error);
}

export function todayWib(now: Date = new Date()): string {
  return new Date(now.getTime() + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

export function useConnections() {
  const trpc = useTRPC();
  const { me } = useSession();
  const isPageActive = usePageActive();

  return useQuery({
    ...trpc.matching.connection.list.queryOptions(),
    enabled: !!me,
    retry: false,
    refetchInterval: isPageActive ? CONNECTIONS_POLL_MS : false,
  });
}

function readPageActive(): boolean {
  return (
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    document.hasFocus()
  );
}

export function usePageActive(): boolean {
  const [isActive, setIsActive] = useState(readPageActive);

  useEffect(() => {
    const update = () => setIsActive(readPageActive());
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);

    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
    };
  }, []);

  return isActive;
}

export function formatChatTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const dateKey = date.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
  const todayKey = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
  const isSameDay = dateKey === todayKey;

  return isSameDay
    ? date.toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Jakarta',
      })
    : date.toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'short',
        timeZone: 'Asia/Jakarta',
      });
}
