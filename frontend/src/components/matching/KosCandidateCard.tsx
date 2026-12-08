import type { KosCandidate } from '@kobo/shared/types';
import { Check, Plus } from 'lucide-react';
import React from 'react';
import { Link } from 'react-router-dom';

import { formatRupiah } from '../../lib/format';
import { Button } from '../ui/Button';

import '../../styles/matching.css';
import '../../styles/matching-chat.css';

interface KosCandidateCardProps {
  candidate: KosCandidate;
  onAdd: (kosId: string) => void;
  adding: boolean;
  disabled: boolean;
}

export const KosCandidateCard: React.FC<KosCandidateCardProps> = ({
  candidate,
  onAdd,
  adding,
  disabled,
}) => {
  const priceUnitLabel = candidate.priceUnit === 'PER_ORANG'
    ? '/ orang / bulan'
    : '/ kamar / bulan';
  const capacityLabel = candidate.status === 'SHAREABLE'
    ? 'Bisa berdua'
    : 'Kapasitas belum diketahui · Tanyakan pemilik';
  return (
    <li className="mt-card mc-kos">
      <div className="mt-card__top">
        <div style={{ minWidth: 0 }}>
          <Link to={`/kos/${candidate.kosId}`} className="mt-card__name mc-link">
            {candidate.name}
          </Link>
          <div className="mt-card__sub">{candidate.district}, {candidate.city}</div>
        </div>
        <strong className="mc-price">
          {formatRupiah(candidate.price)}
          <span className="mt-small mt-muted"> {priceUnitLabel}</span>
        </strong>
      </div>
      <p className="mt-help">{capacityLabel}</p>
      <div className="mt-row">
        {candidate.inShortlist ? (
          <span className="mc-tag" data-tone="ok">
            <Check size={12} aria-hidden="true" /> Sudah di daftar
          </span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            icon={<Plus size={14} />}
            isLoading={adding}
            disabled={disabled || adding}
            onClick={() => onAdd(candidate.kosId)}
          >
            Tambah
          </Button>
        )}
      </div>
    </li>
  );
};
