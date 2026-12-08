import React from 'react';

import posterUrl from '../../assets/hero-poster.webp';

const POSTER_ALT_TEXT =
  'Potongan gedung kos tiga lantai: kamar hangat berperabot dengan penghuni dan lampu menyala, pintu ke koridor';

interface BuildingPosterProps {
  className?: string;
  decorative?: boolean;
}

export const BuildingPoster: React.FC<BuildingPosterProps> = ({ className, decorative }) => (
  <img
    src={posterUrl}
    className={className}
    width={1428}
    height={952}
    decoding="async"
    alt={decorative ? '' : POSTER_ALT_TEXT}
    aria-hidden={decorative || undefined}
    style={{ objectFit: 'contain' }}
  />
);
