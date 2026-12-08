import { FEATURED_CAMPUSES } from '@kobo/shared/featured-campuses';
import { LocateFixed } from 'lucide-react';
import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { PRESET_LOCATIONS } from '../../data/locations';
import { CampusSearchField } from '../search/CampusSearchField';
import { Button } from '../ui/Button';
import { HeroScene } from './HeroScene';

const GEOLOCATION_TIMEOUT_MS = 8000;
const POINT_SEARCH_RADIUS_METERS = 3000;

const createDelayStyle = (delayMs: number) => ({ '--d': `${delayMs}ms` }) as React.CSSProperties;

const Word: React.FC<{ index: number; children: React.ReactNode }> = ({ index, children }) => (
  <span className="hero-word" style={{ '--i': index } as React.CSSProperties}>
    {children}
  </span>
);

export const Hero: React.FC = () => {
  const navigate = useNavigate();
  const [searchInput, setSearchInput] = useState('');

  const submitText = (text: string) => {
    const query = text.trim();

    if (!query) {
      navigate('/search');
      return;
    }

    const exactLocation = PRESET_LOCATIONS.find(
      (location) => location.label.toLowerCase() === query.toLowerCase(),
    );

    if (exactLocation) {
      navigate(`/search?loc=${exactLocation.id}`);
    } else {
      navigate(`/search?q=${encodeURIComponent(query)}`);
    }
  };

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    submitText(searchInput);
  };

  const handlePickPoint = (point: { lat: number; lng: number; label: string }) => {
    const encodedPlace = encodeURIComponent(point.label);
    const query =
      `lat=${point.lat}&lng=${point.lng}&place=${encodedPlace}` +
      `&r=${POINT_SEARCH_RADIUS_METERS}&sort=distance_asc`;
    navigate(`/search?${query}`);
  };

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) {
      navigate('/search');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;
        navigate(`/search?lat=${latitude}&lng=${longitude}&sort=distance_asc`);
      },
      () => navigate('/search'),
      { enableHighAccuracy: false, timeout: GEOLOCATION_TIMEOUT_MS },
    );
  };

  return (
    <section
      id="kobo-hero"
      style={{
        background: 'transparent',
        minHeight: '100svh',
        marginTop: 'calc(-1 * var(--header-height))',
        paddingTop: 'calc(var(--header-height) + 1.5rem)',
        paddingBottom: '2.5rem',
        display: 'flex',
        alignItems: 'center',
      }}
    >
      <div className="app-container">
        <div className="kobo-hero">
          <div className="kobo-hero__copy">
            <h1 className="kobo-hero__title" aria-label="Survey dulu, Baru sewa.">
              <span aria-hidden="true" style={{ color: 'var(--primary)' }}>
                <Word index={0}>Survey</Word> <Word index={1}>dulu,</Word>
              </span>{' '}
              <span aria-hidden="true">
                <Word index={2}>Baru</Word> <Word index={3}>sewa.</Word>
              </span>
            </h1>

            <div className="kobo-hero__search hero-in" style={createDelayStyle(220)}>
              <form
                id="hero-search-form"
                onSubmit={handleSearchSubmit}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                }}
              >
                <CampusSearchField
                  value={searchInput}
                  label="Cari area atau lokasi"
                  placeholder="Cari kampus atau area…"
                  onChange={setSearchInput}
                  onSubmitText={submitText}
                  onPickCampus={(branch) =>
                    navigate(`/search?campus=${encodeURIComponent(branch.id)}&sort=distance_asc`)
                  }
                  onPickRegion={(region) =>
                    navigate(`/search?region=${encodeURIComponent(region.code)}`)
                  }
                  onPickPoint={handlePickPoint}
                  style={{ boxShadow: 'var(--shadow-md)' }}
                />

                <button
                  type="button"
                  onClick={handleUseMyLocation}
                  className="kobo-icon-btn hide-on-mobile"
                  title="Gunakan lokasi saya"
                  aria-label="Gunakan lokasi saya"
                  style={{
                    height: 'var(--control-height-lg)',
                    width: 'var(--control-height-lg)',
                  }}
                >
                  <LocateFixed size={17} />
                </button>

                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  style={{ flexShrink: 0, height: 'var(--control-height-lg)' }}
                >
                  Cari Kos
                </Button>
              </form>
            </div>

            <nav className="kobo-hero__campus-chips" aria-label="Kampus populer">
              <span className="kobo-hero__campus-lead hero-in" style={createDelayStyle(300)}>
                Cari Kos dekat kampus:
              </span>
              {FEATURED_CAMPUSES.map(({ id, label }, index) => (
                <Link
                  key={id}
                  to={`/search?campus=${encodeURIComponent(id)}&sort=distance_asc`}
                  className="kobo-hero__campus-chip hero-in"
                  style={createDelayStyle(340 + index * 30)}
                >
                  {label}
                </Link>
              ))}
            </nav>
          </div>
          <HeroScene />
        </div>
      </div>
    </section>
  );
};
