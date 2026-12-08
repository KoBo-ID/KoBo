import { GraduationCap, X } from 'lucide-react';
import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { useSession } from '../../lib/session';
import { useNeedsVerification } from './VerifyPrompt';

const KEY = 'kobo.verifyBannerDismissed';

const readDismissed = () => {
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};

const bannerCopy = (isPending: boolean, isRejected: boolean) => {
  if (isPending) {
    return {
      text: 'KTM Anda sedang diperiksa. Anda bisa menyewa setelah verifikasi selesai.',
      linkLabel: 'Lihat status',
    };
  }

  if (isRejected) {
    return {
      text: 'KTM Anda ditolak. Lihat alasannya dan unggah ulang.',
      linkLabel: 'Perbaiki',
    };
  }

  return { text: 'Verifikasi status mahasiswa untuk bisa menyewa', linkLabel: 'Verifikasi' };
};

export const VerifyBanner: React.FC = () => {
  const { me } = useSession();
  const needs = useNeedsVerification();
  const { pathname } = useLocation();
  const [dismissed, setDismissed] = useState(readDismissed);
  const isHiddenRoute = pathname.startsWith('/profile') || pathname.startsWith('/masuk');

  if (!needs || dismissed || isHiddenRoute) {
    return null;
  }

  const isPending = me?.studentVerification.state === 'PENDING';
  const isRejected = me?.studentVerification.state === 'REJECTED';
  const copy = bannerCopy(isPending, isRejected);

  const dismiss = () => {
    try {
      sessionStorage.setItem(KEY, '1');
    } catch {
    }

    setDismissed(true);
  };

  return (
    <div
      role="region"
      aria-label="Verifikasi mahasiswa"
      data-testid="verify-banner"
      className="verify-banner"
    >
      <GraduationCap size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
      <span className="verify-banner__text">
        {copy.text}{' '}
        <Link to="/profile/verifikasi#verifikasi" className="verify-banner__link">
          {copy.linkLabel}
        </Link>
      </span>
      <button
        type="button"
        className="verify-banner__close"
        aria-label="Tutup pengingat verifikasi"
        onClick={dismiss}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
};
