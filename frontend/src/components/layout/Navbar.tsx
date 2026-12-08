import {
  Building2,
  Calendar,
  CheckCircle2,
  Home,
  LogIn,
  LogOut,
  User,
  Users,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import { useLiveTenancyCount } from '../../lib/booking';
import { MATCH_BASE, useMatchingUnread } from '../../lib/matching';
import { useAuthActions, useGoogleSignInReturn, useSession } from '../../lib/session';
import { useScheduledVisitCount } from '../../lib/visits';
import { useAppStore } from '../../store/AppContext';

interface NavbarProps {
  onOpenAuth?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({ onOpenAuth }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const { addToast } = useAppStore();
  const { me, isLoading: sessionLoading } = useSession();
  useGoogleSignInReturn();
  const { logout } = useAuthActions();

  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!profileDropdownOpen) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      setProfileDropdownOpen(false);
      profileRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup]')?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) {
        setProfileDropdownOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [profileDropdownOpen]);

  const isHome = location.pathname === '/';
  const [overHero, setOverHero] = useState(isHome);
  useEffect(() => {
    if (!isHome) {
      setOverHero(false);
      return;
    }
    const hero = document.getElementById('kobo-hero');
    if (!hero) {
      return;
    }
    const headerHeight = getComputedStyle(document.documentElement).getPropertyValue(
      '--header-height',
    );
    const headerPx = parseFloat(headerHeight) || 72;
    const observer = new IntersectionObserver(([entry]) => setOverHero(entry.isIntersecting), {
      rootMargin: `-${headerPx}px 0px 0px 0px`,
    });

    observer.observe(hero);
    return () => observer.disconnect();
  }, [isHome]);
  const solid = !overHero;

  const chipFill = solid ? 'transparent' : 'rgba(255, 255, 255, 0.3)';
  const chipBorder = solid ? 'transparent' : 'rgba(255, 255, 255, 0.6)';
  const fade =
    'background-color var(--duration-normal) ease, border-color var(--duration-normal) ease';

  const handleLogout = async () => {
    setProfileDropdownOpen(false);
    try {
      await logout();
      addToast('Anda telah keluar.', 'info');
      navigate('/');
    } catch {
      addToast('Gagal keluar. Silakan coba lagi.', 'error');
    }
  };

  const activeRentalsCount = useLiveTenancyCount();
  const activeVisitsCount = useScheduledVisitCount();

  const showMatching = !me?.isOwner;
  const isMatchingEligible = !!me && showMatching && (me.campusVerified || me.user.isDemo);
  const unread = useMatchingUnread(isMatchingEligible);
  const matchingCount =
    showMatching && unread.data ? unread.data.messages + unread.data.requests : 0;
  const matchActive = location.pathname.startsWith(MATCH_BASE);

  return (
    <header
      className="kobo-header"
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 'var(--z-header)',
        backgroundColor: solid ? 'rgba(255, 255, 255, 0.95)' : 'rgba(255, 255, 255, 0)',
        backdropFilter: solid ? 'blur(12px)' : 'none',
        borderBottom: `1px solid ${solid ? 'var(--border-subtle)' : 'transparent'}`,
        transition: fade,
        height: 'var(--header-height)',
        display: 'flex',
        alignItems: 'center',
      }}
    >
      <div
        className="app-container kobo-header__inner"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
        }}
      >
        <Link
          to="/"
          className="kobo-header__brand"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.6rem',
            textDecoration: 'none',
            flexShrink: 0,
            padding: '0.3rem 0.8rem 0.3rem 0.5rem',
            borderRadius: '12px',
            backgroundColor: chipFill,
            border: `1px solid ${chipBorder}`,
            transition: fade,
          }}
        >
          <img
            src="/favicon.svg"
            alt=""
            width={34}
            height={34}
            style={{ display: 'block', flexShrink: 0 }}
          />
          <span
            style={{
              fontSize: 'var(--step-2)',
              fontWeight: 800,
              color: 'var(--text-main)',
              letterSpacing: '-0.025em',
              lineHeight: 1,
            }}
          >
            Ko<span style={{ color: 'var(--primary)' }}>Bo</span>
          </span>
        </Link>

        <nav
          className="kobo-header__nav"
          style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexShrink: 0 }}
        >
          {showMatching && (
            <Link
              to={MATCH_BASE}
              aria-label={
                matchingCount > 0
                  ? `Teman Sekamar (${matchingCount} belum dibaca)`
                  : 'Teman Sekamar'
              }
              className="kobo-header__chip kobo-nav-matching"
              style={{
                fontSize: 'var(--step--1)',
                fontWeight: matchActive ? 700 : 600,
                color: matchActive ? 'var(--primary)' : 'var(--text-main)',
                display: 'flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.5rem 0.75rem',
                borderRadius: '10px',
                backgroundColor: chipFill,
                border: `1px solid ${chipBorder}`,
                transition: fade,
                position: 'relative',
              }}
            >
              <Users size={16} />
              <span className="kobo-nav-mykos__label">Teman Sekamar</span>
              {matchingCount > 0 && (
                <span
                  aria-hidden="true"
                  style={{
                    minWidth: '18px',
                    height: '18px',
                    padding: '0 4px',
                    borderRadius: 'var(--radius-pill)',
                    backgroundColor: 'var(--accent-strong)',
                    color: 'white',
                    fontSize: 'var(--step--2)',
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {matchingCount > 99 ? '99+' : matchingCount}
                </span>
              )}
            </Link>
          )}

          <Link
            to="/my-kos"
            aria-label={
              activeRentalsCount + activeVisitsCount > 0
                ? `Kos Saya (${activeRentalsCount + activeVisitsCount})`
                : 'Kos Saya'
            }
            className="kobo-nav-mykos kobo-header__chip"
            style={{
              fontSize: 'var(--step--1)',
              fontWeight: location.pathname === '/my-kos' ? 700 : 600,
              color: location.pathname === '/my-kos' ? 'var(--primary)' : 'var(--text-main)',
              display: 'flex',
              alignItems: 'center',
              gap: '0.4rem',
              padding: '0.5rem 0.75rem',
              borderRadius: '10px',
              backgroundColor: chipFill,
              border: `1px solid ${chipBorder}`,
              transition: fade,
              position: 'relative',
            }}
          >
            <Home size={16} />
            <span className="kobo-nav-mykos__label">Kos Saya</span>
            {(activeRentalsCount > 0 || activeVisitsCount > 0) && (
              <span
                style={{
                  minWidth: '18px',
                  height: '18px',
                  padding: '0 4px',
                  borderRadius: 'var(--radius-pill)',
                  backgroundColor: 'var(--accent-strong)',
                  color: 'white',
                  fontSize: 'var(--step--2)',
                  fontWeight: 800,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {activeRentalsCount + activeVisitsCount}
              </span>
            )}
          </Link>

          {!me && sessionLoading && (
            <span
              aria-hidden="true"
              className="kobo-header__chip"
              style={{
                width: '5.5rem',
                height: '2.4rem',
                borderRadius: '10px',
                backgroundColor: chipFill,
                border: `1px solid ${chipBorder}`,
                opacity: 0.6,
              }}
            />
          )}
          {!me && !sessionLoading && (
            <Link
              to="/owner/login"
              className="interactive-tap kobo-header__chip kobo-nav-owner"
              style={{
                fontSize: 'var(--step--1)',
                fontWeight: 600,
                color: 'var(--text-main)',
                padding: '0.5rem 0.6rem',
                whiteSpace: 'nowrap',
                transition: fade,
              }}
            >
              Untuk pemilik kos
            </Link>
          )}
          {!me && !sessionLoading && (
            <button
              type="button"
              onClick={() => onOpenAuth?.()}
              aria-label="Masuk"
              className="interactive-tap kobo-header__chip"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.4rem',
                fontSize: 'var(--step--1)',
                fontWeight: 700,
                color: 'var(--primary)',
                padding: '0.5rem 0.9rem',
                borderRadius: '10px',
                backgroundColor: chipFill,
                border: `1px solid ${chipBorder}`,
                transition: fade,
              }}
            >
              <LogIn size={16} />
              <span className="kobo-nav-login__label">Masuk</span>
            </button>
          )}

          {me && (
          <div ref={profileRef} style={{ position: 'relative' }}>
            <button
              onClick={() => setProfileDropdownOpen((previous) => !previous)}
              className="interactive-tap"
              aria-label="Menu Pengguna"
              aria-haspopup="true"
              aria-expanded={profileDropdownOpen}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '0.3rem',
                borderRadius: '50%',
                backgroundColor: chipFill,
                border: `1px solid ${chipBorder}`,
                transition: fade,
              }}
            >
              {me.user.image ? (
                <img
                  src={me.user.image}
                  alt={me.user.name}
                  style={{
                    width: '28px',
                    height: '28px',
                    borderRadius: '50%',
                    objectFit: 'cover',
                    border: profileDropdownOpen
                      ? '2px solid var(--primary)'
                      : '2px solid var(--border-subtle)',
                  }}
                />
              ) : (
                <span
                  aria-hidden="true"
                  style={{
                    width: '28px',
                    height: '28px',
                    borderRadius: '50%',
                    backgroundColor: 'var(--primary-light)',
                    color: 'var(--primary)',
                    fontSize: 'var(--step--1)',
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: profileDropdownOpen
                      ? '2px solid var(--primary)'
                      : '2px solid var(--border-subtle)',
                  }}
                >
                  {me.user.name.trim().charAt(0).toUpperCase()}
                </span>
              )}
            </button>

            {profileDropdownOpen && (
              <div
                className="animate-slide-up"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 'calc(100% + 8px)',
                  width: '240px',
                  backgroundColor: 'var(--bg-surface)',
                  borderRadius: 'var(--radius-md)',
                  boxShadow: 'var(--shadow-xl)',
                  border: '1px solid var(--border-subtle)',
                  padding: '0.5rem 0',
                  zIndex: 'var(--z-dropdown)',
                }}
              >
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderBottom: '1px solid var(--border-subtle)',
                  }}
                >
                  <p
                    style={{
                      fontWeight: 700,
                      fontSize: 'var(--step--1)',
                      color: 'var(--text-main)',
                    }}
                  >
                    {me.user.name}
                  </p>
                  <p style={{ fontSize: 'var(--step--2)', color: 'var(--text-muted)' }}>
                    {me.user.email}
                  </p>
                  {me.campusVerified && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        color: 'var(--primary)',
                        fontSize: 'var(--step--2)',
                        fontWeight: 600,
                        marginTop: '0.4rem',
                      }}
                    >
                      <CheckCircle2 size={13} />
                      <span>Mahasiswa Terverifikasi</span>
                    </div>
                  )}
                </div>

                {me.isOwner && (
                  <Link
                    to="/owner/dashboard"
                    onClick={() => setProfileDropdownOpen(false)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.65rem',
                      padding: '0.65rem 1rem',
                      fontSize: 'var(--step--1)',
                      color: 'var(--text-main)',
                    }}
                    className="interactive-tap"
                  >
                    <Building2 size={16} color="var(--text-muted)" />
                    <span>Ruang Kerja Pemilik</span>
                  </Link>
                )}

                <Link
                  to="/profile"
                  onClick={() => setProfileDropdownOpen(false)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.65rem',
                    padding: '0.65rem 1rem',
                    fontSize: 'var(--step--1)',
                    color: 'var(--text-main)',
                  }}
                  className="interactive-tap"
                >
                  <User size={16} color="var(--text-muted)" />
                  <span>Profil &amp; Verifikasi Mahasiswa</span>
                </Link>

                <Link
                  to="/my-kos"
                  onClick={() => setProfileDropdownOpen(false)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.65rem',
                    padding: '0.65rem 1rem',
                    fontSize: 'var(--step--1)',
                    color: 'var(--text-main)',
                  }}
                  className="interactive-tap"
                >
                  <Calendar size={16} color="var(--text-muted)" />
                  <span>Jadwal Survey &amp; Sewa</span>
                </Link>

                <div
                  style={{
                    height: '1px',
                    backgroundColor: 'var(--border-subtle)',
                    margin: '0.35rem 0',
                  }}
                />

                <button
                  onClick={handleLogout}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.65rem',
                    width: '100%',
                    padding: '0.65rem 1rem',
                    fontSize: 'var(--step--1)',
                    color: 'var(--status-overdue-text)',
                    textAlign: 'left',
                  }}
                  className="interactive-tap"
                >
                  <LogOut size={16} />
                  <span>Keluar</span>
                </button>
              </div>
            )}
          </div>
          )}
        </nav>
      </div>
    </header>
  );
};
