import type { MatchCandidate } from '@kobo/shared/types';
import { CalendarDays, GraduationCap, MapPin } from 'lucide-react';
import React from 'react';
import { Link } from 'react-router-dom';

import {
  AGE_BAND_LABEL,
  formatKm,
  formatMoveIn,
  GENDER_LABEL,
  MATCH_BASE,
} from '../../lib/matching';
import { Badge } from '../ui/Badge';
import { ScoreBadge, ScoreBreakdown } from './ScoreBreakdown';

import '../../styles/matching.css';

const RELATION_LABELS: Record<MatchCandidate['relation'], string | null> = {
  NONE: null,
  REQUEST_SENT: 'Permintaan terkirim',
  REQUEST_RECEIVED: 'Mengajakmu',
  CONNECTED: 'Terhubung',
};

export const CandidateCard: React.FC<{ candidate: MatchCandidate }> = ({ candidate }) => {
  const relationLabel = RELATION_LABELS[candidate.relation];
  return (
    <Link to={`${MATCH_BASE}/p/${candidate.profileId}`} className="mt-card mt-card--link">
      <div className="mt-card__top">
        <div style={{ minWidth: 0 }}>
          <div className="mt-card__name">{candidate.displayName}</div>
          <div className="mt-card__sub">
            {GENDER_LABEL[candidate.gender]}, {AGE_BAND_LABEL(candidate.ageBand)}
          </div>
        </div>
        <ScoreBadge match={candidate.match} />
      </div>
      <div className="mt-facts">
        {candidate.campusLabel && (
          <span>
            <GraduationCap size={14} aria-hidden="true" />
            {candidate.campusLabel}
          </span>
        )}
        <span>
          <MapPin size={14} aria-hidden="true" />
          {formatKm(candidate.distanceKm)} dari lokasimu
        </span>
        <span>
          <CalendarDays size={14} aria-hidden="true" />
          Pindah {formatMoveIn(candidate.moveInDate)}
        </span>
      </div>
      <ScoreBreakdown match={candidate.match} compact />
      {relationLabel && (
        <div>
          <Badge variant="booking" size="sm">{relationLabel}</Badge>
        </div>
      )}
    </Link>
  );
};

export const CandidateCardSkeleton: React.FC = () => (
  <div className="mt-card" aria-hidden="true" style={{ minHeight: '11rem' }}>
    <div
      className="skeleton"
      style={{ height: '1.4rem', width: '55%', marginBottom: '0.6rem' }}
    />
    <div
      className="skeleton"
      style={{ height: '0.9rem', width: '80%', marginBottom: '0.5rem' }}
    />
    <div className="skeleton" style={{ height: '0.9rem', width: '65%' }} />
  </div>
);
