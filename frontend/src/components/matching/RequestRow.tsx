import type { PartnerRequestStatusName, PartnerRequestView } from '@kobo/shared/types';
import React from 'react';
import { Link } from 'react-router-dom';

import { AGE_BAND_LABEL, formatChatTime, MATCH_BASE } from '../../lib/matching';
import { Button } from '../ui/Button';
import { ScoreBadge } from './ScoreBreakdown';

import '../../styles/matching.css';
import '../../styles/matching-chat.css';

function getStatusLabel(status: PartnerRequestStatusName, direction: 'sent' | 'received'): string {
  switch (status) {
    case 'PENDING':
      return 'Menunggu jawaban';
    case 'ACCEPTED':
      return 'Diterima';
    case 'DECLINED':
      return direction === 'sent' ? 'Tidak dilanjutkan' : 'Kamu tolak';
    case 'CANCELLED':
      return 'Dibatalkan';
    default:
      return 'Kedaluwarsa';
  }
}

function getStatusTone(status: PartnerRequestStatusName): 'wait' | 'ok' | 'off' {
  if (status === 'PENDING') {
    return 'wait';
  }
  if (status === 'ACCEPTED') {
    return 'ok';
  }
  return 'off';
}

interface RequestRowProps {
  request: PartnerRequestView;
  busy: boolean;
  onAccept: (id: string) => void;
  onDecline: (id: string) => void;
  onCancel: (id: string) => void;
}

export const RequestRow: React.FC<RequestRowProps> = ({
  request,
  busy,
  onAccept,
  onDecline,
  onCancel,
}) => {
  const isPending = request.status === 'PENDING';
  const statusTone = getStatusTone(request.status);
  const partnerName = request.partner.profileId && !request.partner.deleted ? (
    <Link to={`${MATCH_BASE}/p/${request.partner.profileId}`} className="mc-link">
      {request.partner.displayName}
    </Link>
  ) : (
    <span>{request.partner.displayName}</span>
  );

  return (
    <li className="mt-card mc-req" data-status={request.status}>
      <div className="mt-card__top">
        <div style={{ minWidth: 0 }}>
          <div className="mt-card__name">{partnerName}</div>
          <div className="mt-card__sub">
            {request.partner.ageBand ? `${AGE_BAND_LABEL(request.partner.ageBand)} · ` : ''}
            {request.direction === 'received' ? 'Diterima' : 'Dikirim'}{' '}
            {formatChatTime(request.createdAt)}
          </div>
        </div>
        {request.match && <ScoreBadge match={request.match} />}
      </div>
      {request.message && <p className="mc-quote">{request.message}</p>}
      <div className="mt-row">
        <span className="mc-tag" data-tone={statusTone}>
          {getStatusLabel(request.status, request.direction)}
        </span>
        {isPending && (
          <span className="mt-help">Kedaluwarsa {formatChatTime(request.expiresAt)}</span>
        )}
      </div>
      {isPending && request.direction === 'received' && request.blockedByCap && (
        <p className="mt-help" role="note">
          Kamu sudah mencapai batas koneksi. Akhiri satu koneksi dulu di{' '}
          <Link to={`${MATCH_BASE}/pesan`} className="mc-link">Pesan</Link>, lalu terima permintaan
          ini.
        </p>
      )}
      {isPending && (
        <div className="mt-row">
          {request.direction === 'received' ? (
            <>
              <Button
                size="sm"
                variant="primary"
                disabled={busy || request.blockedByCap}
                onClick={() => onAccept(request.id)}
              >
                Terima
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onDecline(request.id)}
              >
                Tolak
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onCancel(request.id)}
            >
              Batalkan
            </Button>
          )}
        </div>
      )}
      {request.status === 'ACCEPTED' && (
        <div>
          <Link to={`${MATCH_BASE}/pesan`} className="mc-link">Buka Pesan</Link>
        </div>
      )}
    </li>
  );
};
