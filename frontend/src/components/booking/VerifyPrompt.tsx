import { GraduationCap, Hourglass } from 'lucide-react';
import React from 'react';
import { Link, useLocation } from 'react-router-dom';

import { safeNext } from '../../lib/safeNext';
import { useSession } from '../../lib/session';

const JAKARTA_TIME_ZONE = 'Asia/Jakarta';

export function useNeedsVerification(): boolean {
  const { me } = useSession();

  return (
    !!me && me.studentVerificationRequired && !me.user.isDemo && !me.isOwner && !me.campusVerified
  );
}

export function useVerifyLink(): string {
  const { pathname, search } = useLocation();
  const next = safeNext(`${pathname}${search}`, '/');
  const isDefaultTarget = next === '/' || next.startsWith('/profile');

  return isDefaultTarget
    ? '/profile/verifikasi'
    : `/profile/verifikasi?next=${encodeURIComponent(next)}`;
}

const submittedLabel = (iso: string) => {
  const formatted = new Date(iso).toLocaleString('id-ID', {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: JAKARTA_TIME_ZONE,
  });

  return `${formatted} WIB`;
};

export const StudentOnlyNote: React.FC = () => {
  const { me, isLoading } = useSession();

  if (me || isLoading) {
    return null;
  }

  return (
    <p
      data-testid="student-only-note"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.4rem',
        fontSize: 'var(--step--1)',
        color: 'var(--text-muted)',
      }}
    >
      <GraduationCap
        size={16}
        aria-hidden="true"
        style={{ flexShrink: 0, color: 'var(--primary)' }}
      />
      Sewa khusus mahasiswa terverifikasi
    </p>
  );
};

export const VerifyPrompt: React.FC<{ what: string }> = ({ what }) => {
  const { me } = useSession();
  const needs = useNeedsVerification();
  const verifyLink = useVerifyLink();

  if (!needs) {
    return null;
  }

  const studentVerification = me?.studentVerification;

  if (studentVerification?.state === 'PENDING') {
    return (
      <div role="note" data-testid="verify-prompt" className="verify-prompt">
        <Hourglass
          size={20}
          aria-hidden="true"
          style={{ flexShrink: 0, color: 'var(--primary)' }}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong style={{ display: 'block', fontSize: 'var(--step--1)' }}>
            KTM sedang diperiksa
          </strong>
          <span style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>
            {studentVerification.submittedAt
              ? `Dikirim ${submittedLabel(studentVerification.submittedAt)}. `
              : ''}
            {studentVerification.slaText}. Anda bisa {what} setelah verifikasi selesai.{' '}
            <Link to="/search" style={{ color: 'var(--primary)', fontWeight: 700 }}>
              Lihat kos lain
            </Link>
          </span>
        </div>
      </div>
    );
  }

  return (
    <div role="note" data-testid="verify-prompt" className="verify-prompt">
      <GraduationCap
        size={20}
        aria-hidden="true"
        style={{ flexShrink: 0, color: 'var(--primary)' }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <strong style={{ display: 'block', fontSize: 'var(--step--1)' }}>
          Verifikasi status mahasiswa dulu
        </strong>
        <span style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>
          KoBo khusus mahasiswa. Verifikasi di halaman Profil sebelum {what}.{' '}
          <Link to={verifyLink} style={{ color: 'var(--primary)', fontWeight: 700 }}>
            Verifikasi sekarang
          </Link>
        </span>
      </div>
    </div>
  );
};
