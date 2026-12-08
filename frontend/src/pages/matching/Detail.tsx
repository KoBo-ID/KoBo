import { LIFESTYLE_KEYS, LIFESTYLE_LABEL, LIFESTYLE_VALUE_LABEL } from '@kobo/shared/domain';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Flag } from 'lucide-react';
import React, { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { BlockButton } from '../../components/matching/BlockButton';
import { MatchEmptyState } from '../../components/matching/EmptyState';
import { MatchingShell } from '../../components/matching/MatchingShell';
import { ReportDialog } from '../../components/matching/ReportDialog';
import { RequestButton } from '../../components/matching/RequestButton';
import { ScoreBadge, ScoreBreakdown } from '../../components/matching/ScoreBreakdown';
import { Button, ButtonLink } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/QueryState';
import { Skeleton } from '../../components/ui/Skeleton';
import { messageForError } from '../../lib/errors';
import {
  activeAgo,
  AGE_BAND_LABEL,
  formatBudget,
  formatKm,
  formatMoveIn,
  GENDER_LABEL,
  KOS_TYPE_LABEL,
  MATCH_BASE,
} from '../../lib/matching';
import { isNotFound } from '../../lib/queryErrors';
import { useTRPC } from '../../lib/trpc';
import '../../styles/matching.css';

export const Detail: React.FC = () => (
  <MatchingShell active="cari" title="Profil teman sekamar">
    <DetailBody />
  </MatchingShell>
);

const DetailBody: React.FC = () => {
  const { id = '' } = useParams();
  const trpc = useTRPC();
  const navigate = useNavigate();
  const [isReporting, setIsReporting] = useState(false);
  const detailQuery = useQuery({
    ...trpc.matching.detail.queryOptions({ profileId: id }),
    retry: false,
  });

  const back = (
    <Link
      to={MATCH_BASE}
      className="mt-help"
      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
    >
      <ArrowLeft size={14} aria-hidden="true" />
      Kembali ke pencarian
    </Link>
  );

  if (detailQuery.isPending) {
    return (
      <div className="mt-stack" aria-busy="true" aria-label="Memuat profil">
        <Skeleton height="6rem" borderRadius="var(--radius-lg)" />
        <Skeleton height="14rem" borderRadius="var(--radius-lg)" />
      </div>
    );
  }
  if (detailQuery.isError) {
    if (isNotFound(detailQuery.error)) {
      return (
        <div className="mt-stack">
          {back}
          <MatchEmptyState
            title="Profil tidak tersedia"
            actions={
              <ButtonLink to={MATCH_BASE} variant="primary">
                Kembali ke pencarian
              </ButtonLink>
            }
          >
            Profil ini tidak bisa dilihat saat ini. Coba lihat kandidat lainnya.
          </MatchEmptyState>
        </div>
      );
    }

    return (
      <ErrorState
        message={messageForError(detailQuery.error)}
        onRetry={() => void detailQuery.refetch()}
        minHeight="14rem"
      />
    );
  }

  const candidate = detailQuery.data;

  return (
    <div className="mt-stack">
      {back}
      <section className="mt-card mt-stack" aria-labelledby="det-name">
        <div className="mt-card__top">
          <div style={{ minWidth: 0 }}>
            <h2 id="det-name" className="mt-card__name" style={{ fontSize: 'var(--step-2)' }}>
              {candidate.displayName}
            </h2>
            <div className="mt-card__sub">
              {GENDER_LABEL[candidate.gender]}, {AGE_BAND_LABEL(candidate.ageBand)}
              {candidate.campusLabel ? ` | ${candidate.campusLabel}` : ''}
            </div>
            <div className="mt-card__sub">{activeAgo(candidate.lastActiveAt)}</div>
          </div>
          <ScoreBadge match={candidate.match} />
        </div>
        {candidate.intro ? (
          <p style={{ lineHeight: 1.6, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
            {candidate.intro}
          </p>
        ) : (
          <p className="mt-muted">Belum menulis perkenalan.</p>
        )}
        <RequestButton candidate={candidate} />
      </section>

      <section className="mt-card" aria-labelledby="det-score">
        <h2 id="det-score" className="mt-section-title">Kenapa cocok</h2>
        <ScoreBreakdown match={candidate.match} />
      </section>

      <section className="mt-card" aria-labelledby="det-sewa">
        <h2 id="det-sewa" className="mt-section-title">Rencana sewa</h2>
        <dl className="mt-defs">
          <div>
            <dt>Anggaran per bulan</dt>
            <dd>{formatBudget(candidate.budgetMin, candidate.budgetMax)}</dd>
          </div>
          <div><dt>Area</dt><dd>{candidate.anchorLabel} (radius {candidate.radiusKm} km)</dd></div>
          <div><dt>Jarak dari lokasimu</dt><dd>{formatKm(candidate.distanceKm)}</dd></div>
          <div><dt>Tanggal pindah</dt><dd>{formatMoveIn(candidate.moveInDate)}</dd></div>
          <div><dt>Durasi</dt><dd>{candidate.durationMonths} bulan</dd></div>
          <div><dt>Tipe kos</dt><dd>{KOS_TYPE_LABEL[candidate.kosType]}</dd></div>
          <div><dt>Satu kamar untuk</dt><dd>{candidate.roomShare} orang</dd></div>
        </dl>
      </section>

      <section className="mt-card" aria-labelledby="det-gaya">
        <h2 id="det-gaya" className="mt-section-title">Gaya hidup</h2>
        <dl className="mt-defs">
          {LIFESTYLE_KEYS.map((lifestyleKey) => {
            const labels = LIFESTYLE_VALUE_LABEL[lifestyleKey] as Record<string, string>;
            const value = candidate[lifestyleKey];
            return (
              <div key={lifestyleKey}>
                <dt>{LIFESTYLE_LABEL[lifestyleKey]}</dt>
                <dd>{labels[value] ?? value}</dd>
              </div>
            );
          })}
        </dl>
      </section>

      <div className="mt-row">
        <Button
          variant="outline"
          size="sm"
          icon={<Flag size={14} />}
          onClick={() => setIsReporting(true)}
        >
          Laporkan
        </Button>
        <BlockButton
          profileId={candidate.profileId}
          displayName={candidate.displayName}
          onBlocked={() => navigate(MATCH_BASE)}
        />
      </div>
      {isReporting && (
        <ReportDialog
          profileId={candidate.profileId}
          displayName={candidate.displayName}
          connectionId={candidate.connectionId ?? undefined}
          onClose={() => setIsReporting(false)}
        />
      )}
    </div>
  );
};
