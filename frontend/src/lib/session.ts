import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { useAppStore } from '../store/AppContext';
import { useTRPC } from './trpc';

export const GOOGLE_RETURN_FLAG = 'google';
export const AUTH_PAGE_PATH = '/masuk';

const GOOGLE_TERMS_KEY = 'kobo.google.terms';
const GOOGLE_PENDING_KEY = 'kobo.google.pending';

function storage<T>(operation: (storageArea: Storage) => T, fallback: T): T {
  try {
    return operation(sessionStorage);
  } catch {
    return fallback;
  }
}

export const readPendingGoogleTerms = (): string | null =>
  storage((storageArea) => storageArea.getItem(GOOGLE_TERMS_KEY), null);

export const clearPendingGoogleTerms = (): void =>
  storage((storageArea) => storageArea.removeItem(GOOGLE_TERMS_KEY), undefined);

export function markGoogleRoundTrip(termsVersion: string): void {
  storage((storageArea) => {
    storageArea.setItem(GOOGLE_TERMS_KEY, termsVersion);
    storageArea.setItem(GOOGLE_PENDING_KEY, window.location.pathname + window.location.search);
  }, undefined);
}

export const clearGoogleRoundTrip = (): void =>
  storage((storageArea) => {
    storageArea.removeItem(GOOGLE_TERMS_KEY);
    storageArea.removeItem(GOOGLE_PENDING_KEY);
  }, undefined);

export const isGoogleRoundTrip = (): boolean =>
  storage((storageArea) => storageArea.getItem(GOOGLE_PENDING_KEY) !== null, false);

const googleRoundTripOrigin = (): string | null =>
  storage((storageArea) => {
    const storedPath = storageArea.getItem(GOOGLE_PENDING_KEY);

    return storedPath && storedPath.startsWith('/') && !storedPath.startsWith('//')
      ? storedPath
      : null;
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

    if (url.searchParams.get(GOOGLE_RETURN_FLAG) !== 'gagal') {
      return;
    }

    if (url.pathname === AUTH_PAGE_PATH) {
      return;
    }

    googleReturnError = 'Masuk dengan Google belum berhasil. Silakan coba lagi.';

    for (const key of [GOOGLE_RETURN_FLAG, 'error', 'error_description']) {
      url.searchParams.delete(key);
    }

    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    openAuthModal();
  }, [openAuthModal]);
}

export function useSession() {
  useGoogleReturn();

  const trpc = useTRPC();
  const sessionQuery = useQuery({ ...trpc.auth.me.queryOptions(), staleTime: 60_000 });

  return { me: sessionQuery.data ?? null, isLoading: sessionQuery.isPending };
}

export function useGoogleSignInReturn() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { openAuthModal } = useAppStore();
  const acceptTerms = useMutation(trpc.auth.acceptTerms.mutationOptions());
  const { me, isLoading } = useSession();
  const handled = useRef(false);
  const rechecked = useRef(false);
  const [recheckDone, setRecheckDone] = useState(false);

  useEffect(() => {
    if (isLoading || handled.current) {
      return;
    }

    const url = new URL(window.location.href);

    if (url.pathname === AUTH_PAGE_PATH) {
      handled.current = true;
      return;
    }

    const wasRoundTrip = isGoogleRoundTrip();

    if (!me && wasRoundTrip && !rechecked.current) {
      rechecked.current = true;
      void queryClient
        .refetchQueries({ queryKey: trpc.auth.me.queryKey() })
        .finally(() => setRecheckDone(true));
      return;
    }

    handled.current = true;

    const stray =
      url.pathname === '/' &&
      url.searchParams.has('error') &&
      !url.searchParams.has(GOOGLE_RETURN_FLAG);

    const dropError = () => {
      for (const key of ['error', 'error_description']) {
        url.searchParams.delete(key);
      }

      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    };

    if (!me) {
      if (wasRoundTrip) {
        clearGoogleRoundTrip();
      }

      if (wasRoundTrip && stray) {
        googleReturnError = 'Masuk dengan Google belum berhasil. Silakan coba lagi.';
        dropError();
        openAuthModal();
      }

      return;
    }

    if (stray) {
      dropError();
    }

    if (!wasRoundTrip) {
      return;
    }

    const pendingTerms = readPendingGoogleTerms();
    const origin = googleRoundTripOrigin();
    clearGoogleRoundTrip();

    if (me.isOwner && !url.pathname.startsWith('/owner/')) {
      navigate('/owner/dashboard', { replace: true });
    } else if (!me.isOwner && stray && origin && origin !== '/') {
      navigate(origin, { replace: true });
    }

    if (!me.user.isDemo && !me.termsCurrent && pendingTerms === me.termsVersion) {
      acceptTerms.mutate(
        { version: me.termsVersion },
        { onSettled: () => void queryClient.invalidateQueries({ queryKey: trpc.auth.me.queryKey() }) },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, me, recheckDone]);
}

export type DemoLoginAs = 'student' | 'owner' | 'temanA' | 'temanB';

export function useAuthActions() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const refreshSession = useCallback(
    () => queryClient.invalidateQueries({ queryKey: trpc.auth.me.queryKey() }),
    [queryClient, trpc],
  );

  const demoLogin = useCallback(async (as: DemoLoginAs): Promise<string | null> => {
    try {
      const response = await fetch('/api/auth/demo-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ as }),
      });

      if (!response.ok) {
        return response.status === 429
          ? 'Terlalu banyak percobaan. Coba lagi sebentar lagi.'
          : 'Masuk cepat tidak tersedia saat ini.';
      }

      return null;
    } catch {
      return 'Tidak dapat terhubung ke server. Periksa koneksi Anda.';
    }
  }, []);

  const logout = useCallback(async () => {
    const { authClient } = await import('./authClient');
    signedOutAt = Date.now();
    await authClient.signOut();
    queryClient.setQueryData(trpc.auth.me.queryKey(), null);
    queryClient.removeQueries({ queryKey: trpc.booking.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.payment.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.kuitansi.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.visit.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.owner.visits.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.waitlist.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.owner.waitlistEntries.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.owner.myKos.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.owner.board.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.matching.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.ownerVerification.pathKey() });
    queryClient.removeQueries({ queryKey: trpc.campus.myDiscountStatus.queryKey() });
    await queryClient.invalidateQueries();
  }, [queryClient, trpc]);

  return { refreshSession, demoLogin, logout };
}
