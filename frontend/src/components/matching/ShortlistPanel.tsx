import { useMutation, useQuery } from '@tanstack/react-query';
import { Copy, Trash2 } from 'lucide-react';
import React, { useId, useState } from 'react';
import { Link } from 'react-router-dom';

import { messageForError } from '../../lib/errors';
import { formatRupiah } from '../../lib/format';
import { refusalMessage, useInvalidateMatching } from '../../lib/matching';
import { useTRPC } from '../../lib/trpc';
import { Button, ButtonLink } from '../ui/Button';
import { Notice } from '../ui/Notice';
import { ErrorState } from '../ui/QueryState';
import { Skeleton } from '../ui/Skeleton';
import { MatchEmptyState } from './EmptyState';

import '../../styles/matching-chat.css';
import '../../styles/matching.css';

interface ShareableSummary {
  type: string;
  priceMonthly: number;
  pricePerPerson: number | null;
}

function formatShareableSummary(shareable: ShareableSummary): string {
  const perPersonPrice = shareable.pricePerPerson ?? Math.round(shareable.priceMonthly / 2);
  const formattedPerPerson = formatRupiah(perPersonPrice);
  const formattedMonthly = formatRupiah(shareable.priceMonthly);

  return ` · ${shareable.type} · ${formattedPerPerson} / orang (${formattedMonthly} / kamar)`;
}

interface ShortlistPanelProps {
  connectionId: string;
  live: boolean;
}

export const ShortlistPanel: React.FC<ShortlistPanelProps> = ({ connectionId, live }) => {
  const trpc = useTRPC();
  const invalidate = useInvalidateMatching();
  const list = useQuery({
    ...trpc.matching.shortlist.list.queryOptions({ connectionId }),
    retry: false,
  });
  const [hasConsent, setHasConsent] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const consentId = useId();
  const note = useQuery({
    ...trpc.matching.shortlist.applicationNoteFor.queryOptions({ connectionId }),
    enabled: hasConsent,
    retry: false,
  });
  const remove = useMutation({
    ...trpc.matching.shortlist.remove.mutationOptions(),
    onSuccess: () => {
      setActionError(null);
      void invalidate();
    },
    onError: (caughtError) => setActionError(refusalMessage(caughtError)),
  });

  const copyNote = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setIsCopied(true);
    } catch {
      setIsCopied(false);
    }
  };

  if (list.isPending) {
    return (
      <div className="mt-stack" aria-busy="true" aria-label="Memuat daftar kos">
        <Skeleton height="5rem" borderRadius="var(--radius-lg)" />
      </div>
    );
  }

  if (list.isError) {
    return (
      <ErrorState
        message={messageForError(list.error)}
        onRetry={() => void list.refetch()}
        minHeight="8rem"
      />
    );
  }

  const entries = list.data;
  const emptyHint = live
    ? 'Tambahkan kos dari saran di bawah. Kalian berdua bisa melihat dan mengubah daftar ini.'
    : 'Tidak ada kos di daftar ini.';

  return (
    <div className="mt-stack">
      {!live && (
        <Notice tone="error">
          Koneksi ini sudah berakhir, jadi daftar kos dibekukan. Kamu masih bisa melihatnya, tapi
          tidak mengubahnya.
        </Notice>
      )}
      {actionError && <Notice tone="error">{actionError}</Notice>}
      {entries.length === 0 ? (
        <MatchEmptyState title="Daftar kos bersama masih kosong">
          {emptyHint}
        </MatchEmptyState>
      ) : (
        <ul className="mc-reqlist">
          {entries.map((entry) => (
            <li key={entry.kosId} className="mt-card mc-kos">
              <div className="mt-card__top">
                <div style={{ minWidth: 0 }}>
                  <Link to={`/kos/${entry.kosId}`} className="mt-card__name mc-link">
                    {entry.name}
                  </Link>
                  <div className="mt-card__sub">
                    {entry.district}, {entry.city}
                    {entry.shareable && formatShareableSummary(entry.shareable)}
                  </div>
                </div>
              </div>
              <p className={entry.shareable ? 'mt-help' : 'mt-help mt-muted'}>
                {entry.shareable ? 'Bisa berdua' : 'Belum ada kamar kosong untuk berdua'}
                {' · '}Ditambahkan oleh {entry.addedBy === 'Kamu' ? 'kamu' : entry.addedBy}
              </p>
              <div className="mt-row">
                {entry.shareable ? (
                  <ButtonLink
                    to={`/kos/${entry.kosId}?room=${encodeURIComponent(entry.shareable.roomId)}`}
                    size="sm"
                    variant="primary"
                  >
                    Lamar kamar ini
                  </ButtonLink>
                ) : (
                  <ButtonLink to={`/kos/${entry.kosId}`} size="sm" variant="outline">
                    Lihat kos
                  </ButtonLink>
                )}
                {live && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 size={14} />}
                    disabled={remove.isPending}
                    onClick={() => {
                      setActionError(null);
                      remove.mutate({ connectionId, kosId: entry.kosId });
                    }}
                    aria-label={`Hapus ${entry.name} dari daftar`}
                  >
                    Hapus
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <p className="mt-help">Setiap mahasiswa melamar sendiri; pemilik memutuskan tiap pelamar.</p>

      {entries.length > 0 && (
        <div className="mt-card mt-stack">
          <label htmlFor={consentId} className="mc-consent">
            <input
              id={consentId}
              type="checkbox"
              checked={hasConsent}
              onChange={(event) => {
                setHasConsent(event.target.checked);
                setIsCopied(false);
              }}
            />
            <span>
              Sertakan nama calon teman sekamar di catatan lamaranku. Pemilik kos akan membacanya.
            </span>
          </label>
          {hasConsent && note.isPending && <Skeleton height="2.5rem" />}
          {hasConsent && note.isError && (
            <Notice tone="error">{messageForError(note.error)}</Notice>
          )}
          {hasConsent && note.data && (
            <div className="mt-stack">
              <p className="mc-quote" data-testid="application-note">{note.data.note}</p>
              <div className="mt-row">
                <Button
                  size="sm"
                  variant="outline"
                  icon={<Copy size={14} />}
                  onClick={() => void copyNote(note.data.note)}
                >
                  Salin catatan
                </Button>
                <span className="mt-help" role="status">
                  {isCopied
                    ? 'Tersalin. Tempel di kolom catatan saat melamar.'
                    : 'Tempel di kolom catatan saat melamar.'}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
