import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from './session';
import { useTRPC } from './trpc';
import { messageForError } from './errors';
import { useAppStore } from '../store/AppContext';
import { formatDateTimeWIB } from './dates';

export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function formatTimeLeft(expiresAtIso: string, now: number): string {
  const mins = Math.floor((new Date(expiresAtIso).getTime() - now) / 60_000);
  if (mins <= 0) return 'waktu habis';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `sisa ${h > 0 ? `${h} jam ` : ''}${m} menit`;
}

export function useWaitlistStatus(kosId: string) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.user.id ?? null;
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: trpc.waitlist.status.queryKey({ kosId }) });
  }, [userId, kosId, qc, trpc]);
  return useQuery({ ...trpc.waitlist.status.queryOptions({ kosId }), refetchInterval: 60_000 });
}

export function useMyWaitlist() {
  const trpc = useTRPC();
  const { me } = useSession();
  return useQuery({ ...trpc.waitlist.mine.queryOptions(), enabled: !!me, refetchInterval: 60_000 });
}

export function useOwnerWaitlist(kosId: string | undefined) {
  const trpc = useTRPC();
  return useQuery({ ...trpc.owner.waitlistEntries.queryOptions({ kosId: kosId ?? '' }), enabled: !!kosId });
}

function waitlistError(err: unknown): string {
  const e = err as { message?: string; data?: { code?: string } } | null;
  return e?.data?.code === 'BAD_REQUEST' && e.message ? e.message : messageForError(err);
}

export function useWaitlistActions() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { addToast } = useAppStore();

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: trpc.waitlist.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.kos.detail.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.application.mine.queryKey() });
  };
  const run = async (job: () => Promise<unknown>, ok: string, tone: 'success' | 'info' = 'success') => {
    try {
      await job();
      addToast(ok, tone);
      return true;
    } catch (err) {
      addToast(waitlistError(err), 'error');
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
    join: (kosId: string, roomType: string | null) => run(() => join.mutateAsync({ kosId, roomType }), 'Anda masuk daftar tunggu. Kami kirim email saat kamar tersedia.'),
    leave: (entryId: string) => run(() => leave.mutateAsync({ entryId }), 'Anda keluar dari daftar tunggu.', 'info'),
    decline: (entryId: string) => run(() => decline.mutateAsync({ entryId }), 'Penawaran dilewati. Kamar diteruskan ke antrean berikutnya.', 'info'),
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

export function aheadOfferNotice(entry: { status: string; aheadOffer: { expiresAt: string } | null }): string | null {
  if (entry.status !== 'WAITING' || !entry.aheadOffer) return null;
  return `Kamar sedang ditawarkan ke pengantre sebelum Anda sampai ${formatDateTimeWIB(entry.aheadOffer.expiresAt)}. Jika tidak diambil, Anda berikutnya.`;
}

export function queueLabel(entry: { position: number | null; aheadOffer: { expiresAt: string } | null }): string {
  return entry.position === 1 && entry.aheadOffer ? 'Antrean berikutnya' : `Antrean #${entry.position}`;
}

export const roomTypeLabel = (roomType: string | null) => roomType ?? 'Tipe apa saja';
