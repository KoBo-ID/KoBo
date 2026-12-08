import { useQuery } from '@tanstack/react-query';
import React from 'react';

import { useTRPC } from '../../../lib/trpc';
import { kosCardToKos } from '../../../utils/kosCard';
import { ListingCard } from '../ListingCard';

interface RelatedKosProps {
  kosId: string;
  campusId: string;
  city: string;
  campusName: string;
}

const MAX_RELATED_KOS = 3;
const RANK_SAME_CAMPUS = 0;
const RANK_SAME_CITY = 1;
const RANK_UNRELATED = 2;

export const RelatedKos: React.FC<RelatedKosProps> = ({
  kosId,
  campusId,
  city,
  campusName,
}) => {
  const trpc = useTRPC();
  const { data } = useQuery(trpc.kos.list.queryOptions());
  const headingId = React.useId();

  const otherCards = (data ?? []).filter((card) => card.id !== kosId);

  const getRelevanceRank = (card: (typeof otherCards)[number]): number => {
    if (campusId && card.nearestCampusId === campusId) {
      return RANK_SAME_CAMPUS;
    }

    if (card.city === city) {
      return RANK_SAME_CITY;
    }

    return RANK_UNRELATED;
  };

  const relatedCards = otherCards.filter((card) => getRelevanceRank(card) < RANK_UNRELATED);
  const sortedCards = relatedCards.sort(
    (first, second) => getRelevanceRank(first) - getRelevanceRank(second),
  );
  const picks = sortedCards.slice(0, MAX_RELATED_KOS);

  if (picks.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId}>
      <div className="section-head">
        <h2 id={headingId} className="section-title">
          {campusName ? `Kos lain dekat ${campusName}` : 'Kos lain di sekitar'}
        </h2>
      </div>
      <div className="detail-related">
        {picks.map((card) => (
          <ListingCard key={card.id} kos={kosCardToKos(card)} />
        ))}
      </div>
    </section>
  );
};
