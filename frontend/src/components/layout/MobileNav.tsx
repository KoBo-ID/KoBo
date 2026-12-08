import { Building2, Calendar, Home, Search, Star, User, Users } from 'lucide-react';
import React from 'react';
import { Link, useLocation } from 'react-router-dom';

import { useLiveTenancyCount } from '../../lib/booking';
import { useMatchingUnread } from '../../lib/matching';
import { useSession } from '../../lib/session';
import { useScheduledVisitCount } from '../../lib/visits';

const OWNER_WORKSPACE_PATHS = ['/owner/dashboard', '/owner/kos', '/owner/reviews'];
const MAX_BADGE_COUNT = 99;

interface MobileNavProps {
  ownerBadges?: {
    dashboard: number;
    reviews: number;
  };
}

function getNavLinkStyle(isActive: boolean): React.CSSProperties {
  return {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '0.2rem',
    color: isActive ? 'var(--primary)' : 'var(--text-muted)',
    fontSize: 'var(--step--2)',
    fontWeight: isActive ? 700 : 500,
  };
}

export const MobileNav: React.FC<MobileNavProps> = ({ ownerBadges }) => {
  const location = useLocation();
  const { me } = useSession();
  const rentalsCount = useLiveTenancyCount();
  const visitsCount = useScheduledVisitCount();
  const isOwnerWorkspace = OWNER_WORKSPACE_PATHS.includes(location.pathname);
  const totalBadges = rentalsCount + visitsCount;
  const shouldShowMatching = !me?.isOwner;
  const isVerifiedSeeker = Boolean(me && (me.campusVerified || me.user.isDemo));
  const matchingUnread = useMatchingUnread(shouldShowMatching && isVerifiedSeeker);
  const matchCount = (matchingUnread.data?.messages ?? 0) + (matchingUnread.data?.requests ?? 0);
  const kosQueryParam = new URLSearchParams(location.search).get('kos');
  const ownerSearch = kosQueryParam ? `?kos=${encodeURIComponent(kosQueryParam)}` : '';
  const isMatchingActive = location.pathname.startsWith('/teman-sekamar');
  const matchingAriaLabel = matchCount > 0
    ? `Teman Sekamar (${matchCount} belum dibaca)`
    : 'Teman Sekamar';

  return (
    <nav
      aria-label="Navigasi seluler"
      style={{
        position: 'fixed',
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 'var(--z-header)',
        backgroundColor: 'rgba(255, 255, 255, 0.96)',
        backdropFilter: 'blur(12px)',
        borderTop: '1px solid var(--border-subtle)',
        padding: '0.5rem 0.75rem 0.75rem',
        display: 'flex',
        justifyContent: 'space-around',
        alignItems: 'center',
      }}
      className="mobile-only-dock"
    >
      {!isOwnerWorkspace ? (
        <>
          <Link to="/" style={getNavLinkStyle(location.pathname === '/')}>
            <Home size={20} />
            <span>Beranda</span>
          </Link>

          <Link to="/search" style={getNavLinkStyle(location.pathname === '/search')}>
            <Search size={20} />
            <span>Cari</span>
          </Link>

          <Link
            to="/my-kos"
            style={{
              ...getNavLinkStyle(location.pathname === '/my-kos'),
              position: 'relative',
            }}
          >
            <Calendar size={20} />
            <span>Kos Saya</span>
            {totalBadges > 0 && (
              <span
                style={{
                  position: 'absolute',
                  top: '-3px',
                  right: '6px',
                  width: '16px',
                  height: '16px',
                  backgroundColor: 'var(--accent-strong)',
                  color: 'white',
                  borderRadius: '50%',
                  fontSize: 'var(--step--2)',
                  fontWeight: 800,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {totalBadges}
              </span>
            )}
          </Link>

          {shouldShowMatching && (
            <Link
              to="/teman-sekamar"
              aria-label={matchingAriaLabel}
              style={{
                ...getNavLinkStyle(isMatchingActive),
                position: 'relative',
              }}
            >
              <Users size={20} />
              <span>Teman</span>
              {matchCount > 0 && (
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: '-3px',
                    right: '6px',
                    minWidth: '16px',
                    height: '16px',
                    padding: '0 4px',
                    backgroundColor: 'var(--accent-strong)',
                    color: 'white',
                    borderRadius: 'var(--radius-pill)',
                    fontSize: 'var(--step--2)',
                    fontWeight: 800,
                    lineHeight: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {matchCount > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : matchCount}
                </span>
              )}
            </Link>
          )}

          <Link to="/profile" style={getNavLinkStyle(location.pathname === '/profile')}>
            <User size={20} />
            <span>Profil</span>
          </Link>
        </>
      ) : (
        <>
          <Link
            to={{ pathname: '/owner/dashboard', search: ownerSearch }}
            style={getNavLinkStyle(location.pathname === '/owner/dashboard')}
          >
            <span className="os-dock-icon">
              <Building2 size={20} />
              {!!ownerBadges?.dashboard && (
                <span className="os-dock-count">
                  {ownerBadges.dashboard}
                  <span className="os-sr"> perlu tindakan</span>
                </span>
              )}
            </span>
            <span>Okupansi</span>
          </Link>

          <Link
            to={{ pathname: '/owner/kos', search: ownerSearch }}
            style={getNavLinkStyle(location.pathname === '/owner/kos')}
          >
            <Home size={20} />
            <span>Properti</span>
          </Link>

          <Link
            to={{ pathname: '/owner/reviews', search: ownerSearch }}
            style={getNavLinkStyle(location.pathname === '/owner/reviews')}
          >
            <span className="os-dock-icon">
              <Star size={20} />
              {!!ownerBadges?.reviews && (
                <span className="os-dock-count">
                  {ownerBadges.reviews}
                  <span className="os-sr"> belum dibalas</span>
                </span>
              )}
            </span>
            <span>Ulasan</span>
          </Link>
        </>
      )}
    </nav>
  );
};
