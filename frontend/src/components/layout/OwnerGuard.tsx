import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';

import { justSignedOut, useSession } from '../../lib/session';

export const OwnerGuard: React.FC = () => {
  const { me, isLoading } = useSession();
  const { pathname, search } = useLocation();

  if (isLoading) {
    return (
      <div role="status" aria-live="polite" style={{ minHeight: '60vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <span style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>Memeriksa sesi…</span>
      </div>
    );
  }
  if (me?.isOwner) {
    return <Outlet />;
  }
  if (me) {
    return <Navigate to="/masuk?peran=pemilik&langkah=3" replace />;
  }
  if (justSignedOut()) {
    return <Navigate to="/" replace />;
  }
  return <Navigate to={`/masuk?peran=pemilik&next=${encodeURIComponent(pathname + search)}`} replace />;
};
