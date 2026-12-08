import { Hourglass } from 'lucide-react';
import React from 'react';
import { Link, useNavigate } from 'react-router-dom';

import {
  aheadOfferNotice,
  queueLabel,
  roomTypeLabel,
  useMyWaitlist,
  useWaitlistActions,
  WAITLIST_STATUS_LABEL,
} from '../../lib/waitlist';
import { OfferBanner } from '../kos/detail/WaitlistBox';
import { Button } from '../ui/Button';
import { SafeImage } from '../ui/SafeImage';

export const WaitlistSection: React.FC = () => {
  const navigate = useNavigate();
  const mine = useMyWaitlist();
  const { leave, busy } = useWaitlistActions();
  const entries = mine.data ?? [];
  const live = entries.filter((entry) => entry.status === 'WAITING' || entry.status === 'OFFERED');
  const history = entries.filter(
    (entry) => entry.status !== 'WAITING' && entry.status !== 'OFFERED',
  );

  if (live.length === 0 && history.length === 0) {
    return null;
  }

  return (
    <section
      aria-labelledby="waitlist-title"
      style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}
    >
      <h2
        id="waitlist-title"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
          fontSize: 'var(--step-1)',
          fontWeight: 700,
        }}
      >
        <Hourglass size={18} color="var(--primary)" aria-hidden="true" />
        Daftar Tunggu
      </h2>

      {live.map((entry) => (
        <div
          key={entry.id}
          data-testid="waitlist-entry"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderRadius: 'var(--radius-card)',
            border: '1px solid var(--border-subtle)',
            boxShadow: 'var(--shadow-xs)',
            padding: '1.1rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.85rem',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.75rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.9rem' }}>
              {entry.kos.image && (
                <SafeImage
                  iconSize={20}
                  src={entry.kos.image}
                  alt={entry.kos.name}
                  style={{
                    width: 56,
                    height: 56,
                    borderRadius: 'var(--radius-md)',
                    objectFit: 'cover',
                    flexShrink: 0,
                  }}
                />
              )}
              <div>
                <Link
                  to={`/kos/${entry.kos.id}`}
                  style={{ fontSize: 'var(--step-0)', fontWeight: 800, color: 'var(--text-main)' }}
                >
                  {entry.kos.name}
                </Link>
                <p
                  style={{
                    fontSize: 'var(--step--1)',
                    color: 'var(--text-muted)',
                    marginTop: '0.15rem',
                  }}
                >
                  {roomTypeLabel(entry.roomType)}
                  {entry.status === 'WAITING' && (
                    <>
                      {' · '}
                      <strong style={{ color: 'var(--primary)' }}>{queueLabel(entry)}</strong>
                    </>
                  )}
                </p>
                {aheadOfferNotice(entry) && (
                  <p
                    data-testid="waitlist-ahead-offer"
                    role="status"
                    style={{
                      fontSize: 'var(--step--1)',
                      color: 'var(--text-muted)',
                      lineHeight: 1.5,
                      marginTop: '0.35rem',
                    }}
                  >
                    {aheadOfferNotice(entry)}
                  </p>
                )}
              </div>
            </div>
            {entry.status === 'WAITING' && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void leave(entry.id)}
              >
                Keluar antrean
              </Button>
            )}
          </div>
          {entry.status === 'OFFERED' && (
            <OfferBanner
              entry={entry}
              onBook={(roomId) => navigate(`/checkout/${entry.kos.id}?room=${roomId}&duration=1`)}
            />
          )}
        </div>
      ))}

      {history.length > 0 && (
        <details>
          <summary
            style={{
              cursor: 'pointer',
              fontSize: 'var(--step--1)',
              fontWeight: 600,
              color: 'var(--text-muted)',
            }}
          >
            Riwayat daftar tunggu ({history.length})
          </summary>
          <ul
            style={{
              listStyle: 'none',
              margin: '0.6rem 0 0',
              padding: 0,
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-card)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            {history.map((entry, index) => (
              <li
                key={entry.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                  flexWrap: 'wrap',
                  padding: '0.7rem 1rem',
                  fontSize: 'var(--step--1)',
                  borderTop: index === 0 ? 'none' : '1px solid var(--border-subtle)',
                }}
              >
                <span>
                  <strong>{entry.kos.name}</strong> · {roomTypeLabel(entry.roomType)}
                </span>
                <span style={{ color: 'var(--text-muted)' }}>
                  {WAITLIST_STATUS_LABEL[entry.status]}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
};
