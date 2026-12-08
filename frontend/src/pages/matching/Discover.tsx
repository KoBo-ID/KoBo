import { isCalendarDay } from '@kobo/shared/domain';
import type { DiscoverInput } from '@kobo/shared/schemas';
import { PRICE_MAX } from '@kobo/shared/search';
import type { DiscoverResult } from '@kobo/shared/types';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { Link2, Search, UserPlus, UsersRound } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { CandidateCard, CandidateCardSkeleton } from '../../components/matching/CandidateCard';
import { MatchEmptyState } from '../../components/matching/EmptyState';
import { MatchingShell } from '../../components/matching/MatchingShell';
import { Button, ButtonLink } from '../../components/ui/Button';
import { Notice } from '../../components/ui/Notice';
import { ErrorState } from '../../components/ui/QueryState';
import { messageForError } from '../../lib/errors';
import { formatRupiah } from '../../lib/format';
import {
  MATCH_BASE,
  todayWib,
  useInvalidateMatching,
  useMatchingProfile,
} from '../../lib/matching';
import { useTRPC } from '../../lib/trpc';
import '../../styles/matching.css';

const RADII = [1, 2, 3, 5, 8, 10, 15];
const MAX_DISTANCE_KM = 15;
const BUDGET_STEP = 500_000;
const BUDGET_OPTION_COUNT = 7;
const BUDGETS = Array.from(
  { length: BUDGET_OPTION_COUNT },
  (_, index) => (index + 1) * BUDGET_STEP,
);
const FILTER_KEYS = ['jarak', 'min', 'maks', 'pindah'];
const PLACEHOLDER_CARD_COUNT = 4;

function readFilters(searchParams: URLSearchParams) {
  const readNumber = (key: string) => {
    const value = searchParams.get(key)?.trim();
    if (!value) {
      return null;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const distance = readNumber('jarak');
  const clampBudget = (key: string) => {
    const budget = readNumber(key);
    if (budget === null || budget < 0) {
      return undefined;
    }
    return Math.min(PRICE_MAX, Math.max(0, Math.round(budget)));
  };
  const maxDistanceKm =
    distance !== null && distance > 0
      ? Math.min(MAX_DISTANCE_KM, Math.max(1, Math.round(distance)))
      : undefined;
  const day = searchParams.get('pindah');
  return {
    maxDistanceKm,
    budgetMin: clampBudget('min'),
    budgetMax: clampBudget('maks'),
    moveInBefore: day && isCalendarDay(day) ? day : undefined,
    sort: searchParams.get('urut') === 'jarak' ? ('jarak' as const) : ('skor' as const),
  };
}

const Filters: React.FC<{
  params: URLSearchParams;
  set: (key: string, value: string | null) => void;
  clear: () => void;
  active: boolean;
}> = ({ params, set, clear, active }) => (
  <form
    className="mt-filters"
    aria-label="Filter pencarian"
    onSubmit={(event) => event.preventDefault()}
  >
    <div className="mt-field">
      <label htmlFor="f-jarak">Radius maksimal</label>
      <select
        id="f-jarak"
        className="mt-control"
        value={params.get('jarak') ?? ''}
        onChange={(event) => set('jarak', event.target.value || null)}
      >
        <option value="">Semua jarak</option>
        {RADII.map((radius) => (
          <option key={radius} value={radius}>{radius} km</option>
        ))}
      </select>
    </div>
    <div className="mt-field">
      <label htmlFor="f-min">Anggaran dari</label>
      <select
        id="f-min"
        className="mt-control"
        value={params.get('min') ?? ''}
        onChange={(event) => set('min', event.target.value || null)}
      >
        <option value="">Bebas</option>
        {BUDGETS.map((budget) => (
          <option key={budget} value={budget}>{formatRupiah(budget)}</option>
        ))}
      </select>
    </div>
    <div className="mt-field">
      <label htmlFor="f-maks">Anggaran sampai</label>
      <select
        id="f-maks"
        className="mt-control"
        value={params.get('maks') ?? ''}
        onChange={(event) => set('maks', event.target.value || null)}
      >
        <option value="">Bebas</option>
        {BUDGETS.map((budget) => (
          <option key={budget} value={budget}>{formatRupiah(budget)}</option>
        ))}
      </select>
    </div>
    <div className="mt-field">
      <label htmlFor="f-pindah">Pindah sebelum</label>
      <input
        id="f-pindah"
        type="date"
        className="mt-control"
        min={todayWib()}
        value={params.get('pindah') ?? ''}
        onChange={(event) => set('pindah', event.target.value || null)}
      />
    </div>
    <div className="mt-field">
      <span className="mt-label" id="f-urut">Urutkan</span>
      <div className="kobo-segmented" role="group" aria-labelledby="f-urut">
        <button
          type="button"
          aria-pressed={params.get('urut') !== 'jarak'}
          onClick={() => set('urut', null)}
        >
          Skor
        </button>
        <button
          type="button"
          aria-pressed={params.get('urut') === 'jarak'}
          onClick={() => set('urut', 'jarak')}
        >
          Jarak
        </button>
      </div>
    </div>
    {active && (
      <div className="mt-field">
        <Button type="button" variant="ghost" size="sm" onClick={clear}>Hapus filter</Button>
      </div>
    )}
  </form>
);

const InviteHint: React.FC = () => {
  const [isCopied, setIsCopied] = useState(false);
  const url = `${window.location.origin}${MATCH_BASE}`;
  const share = async () => {
    const text = 'Cari teman sekamar sesama mahasiswa di KoBo.';
    try {
      if (navigator.share) {
        await navigator.share({ title: 'KoBo Teman Sekamar', text, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setIsCopied(true);
    } catch {
    }
  };

  return (
    <>
      <Button variant="outline" size="md" icon={<Link2 size={16} />} onClick={() => void share()}>
        Ajak temanmu
      </Button>
      {isCopied && <span role="status" className="mt-help">Tautan disalin.</span>}
    </>
  );
};

const EmptyByReason: React.FC<{
  data: DiscoverResult;
  hasFilters: boolean;
  onWiden: (radiusKm: number) => void;
  onClear: () => void;
}> = ({ data, hasFilters, onWiden, onClear }) => {
  const trpc = useTRPC();
  const profile = useMatchingProfile();
  const invalidate = useInvalidateMatching();
  const activate = useMutation({
    ...trpc.matching.profile.setActive.mutationOptions(),
    onSuccess: () => void invalidate(),
  });
  const isPaused = !!profile.data?.pausedAt;

  switch (data.emptyReason) {
    case 'NO_PROFILE':
      return (
        <MatchEmptyState
          icon={<UserPlus size={40} />}
          title="Buat profil dulu"
          actions={
            <ButtonLink to={`${MATCH_BASE}/profil`} variant="primary">Buat profil</ButtonLink>
          }
        >
          Isi data intinya (sekitar 2 menit) supaya kami bisa mencocokkanmu dengan mahasiswa lain. Profilmu langsung aktif setelah langkah pertama.
        </MatchEmptyState>
      );
    case 'INACTIVE':
      if (profile.data?.hiddenByReportsAt) {
        return (
          <MatchEmptyState icon={<UsersRound size={40} />} title="Profilmu sedang disembunyikan">
            Profilmu sedang ditinjau setelah ada laporan. Hubungi kami lewat halaman Kontak jika kamu merasa ini keliru.
          </MatchEmptyState>
        );
      }
      return (
        <MatchEmptyState
          icon={<UsersRound size={40} />}
          title={isPaused ? 'Pencarianmu sedang dijeda' : 'Profilmu sedang nonaktif'}
          actions={
            <Button
              variant="primary"
              isLoading={activate.isPending}
              onClick={() => activate.mutate({ active: true })}
            >
              Aktifkan
            </Button>
          }
        >
          Aktifkan profil untuk melihat dan mengirim permintaan ke teman sekamar yang cocok.
          {activate.isError && (
            <span style={{ display: 'block', marginTop: '0.5rem' }}>
              <Notice tone="error">{messageForError(activate.error)}</Notice>
            </span>
          )}
        </MatchEmptyState>
      );
    case 'COLD_START':
      return (
        <MatchEmptyState
          icon={<UsersRound size={40} />}
          title="Belum ada teman yang cocok"
          actions={
            <>
              <InviteHint />
              <ButtonLink to="/search" variant="ghost" size="md" icon={<Search size={16} />}>
                Cari kos sendiri dulu
              </ButtonLink>
            </>
          }
        >
          Belum ada mahasiswa lain yang cocok di sekitarmu. Coba lagi beberapa hari lagi, atau perluas radius dan budget di profilmu. Kenal calon teman sekamar? Ajak dia membuat profil; dia tetap harus lolos filter kalian berdua.
        </MatchEmptyState>
      );
    case 'TOO_NARROW': {
      const hint = data.widenHint;
      return (
        <MatchEmptyState
          icon={<Search size={40} />}
          title="Belum ada yang pas dengan filtermu"
          actions={
            <>
              {hint && hint.extra > 0 && (
                <Button variant="primary" onClick={() => onWiden(hint.radiusKm)}>
                  Perluas radius ke {hint.radiusKm} km: +{hint.extra} orang
                </Button>
              )}
              {hasFilters && <Button variant="outline" onClick={onClear}>Hapus filter</Button>}
            </>
          }
        >
          {hint && hint.extra > 0
            ? `Dengan radius ${hint.radiusKm} km, ada ${hint.extra} mahasiswa lagi yang bisa kamu lihat.`
            : 'Coba longgarkan filter atau ubah anggaran dan radius di profilmu.'}
        </MatchEmptyState>
      );
    }
    default:
      return null;
  }
};

export const Discover: React.FC = () => (
  <MatchingShell
    active="cari"
    title="Teman Sekamar"
    lead="Mahasiswa terverifikasi yang cocok denganmu, diurutkan berdasarkan skor kecocokan."
  >
    <DiscoverList />
  </MatchingShell>
);

const DiscoverList: React.FC = () => {
  const trpc = useTRPC();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => readFilters(params), [params]);
  const hasFilters = FILTER_KEYS.some((key) => params.has(key));
  const input: DiscoverInput = { ...filters };

  const query = useInfiniteQuery(
    trpc.matching.discover.infiniteQueryOptions(input, {
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    }),
  );

  const set = (key: string, value: string | null) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) {
          next.set(key, value);
        } else {
          next.delete(key);
        }
        return next;
      },
      { replace: true },
    );
  const clear = () =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        FILTER_KEYS.forEach((key) => next.delete(key));
        return next;
      },
      { replace: true },
    );

  const first = query.data?.pages[0];
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const shouldShowFilters =
    !first || first.emptyReason === null || first.emptyReason === 'TOO_NARROW' || hasFilters;

  let content: React.ReactNode;
  if (query.isPending) {
    content = (
      <div className="mt-grid" aria-busy="true" aria-label="Memuat kandidat">
        {Array.from({ length: PLACEHOLDER_CARD_COUNT }, (_, index) => (
          <CandidateCardSkeleton key={index} />
        ))}
      </div>
    );
  } else if (query.isError && !query.data) {
    content = (
      <ErrorState
        message={messageForError(query.error)}
        onRetry={() => void query.refetch()}
        minHeight="14rem"
      />
    );
  } else if (first?.emptyReason) {
    content = (
      <EmptyByReason
        data={first}
        hasFilters={hasFilters}
        onWiden={(radiusKm) => set('jarak', String(radiusKm))}
        onClear={clear}
      />
    );
  } else {
    content = (
      <>
        <p className="mt-help" role="status">
          {items.length} kandidat{query.hasNextPage ? ' (ada lagi)' : ''}
        </p>
        <div className="mt-grid">
          {items.map((item) => (
            <CandidateCard key={item.profileId} candidate={item} />
          ))}
        </div>
        {query.hasNextPage && (
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <Button
              variant="outline"
              size="md"
              isLoading={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              Tampilkan lagi
            </Button>
          </div>
        )}
        {query.isError && <Notice tone="error">{messageForError(query.error)}</Notice>}
      </>
    );
  }

  return (
    <div className="mt-stack">
      {shouldShowFilters && first?.emptyReason !== 'NO_PROFILE' && (
        <Filters params={params} set={set} clear={clear} active={hasFilters} />
      )}
      {content}
    </div>
  );
};
