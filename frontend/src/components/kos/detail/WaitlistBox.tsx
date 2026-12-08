import { BellRing, Hourglass, Users } from 'lucide-react';
import React, { useState } from 'react';

import type {
  MyWaitlistEntry,
  WaitlistStatusResult,
} from '../../../../../backend/src/trpc/router';
import { formatRupiah } from '../../../lib/format';
import { useSession } from '../../../lib/session';
import {
  aheadOfferNotice,
  formatTimeLeft,
  roomTypeLabel,
  useNow,
  useWaitlistActions,
} from '../../../lib/waitlist';
import { useAppStore } from '../../../store/AppContext';
import { Button } from '../../ui/Button';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { Select } from '../../ui/Select';

const ANY = '__any__';

function resolveInitialType(
  status: WaitlistStatusResult,
  initialType: string | null,
  fullTypeSet: Set<string>,
): string {
  if (status.full) {
    return initialType ?? ANY;
  }

  if (initialType && fullTypeSet.has(initialType)) {
    return initialType;
  }

  return status.fullTypes[0] ?? ANY;
}

export const QueuedCard: React.FC<{ entry: MyWaitlistEntry }> = ({ entry }) => {
  const { leave, busy } = useWaitlistActions();
  const aheadNotice = aheadOfferNotice(entry);
  const positionHeading =
    entry.position === 1 && entry.aheadOffer
      ? 'Antrean berikutnya'
      : `Anda di antrean #${entry.position}`;

  return (
    <div
      data-testid="waitlist-queued"
      style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
        <span
          aria-hidden="true"
          style={{
            width: 36,
            height: 36,
            borderRadius: 'var(--radius-btn)',
            backgroundColor: 'var(--primary-light)',
            color: 'var(--primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Hourglass size={18} />
        </span>
        <div>
          <div style={{ fontSize: 'var(--step-1)', fontWeight: 800, color: 'var(--text-main)' }}>
            {positionHeading}
          </div>
          <div style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>
            {roomTypeLabel(entry.roomType)}
          </div>
        </div>
      </div>
      {aheadNotice && (
        <p
          data-testid="waitlist-ahead-offer"
          role="status"
          style={{
            fontSize: 'var(--step--1)',
            color: 'var(--text-muted)',
            lineHeight: 1.5,
            margin: 0,
          }}
        >
          {aheadNotice}
        </p>
      )}
      <p
        style={{
          fontSize: 'var(--step--1)',
          color: 'var(--text-muted)',
          lineHeight: 1.5,
          margin: 0,
        }}
      >
        Kami kirim email saat kamar tersedia. Anda punya 24 jam untuk mengajukan sewa.
      </p>
      <Button
        variant="outline"
        size="md"
        fullWidth
        disabled={busy}
        onClick={() => void leave(entry.id)}
      >
        Keluar antrean
      </Button>
    </div>
  );
};

interface OfferBannerProps {
  entry: MyWaitlistEntry;
  onBook: (roomId: string) => void;
}

export const OfferBanner: React.FC<OfferBannerProps> = ({ entry, onBook }) => {
  const { decline, busy } = useWaitlistActions();
  const now = useNow();
  const [isConfirmingSkip, setIsConfirmingSkip] = useState(false);
  const offer = entry.offer;

  if (!offer) {
    return null;
  }

  const hasPendingApplication = entry.applicationStatus === 'PENDING';

  return (
    <div
      data-testid="waitlist-offer"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '0.65rem',
        padding: '0.9rem',
        borderRadius: 'var(--radius-sm)',
        backgroundColor: 'var(--primary-light)',
        border: '1.5px solid var(--primary)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem' }}>
        <BellRing
          size={20}
          color="var(--primary)"
          aria-hidden="true"
          style={{ flexShrink: 0, marginTop: 2 }}
        />
        <div>
          <div style={{ fontSize: 'var(--step-0)', fontWeight: 800, color: 'var(--text-main)' }}>
            Kamar {offer.roomNumber} ditawarkan untuk Anda
          </div>
          <div
            style={{
              fontSize: 'var(--step--1)',
              color: 'var(--text-muted)',
              marginTop: '0.15rem',
            }}
          >
            {formatRupiah(offer.priceMonthly)} / bulan ·{' '}
            <strong style={{ color: 'var(--primary)' }}>
              {formatTimeLeft(offer.expiresAt, now)}
            </strong>
          </div>
        </div>
      </div>
      {hasPendingApplication ? (
        <>
          <p
            role="status"
            style={{
              fontSize: 'var(--step--1)',
              fontWeight: 600,
              color: 'var(--primary)',
              lineHeight: 1.5,
              margin: 0,
            }}
          >
            Pengajuan Anda sedang ditinjau pemilik
          </p>
          <p
            style={{
              fontSize: 'var(--step--2)',
              color: 'var(--text-muted)',
              lineHeight: 1.5,
              margin: 0,
            }}
          >
            Tawaran ditahan selama pemilik meninjau pengajuan Anda.
          </p>
          <Button
            variant="outline"
            size="md"
            fullWidth
            disabled={busy}
            onClick={() => void decline(entry.id)}
          >
            Batalkan Pengajuan
          </Button>
        </>
      ) : (
        <>
          <Button
            variant="primary"
            size="lg"
            fullWidth
            disabled={busy}
            onClick={() => onBook(offer.roomId)}
          >
            Ajukan Sewa
          </Button>
          <p
            style={{
              fontSize: 'var(--step--2)',
              color: 'var(--text-muted)',
              lineHeight: 1.5,
              margin: 0,
            }}
          >
            Tawaran ditahan selama pemilik meninjau pengajuan Anda.
          </p>
          <Button
            variant="outline"
            size="md"
            fullWidth
            disabled={busy}
            onClick={() => setIsConfirmingSkip(true)}
          >
            Lewati
          </Button>
        </>
      )}
      {isConfirmingSkip && (
        <ConfirmDialog
          title="Lewati tawaran ini?"
          message={`Kamar ${offer.roomNumber} akan ditawarkan ke pengantre berikutnya dan Anda keluar dari daftar tunggu kos ini.`}
          confirmLabel="Lewati tawaran"
          danger
          busy={busy}
          onCancel={() => setIsConfirmingSkip(false)}
          onConfirm={() => {
            void decline(entry.id).finally(() => setIsConfirmingSkip(false));
          }}
        />
      )}
    </div>
  );
};

interface JoinCardProps {
  kosId: string;
  status: WaitlistStatusResult;
  initialType: string | null;
  onBack?: () => void;
}

export const JoinCard: React.FC<JoinCardProps> = ({ kosId, status, initialType, onBack }) => {
  const { me } = useSession();
  const { openAuthModal } = useAppStore();
  const { join, busy } = useWaitlistActions();
  const fullTypeSet = new Set(status.fullTypes);
  const eligibleTypes = status.full
    ? status.types
    : status.types.filter(
        (roomTypeStatus) =>
          roomTypeStatus.roomType !== null && fullTypeSet.has(roomTypeStatus.roomType),
      );
  const typeOptions = eligibleTypes.map((roomTypeStatus) => ({
    value: roomTypeStatus.roomType ?? ANY,
    label:
      roomTypeStatus.waiting > 0
        ? `${roomTypeStatus.roomType} · ${roomTypeStatus.waiting} mengantre`
        : `${roomTypeStatus.roomType}`,
  }));
  const options = status.full
    ? [{ value: ANY, label: 'Tipe apa saja' }, ...typeOptions]
    : typeOptions;
  const [roomType, setRoomType] = useState<string>(() =>
    resolveInitialType(status, initialType, fullTypeSet),
  );
  const selectedType = options.some((option) => option.value === roomType)
    ? roomType
    : (options[0]?.value ?? ANY);

  if (status.rentingHere) {
    return (
      <div
        data-testid="waitlist-join"
        style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
      >
        <div style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>
          Anda sudah menyewa kamar di kos ini, jadi tidak perlu ikut daftar tunggu.
        </div>
        {onBack && (
          <Button variant="ghost" size="sm" fullWidth onClick={onBack}>
            Lihat kamar yang tersedia
          </Button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="waitlist-join"
      style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
        <span
          aria-hidden="true"
          style={{
            width: 36,
            height: 36,
            borderRadius: 'var(--radius-btn)',
            backgroundColor: 'var(--status-overdue-bg)',
            color: 'var(--status-overdue-text)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Users size={18} />
        </span>
        <div>
          <div style={{ fontSize: 'var(--step-1)', fontWeight: 800, color: 'var(--text-main)' }}>
            {status.full ? 'Kamar Penuh' : 'Tipe Ini Penuh'}
          </div>
          <div style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>
            Antre dulu, Anda dapat giliran sesuai nomor antrean.
          </div>
        </div>
      </div>
      <Select
        label="Tipe kamar yang dicari"
        value={selectedType}
        onChange={(event) => setRoomType(event.target.value)}
        options={options}
      />
      <Button
        variant="primary"
        size="lg"
        fullWidth
        disabled={busy || (!status.full && options.length === 0)}
        onClick={() => {
          if (!me) {
            return openAuthModal();
          }

          const targetRoomType = selectedType === ANY ? null : selectedType;
          void join(kosId, targetRoomType);
        }}
      >
        Ikut Daftar Tunggu
      </Button>
      {onBack && (
        <Button variant="ghost" size="sm" fullWidth onClick={onBack}>
          Lihat kamar yang tersedia
        </Button>
      )}
    </div>
  );
};
