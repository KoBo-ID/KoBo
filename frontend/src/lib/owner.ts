import type { OwnerVerificationStatusName } from '@kobo/shared/types';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { messageForError } from './errors';
import { useAuthActions, useSession } from './session';
import { useTRPC } from './trpc';

export type OwnershipType = 'PEMILIK' | 'PENGELOLA_KUASA' | 'LAINNYA';

export const OWNER_UNVERIFIED_PREFIX = 'Akun pemilik belum terverifikasi';
export const isOwnerUnverifiedError = (message: string | null | undefined): boolean =>
  !!message && message.startsWith(OWNER_UNVERIFIED_PREFIX);

export const DOCS_PARAM = 'dokumen';

const TYPE_KEY = 'kobo.ownerType';

function getGateReason(status: OwnerVerificationStatusName | null): string {
  if (status === 'MENUNGGU') {
    return 'Dokumen Anda sedang diperiksa. Kos baru bisa dibuat setelah disetujui.';
  }

  if (status === 'DITOLAK') {
    return 'Dokumen Anda ditolak. Unggah ulang dokumen untuk mendaftarkan kos.';
  }

  return 'Lengkapi dokumen dulu untuk mendaftarkan kos.';
}

export function rememberOwnershipType(ownershipType: OwnershipType | undefined): void {
  try {
    if (ownershipType) {
      localStorage.setItem(TYPE_KEY, ownershipType);
    }
  } catch {
  }
}

export function recalledOwnershipType(): OwnershipType {
  try {
    const storedValue = localStorage.getItem(TYPE_KEY);

    if (
      storedValue === 'PEMILIK' ||
      storedValue === 'PENGELOLA_KUASA' ||
      storedValue === 'LAINNYA'
    ) {
      return storedValue;
    }
  } catch {
  }

  return 'PEMILIK';
}

export function useBecomeOwner() {
  const trpc = useTRPC();
  const { refreshSession } = useAuthActions();
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation(trpc.owner.becomeOwner.mutationOptions());

  const becomeOwner = async (phone: string, ownershipType?: OwnershipType): Promise<boolean> => {
    setError(null);

    try {
      await mutation.mutateAsync({ phone, ...(ownershipType ? { ownershipType } : {}) });
      rememberOwnershipType(ownershipType);
      await refreshSession();
      return true;
    } catch (caughtError) {
      setError(messageForError(caughtError));
      return false;
    }
  };

  return { becomeOwner, isPending: mutation.isPending, error };
}

export function useOwnerGate() {
  const { me } = useSession();
  const [params, setParams] = useSearchParams();
  const status: OwnerVerificationStatusName | null = me?.ownerStatus ?? null;
  const approved = status === 'DISETUJUI';
  const reason = getGateReason(status);

  const openDocs = useCallback(() => {
    const next = new URLSearchParams(params);
    next.set(DOCS_PARAM, '1');
    setParams(next, { replace: true });
  }, [params, setParams]);

  const closeDocs = useCallback(() => {
    const next = new URLSearchParams(params);
    next.delete(DOCS_PARAM);
    setParams(next, { replace: true });
  }, [params, setParams]);

  return {
    status,
    approved,
    reason: approved ? null : reason,
    openDocs,
    closeDocs,
    docsOpen: params.get(DOCS_PARAM) === '1',
  };
}

export function useOwnerVerification() {
  const trpc = useTRPC();
  const { me } = useSession();

  return useQuery({
    ...trpc.ownerVerification.status.queryOptions(),
    enabled: !!me?.isOwner && me.ownerStatus !== 'DISETUJUI',
  });
}
