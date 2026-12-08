import React from 'react';

import { Badge } from '../ui/Badge';
import { ButtonLink } from '../ui/Button';

interface DemoListingBannerProps {
  mirror: boolean;
  campusId?: string | null;
  campusLabel?: string | null;
}

export const DemoListingBanner: React.FC<DemoListingBannerProps> = ({
  mirror,
  campusId,
  campusLabel,
}) => {
  const hasCampusContext = Boolean(campusId && campusLabel);
  const realListingsPath = campusId
    ? `/search?campus=${encodeURIComponent(campusId)}`
    : '/search';
  const realListingsLabel = hasCampusContext
    ? `Cari kos sungguhan di sekitar ${campusLabel}`
    : 'Cari kos sungguhan';

  return (
    <div
      role="note"
      data-testid="demo-listing-banner"
      style={{
        backgroundColor: 'var(--bg-muted)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-card)',
        padding: 'var(--space-s)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: '0.5rem',
      }}
    >
      <Badge variant="subtle">{mirror ? 'Kos sungguhan' : 'Kos contoh (demo)'}</Badge>
      <p
        style={{
          margin: 0,
          fontSize: 'var(--step--1)',
          color: 'var(--text-main)',
          lineHeight: 1.5,
        }}
      >
        {mirror
          ? 'Akun demo hanya dapat mengajukan sewa, survey, dan daftar tunggu di kos contoh.'
          : 'Kos ini hanya untuk mencoba KoBo dengan akun demo. Pengajuan sewa, survey, dan daftar tunggu tidak tersedia untuk akun Anda.'}
      </p>
      {mirror ? (
        <ButtonLink to="/search" variant="primary" size="md">
          Lihat kos contoh
        </ButtonLink>
      ) : (
        <ButtonLink to={realListingsPath} variant="primary" size="md">
          {realListingsLabel}
        </ButtonLink>
      )}
    </div>
  );
};
