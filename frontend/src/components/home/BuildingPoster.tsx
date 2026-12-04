import React from 'react';
import posterUrl from '../../assets/hero-poster.webp';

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
    alt={decorative ? '' : 'Potongan gedung kos tiga lantai: kamar hangat berperabot dengan penghuni dan lampu menyala, pintu ke koridor'}
    aria-hidden={decorative || undefined}
    style={{ objectFit: 'contain' }}
  />
);
