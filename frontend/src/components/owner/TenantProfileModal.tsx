import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, Phone, ShieldAlert, Star } from 'lucide-react';
import React from 'react';

import { messageForError } from '../../lib/errors';
import { useTRPC } from '../../lib/trpc';
import { Modal } from '../ui/Modal';
import { Notice } from '../ui/Notice';
import { Skeleton } from '../ui/Skeleton';

type TenantProfileTarget =
  | { kosId: string; applicationId: string; tenancyId?: undefined }
  | { kosId: string; tenancyId: string; applicationId?: undefined };

interface TenantProfileModalProps {
  target: TenantProfileTarget;
  onClose: () => void;
}

const ROW_STYLE: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '9rem minmax(0, 1fr)',
  columnGap: '1rem',
  alignItems: 'baseline',
  fontSize: 'var(--step--1)',
};

const LABEL_STYLE: React.CSSProperties = {
  color: 'var(--text-muted)',
};

function getHiddenFieldText(isAccepted: boolean, emptyLabel: string): string {
  return isAccepted ? emptyLabel : 'Terbuka setelah disetujui';
}

function formatPaymentSummary(payments: {
  onTime: number;
  late: number;
  overdue: number;
}): string {
  const totalInvoices = payments.onTime + payments.late + payments.overdue;

  if (totalInvoices === 0) {
    return 'Belum ada riwayat tagihan';
  }

  const overdueSuffix = payments.overdue ? `, ${payments.overdue} menunggak` : '';

  return `${payments.onTime} tepat waktu, ${payments.late} terlambat${overdueSuffix}`;
}

export const TenantProfileModal: React.FC<TenantProfileModalProps> = ({ target, onClose }) => {
  const trpc = useTRPC();
  const profileQuery = useQuery({
    ...trpc.owner.tenant.tenantProfile.queryOptions(target),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const profile = profileQuery.data;
  const modalSubtitle = profile?.accepted === false
    ? 'Data lain terbuka setelah pengajuan disetujui.'
    : undefined;

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Profil penyewa"
      subtitle={modalSubtitle}
      maxWidth="sm"
    >
      {profileQuery.isPending && <Skeleton width="100%" height="9rem" />}
      {profileQuery.isError && <Notice tone="error">{messageForError(profileQuery.error)}</Notice>}
      {profile && (
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}
          data-testid="tenant-profile"
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <strong style={{ fontSize: 'var(--step-1)' }}>{profile.name}</strong>
            {profile.campusVerified && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.25rem',
                  color: 'var(--primary)',
                  fontSize: 'var(--step--2)',
                  fontWeight: 700,
                }}
              >
                <BadgeCheck size={14} aria-hidden="true" /> Mahasiswa terverifikasi
              </span>
            )}
          </div>
          <div style={ROW_STYLE}>
            <span style={LABEL_STYLE}>Kampus</span>
            <span>{profile.campus ?? 'Belum diisi'}</span>
          </div>
          <div style={ROW_STYLE}>
            <span style={LABEL_STYLE}>WhatsApp</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              {profile.phone ? (
                <>
                  <Phone size={14} aria-hidden="true" />
                  {profile.phone}
                </>
              ) : (
                <span style={LABEL_STYLE}>
                  {getHiddenFieldText(profile.accepted, 'Belum diisi')}
                </span>
              )}
            </span>
          </div>
          <div style={ROW_STYLE}>
            <span style={LABEL_STYLE}>Kontak darurat</span>
            {profile.emergencyContact ? (
              <span>
                {profile.emergencyContact.name} ({profile.emergencyContact.relation}),{' '}
                {profile.emergencyContact.phone}
              </span>
            ) : (
              <span style={LABEL_STYLE}>
                {getHiddenFieldText(profile.accepted, 'Belum diisi atau tidak diizinkan')}
              </span>
            )}
          </div>
          <div style={ROW_STYLE}>
            <span style={LABEL_STYLE}>Ulasan ditulis</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              {profile.reviews.count === 0 ? (
                'Belum ada'
              ) : (
                <>
                  {profile.reviews.count} ulasan, rata-rata{' '}
                  <Star size={13} aria-hidden="true" /> {profile.reviews.averageGiven}
                </>
              )}
            </span>
          </div>
          <div style={ROW_STYLE}>
            <span style={LABEL_STYLE}>Ketepatan bayar</span>
            <span>{formatPaymentSummary(profile.payments)}</span>
          </div>
          <p
            style={{
              display: 'flex',
              gap: '0.45rem',
              alignItems: 'flex-start',
              margin: 0,
              fontSize: 'var(--step--2)',
              color: 'var(--text-muted)',
              lineHeight: 1.5,
            }}
          >
            <ShieldAlert
              size={14}
              style={{ flexShrink: 0, marginTop: '0.1rem' }}
              aria-hidden="true"
            />
            Data ini hanya untuk menilai dan mengelola sewa di kos Anda. Setiap pembukaan profil
            tercatat.
          </p>
        </div>
      )}
    </Modal>
  );
};
