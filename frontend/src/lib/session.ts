import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTRPC } from './trpc';
import { useAppStore } from '../store/AppContext';

export const GOOGLE_RETURN_FLAG = 'google';
export const AUTH_PAGE_PATH = '/masuk';

const GOOGLE_TERMS_KEY = 'kobo.google.terms';
const GOOGLE_PENDING_KEY = 'kobo.google.pending';

function storage<T>(fn: (s: Storage) => T, fallback: T): T {
  try {
    return fn(sessionStorage);
  } catch {
    return fallback;
  }
}
export const readPendingGoogleTerms = (): string | null => storage((s) => s.getItem(GOOGLE_TERMS_KEY), null);
export const clearPendingGoogleTerms = (): void => storage((s) => s.removeItem(GOOGLE_TERMS_KEY), undefined);
export function markGoogleRoundTrip(termsVersion: string): void {
  storage((s) => {
    s.setItem(GOOGLE_TERMS_KEY, termsVersion);
    s.setItem(GOOGLE_PENDING_KEY, window.location.pathname + window.location.search);
  }, undefined);
}
export const clearGoogleRoundTrip = (): void =>
  storage((s) => {
    s.removeItem(GOOGLE_TERMS_KEY);
    s.removeItem(GOOGLE_PENDING_KEY);
  }, undefined);
export const isGoogleRoundTrip = (): boolean => storage((s) => s.getItem(GOOGLE_PENDING_KEY) !== null, false);
const googleRoundTripOrigin = (): string | null =>
  storage((s) => {
    const v = s.getItem(GOOGLE_PENDING_KEY);
    return v && v.startsWith('/') && !v.startsWith('//') ? v : null;
  }, null);

let googleReturnError: string | null = null;
let signedOutAt = 0;

export function justSignedOut(): boolean {
  return Date.now() - signedOutAt < 5000;
}

export function takeGoogleReturnError(): string | null {
  const message = googleReturnError;
  googleReturnError = null;
  return message;
}

function useGoogleReturn() {
  const { openAuthModal } = useAppStore();
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get(GOOGLE_RETURN_FLAG) !== 'gagal') return;
    if (url.pathname === AUTH_PAGE_PATH) return;
    googleReturnError = 'Masuk dengan Google belum berhasil. Silakan coba lagi.';
    for (const key of [GOOGLE_RETURN_FLAG, 'error', 'error_description']) url.searchParams.delete(key);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    openAuthModal();
  }, [openAuthModal]);
}

export function useSession() {
  useGoogleReturn();
  const trpc = useTRPC();
  const q = useQuery({ ...trpc.auth.me.queryOptions(), staleTime: 60_000 });
  return { me: q.data ?? null, isLoading: q.isPending };
}

export function useGoogleSignInReturn() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { openAuthModal } = useAppStore();
  const acceptTerms = useMutation(trpc.auth.acceptTerms.mutationOptions());
  const { me, isLoading } = useSession();
  const handled = useRef(false);
  const rechecked = useRef(false);
  const [recheckDone, setRecheckDone] = useState(false);
  useEffect(() => {
    if (isLoading || handled.current) return;
    const url = new URL(window.location.href);
    if (url.pathname === AUTH_PAGE_PATH) {
      handled.current = true;
      return;
    }
    const wasRoundTrip = isGoogleRoundTrip();
    if (!me && wasRoundTrip && !rechecked.current) {
      rechecked.current = true;
      void qc.refetchQueries({ queryKey: trpc.auth.me.queryKey() }).finally(() => setRecheckDone(true));
      return;
    }
    handled.current = true;
    const stray = url.pathname === '/' && url.searchParams.has('error') && !url.searchParams.has(GOOGLE_RETURN_FLAG);
    const dropError = () => {
      for (const key of ['error', 'error_description']) url.searchParams.delete(key);
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    };
    if (!me) {
      if (wasRoundTrip) clearGoogleRoundTrip();
      if (wasRoundTrip && stray) {
        googleReturnError = 'Masuk dengan Google belum berhasil. Silakan coba lagi.';
        dropError();
        openAuthModal();
      }
      return;
    }
    if (stray) dropError();
    if (!wasRoundTrip) return;
    const pendingTerms = readPendingGoogleTerms();
    const origin = googleRoundTripOrigin();
    clearGoogleRoundTrip();
    if (me.isOwner && !url.pathname.startsWith('/owner/')) navigate('/owner/dashboard', { replace: true });
    else if (!me.isOwner && stray && origin && origin !== '/') navigate(origin, { replace: true });
    if (!me.user.isDemo && !me.termsCurrent && pendingTerms === me.termsVersion) {
      acceptTerms.mutate({ version: me.termsVersion }, { onSettled: () => void qc.invalidateQueries({ queryKey: trpc.auth.me.queryKey() }) });
    }
  }, [isLoading, me, recheckDone]); // eslint-disable-line react-hooks/exhaustive-deps -- decided once, on the first answer (or after the one recheck)
}

export type DemoLoginAs = 'student' | 'owner' | 'temanA' | 'temanB';

export function useAuthActions() {
  const trpc = useTRPC();
  const qc = useQueryClient();

  const refreshSession = useCallback(
    () => qc.invalidateQueries({ queryKey: trpc.auth.me.queryKey() }),
    [qc, trpc],
  );

  const demoLogin = useCallback(
    async (as: DemoLoginAs): Promise<string | null> => {
      try {
        const res = await fetch('/api/auth/demo-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ as }),
        });
        if (!res.ok) {
          return res.status === 429
            ? 'Terlalu banyak percobaan. Coba lagi sebentar lagi.'
            : 'Masuk cepat tidak tersedia saat ini.';
        }
        return null;
      } catch {
        return 'Tidak dapat terhubung ke server. Periksa koneksi Anda.';
      }
    },
    [],
  );

  const logout = useCallback(async () => {
    const { authClient } = await import('./authClient');
    signedOutAt = Date.now();
    await authClient.signOut();
    qc.setQueryData(trpc.auth.me.queryKey(), null);
    qc.removeQueries({ queryKey: trpc.booking.pathKey() });
    qc.removeQueries({ queryKey: trpc.payment.pathKey() });
    qc.removeQueries({ queryKey: trpc.kuitansi.pathKey() });
    qc.removeQueries({ queryKey: trpc.visit.pathKey() });
    qc.removeQueries({ queryKey: trpc.owner.visits.pathKey() });
    qc.removeQueries({ queryKey: trpc.waitlist.pathKey() });
    qc.removeQueries({ queryKey: trpc.owner.waitlistEntries.pathKey() });
    qc.removeQueries({ queryKey: trpc.owner.myKos.pathKey() });
    qc.removeQueries({ queryKey: trpc.owner.board.pathKey() });
    qc.removeQueries({ queryKey: trpc.matching.pathKey() });
    qc.removeQueries({ queryKey: trpc.ownerVerification.pathKey() });
    qc.removeQueries({ queryKey: trpc.campus.myDiscountStatus.queryKey() });
    await qc.invalidateQueries();
  }, [qc, trpc]);

  return { refreshSession, demoLogin, logout };
}
