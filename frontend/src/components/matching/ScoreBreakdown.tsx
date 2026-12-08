import { MATCH_BAND_LABEL } from '@kobo/shared/domain';
import type { MatchScoreView } from '@kobo/shared/types';
import React from 'react';

import { PART_LABEL } from '../../lib/matching';
import '../../styles/matching.css';

export const ScoreBadge: React.FC<{ match: MatchScoreView }> = ({ match }) => (
  <span className="mt-score" data-band={match.band}>
    <span className="mt-score__num">{match.score}%</span>
    <span className="mt-score__band">
      {MATCH_BAND_LABEL[match.band]}
      {match.approximate ? ' (perkiraan)' : ''}
    </span>
  </span>
);

export const ScoreBreakdown: React.FC<{ match: MatchScoreView; compact?: boolean }> = ({
  match,
  compact = false,
}) => {
  if (compact) {
    const sorted = [...match.parts].sort(
      (left, right) => right.points / right.max - left.points / left.max,
    );
    const topFactors = sorted.slice(0, 2);

    return (
      <ul className="mt-mini" aria-label="Rincian singkat skor">
        {topFactors.map((part) => (
          <li key={part.key}>
            <span>{PART_LABEL[part.key] ?? part.key}</span>
            <span className="mt-mini__pts">{part.points}/{part.max}</span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div>
      <ul className="mt-parts" aria-label="Rincian skor kecocokan">
        {match.parts.map((part) => {
          const widthPercent =
            part.max > 0 ? Math.min(100, (part.points / part.max) * 100) : 0;

          return (
            <li key={part.key}>
              <div className="mt-part__head">
                <span>{PART_LABEL[part.key] ?? part.key}</span>
                <span className="mt-part__pts">{part.points} dari {part.max} poin</span>
              </div>
              <span className="mt-bar" aria-hidden="true">
                <span style={{ width: `${widthPercent}%` }} />
              </span>
              <span className="mt-part__why">{part.reason}</span>
            </li>
          );
        })}
      </ul>
      {match.approximate && (
        <p className="mt-help" style={{ marginTop: 'var(--space-xs)' }}>
          Skor ini perkiraan: gaya hidup belum banyak diisi, jadi bagian itu dinilai netral. Makin lengkap profil kalian, makin akurat.
        </p>
      )}
    </div>
  );
};
