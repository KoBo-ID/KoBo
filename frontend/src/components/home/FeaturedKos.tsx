import { useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import React from 'react';

import { useTRPC } from '../../lib/trpc';
import { Kos } from '../../types';
import { kosCardToKos } from '../../utils/kosCard';
import { KosCardSkeleton } from '../kos/KosCardSkeleton';
import { ListingCard } from '../kos/ListingCard';
import { Button, ButtonLink } from '../ui/Button';

const FEATURED_KOS_LIMIT = 4;
const SKELETON_INDICES = [0, 1, 2, 3];

interface FeaturedKosProps {
  onOpenSurvey: (kos: Kos) => void;
}

export const FeaturedKos: React.FC<FeaturedKosProps> = ({ onOpenSurvey }) => {
  const trpc = useTRPC();
  const { data, isPending, isError, refetch } = useQuery(trpc.kos.list.queryOptions());
  const kosList = React.useMemo(() => (data ?? []).map(kosCardToKos), [data]);
  const featuredKos = React.useMemo(() => {
    const seenCities = new Set<string>();
    const uniqueByCity: Kos[] = [];
    const remaining: Kos[] = [];

    for (const kos of kosList) {
      if (!seenCities.has(kos.city)) {
        seenCities.add(kos.city);
        uniqueByCity.push(kos);
      } else {
        remaining.push(kos);
      }
    }

    return [...uniqueByCity, ...remaining].slice(0, FEATURED_KOS_LIMIT);
  }, [kosList]);

  return (
    <section className="app-container">
      <div className="featured-head">
        <h2 className="featured-head__title">Kos yang bisa Anda survey</h2>
        <ButtonLink
          to="/search"
          variant="outline"
          size="sm"
          icon={<ArrowRight size={16} />}
          iconPosition="right"
        >
          Lanjut Melihat
        </ButtonLink>
      </div>

      {isError ? (
        <div
          role="alert"
          style={{
            minHeight: '20rem',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '1rem',
            textAlign: 'center',
            color: 'var(--text-muted)',
          }}
        >
          <span>Gagal memuat daftar kos. Periksa koneksi Anda lalu coba lagi.</span>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            Coba Lagi
          </Button>
        </div>
      ) : (
        <div className="kobo-featured-grid" aria-busy={isPending}>
          {isPending
            ? SKELETON_INDICES.map((skeletonIndex) => <KosCardSkeleton key={skeletonIndex} />)
            : featuredKos.map((kos) => (
                <ListingCard key={kos.id} kos={kos} onOpenSurvey={onOpenSurvey} />
              ))}
        </div>
      )}
    </section>
  );
};
