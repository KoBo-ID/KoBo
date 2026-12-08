import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { useAppStore } from '../store/AppContext';
import { formatDateTimeWIB } from './dates';
import { messageForError } from './errors';
import { useSession } from './session';
import { useTRPC } from './trpc';

export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);

    return () => clearInterval(timer);
  }, [intervalMs]);

  return now;
}

export function formatTimeLeft(expiresAtIso: string, now: number): string {
  const totalMinutes = Math.floor((new Date(expiresAtIso).getTime() - now) / 60_000);

  if (totalMinutes <= 0) {
    return 'waktu habis';
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  return `sisa ${hours > 0 ? `${hours} jam ` : ''}${minutes} menit`;
}

export function useWaitlistStatus(kosId: string) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { me } = useSession();
  const userId = me?.user.id ?? null;

  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: trpc.waitlist.status.queryKey({ kosId }) });
  }, [userId, kosId, queryClient, trpc]);

  return useQuery({ ...trpc.waitlist.status.queryOptions({ kosId }), refetchInterval: 60_000 });
}

export function useMyWaitlist() {
  const trpc = useTRPC();
  const { me } = useSession();

  return useQuery({ ...trpc.waitlist.mine.queryOptions(), enabled: !!me, refetchInterval: 60_000 });
}

export function useOwnerWaitlist(kosId: string | undefined) {
  const trpc = useTRPC();

  return useQuery({
    ...trpc.owner.waitlistEntries.queryOptions({ kosId: kosId ?? '' }),
    enabled: !!kosId,
  });
}

function waitlistError(error: unknown): string {
  const parsedError = error as { message?: string; data?: { code?: string } } | null;

  return parsedError?.data?.code === 'BAD_REQUEST' && parsedError.message
    ? parsedError.message
    : messageForError(error);
}

export function useWaitlistActions() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { addToast } = useAppStore();

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.waitlist.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.kos.detail.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.application.mine.queryKey() });
  };

  const run = async (
    job: () => Promise<unknown>,
    successMessage: string,
    tone: 'success' | 'info' = 'success',
  ) => {
    try {
      await job();
      addToast(successMessage, tone);
      return true;
    } catch (error) {
      addToast(waitlistError(error), 'error');
      return false;
    } finally {
      refresh();
    }
  };

  const join = useMutation(trpc.waitlist.join.mutationOptions());
  const leave = useMutation(trpc.waitlist.leave.mutationOptions());
  const decline = useMutation(trpc.waitlist.decline.mutationOptions());

  return {
    busy: join.isPending || leave.isPending || decline.isPending,
    join: (kosId: string, roomType: string | null) =>
      run(
        () => join.mutateAsync({ kosId, roomType }),
        'Anda masuk daftar tunggu. Kami kirim email saat kamar tersedia.',
      ),
    leave: (entryId: string) =>
      run(() => leave.mutateAsync({ entryId }), 'Anda keluar dari daftar tunggu.', 'info'),
    decline: (entryId: string) =>
      run(
        () => decline.mutateAsync({ entryId }),
        'Penawaran dilewati. Kamar diteruskan ke antrean berikutnya.',
        'info',
      ),
  };
}

export const WAITLIST_STATUS_LABEL = {
  WAITING: 'Mengantre',
  OFFERED: 'Ditawari kamar',
  FULFILLED: 'Dipesan',
  EXPIRED: 'Penawaran habis',
  DECLINED: 'Dilewati',
  LEFT: 'Keluar antrean',
  REMOVED: 'Dihapus pemilik',
} as const;

export function aheadOfferNotice(entry: {
  status: string;
  aheadOffer: { expiresAt: string } | null;
}): string | null {
  if (entry.status !== 'WAITING' || !entry.aheadOffer) {
    return null;
  }

  return `Kamar sedang ditawarkan ke pengantre sebelum Anda sampai ${formatDateTimeWIB(entry.aheadOffer.expiresAt)}. Jika tidak diambil, Anda berikutnya.`;
}

export function queueLabel(entry: {
  position: number | null;
  aheadOffer: { expiresAt: string } | null;
}): string {
  return entry.position === 1 && entry.aheadOffer
    ? 'Antrean berikutnya'
    : `Antrean #${entry.position}`;
}

export const roomTypeLabel = (roomType: string | null) => roomType ?? 'Tipe apa saja';
