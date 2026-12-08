import { SEARCH_RADIUS_METERS } from '@kobo/shared/search';
import { useQuery } from '@tanstack/react-query';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapPin, Star } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Circle, GeoJSON, MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet';
import { Link } from 'react-router-dom';

import { CAMPUSES } from '../../data/campuses';
import { formatRupiah } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import { Campus, Kos, LocationPin } from '../../types';
import { formatDistance, haversineMeters } from '../../utils/geo';
import { SafeImage } from '../ui/SafeImage';
import { ClusteredMarkers } from './ClusteredMarkers';

export interface RegionOutline {
  name: string;
  bbox: { minLat: number; maxLat: number; minLng: number; maxLng: number };
  polygon: { type: 'MultiPolygon'; coordinates: number[][][][] } | null;
}

interface LeafletMapProps {
  kosList: Kos[];
  regionOutline?: RegionOutline | null;
  activeLocation: LocationPin | null;
  isLoading?: boolean;
  fitKey?: number;
  hoveredKosId?: string | null;
  onHoverKos?: (id: string | null) => void;
  style?: React.CSSProperties;
  className?: string;
}

interface MapViewportControllerProps {
  pin: LocationPin | null;
  kosList: Kos[];
  campuses: Campus[];
  region: RegionOutline | null;
  isLoading: boolean;
  fitKey: number;
}

interface FitPinViewportOptions {
  map: L.Map;
  lat: number;
  lng: number;
  radiusMeters: number;
  isLoading: boolean;
  kosList: Kos[];
}

const PIN_ZOOM = 15;
const DEFAULT_ZOOM = 13;
const MAX_MAP_ZOOM = 18;
const REGION_RADIUS_METERS = SEARCH_RADIUS_METERS;
const NEARBY_CAMPUS_METERS = 3000;
const METERS_PER_DEGREE_LAT = 111_000;
const METERS_PER_KILOMETER = 1000;
const CAMPUS_BOX_LIMIT = 40;
const THOUSAND = 1000;
const MILLION = 1_000_000;
const ACTIVE_MARKER_Z_INDEX = 900;
const LOCATION_MARKER_Z_INDEX = 1000;
const DEFAULT_MAP_CENTER: [number, number] = [-6.24, 106.81];
const EMPTY_BOUNDS = { minLat: 0, maxLat: 0, minLng: 0, maxLng: 0 };

const COMPACT_MILLION_FORMATTER = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const GRAD_CAP_SVG = `
  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/>
    <path d="M22 10v6"/>
    <path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>
  </svg>
`;

const LOCATION_TARGET_SVG = `
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="7"/>
    <line x1="12" y1="2" x2="12" y2="4"/>
    <line x1="12" y1="20" x2="12" y2="22"/>
    <line x1="2" y1="12" x2="4" y2="12"/>
    <line x1="20" y1="12" x2="22" y2="12"/>
    <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/>
  </svg>
`;

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);

export const formatCompactRupiah = (price: number): string => {
  const thousands = Math.round(price / THOUSAND);

  if (thousands < THOUSAND) {
    return `Rp ${thousands}rb`;
  }

  const millions = COMPACT_MILLION_FORMATTER.format(price / MILLION);

  return `Rp ${millions}jt`;
};

const priceIconCache = new Map<string, L.DivIcon>();

const getPriceIcon = (label: string, isActive: boolean): L.DivIcon => {
  const cacheKey = `${label}|${isActive}`;
  const cachedIcon = priceIconCache.get(cacheKey);

  if (cachedIcon) {
    return cachedIcon;
  }

  const activeClass = isActive ? 'is-active' : '';
  const icon = L.divIcon({
    className: 'kobo-price-marker-wrapper',
    html: `<div class="kobo-price-pin ${activeClass}">${escapeHtml(label)}</div>`,
    iconSize: [76, 28],
    iconAnchor: [38, 14],
  });
  priceIconCache.set(cacheKey, icon);

  return icon;
};

const toCoordinatePairs = (
  items: { coordinates: { lat: number; lng: number } }[],
): [number, number][] => items.map((item) => [item.coordinates.lat, item.coordinates.lng]);

const isWithinBounds = (
  coordinates: { lat: number; lng: number },
  bounds: RegionOutline['bbox'],
): boolean =>
  coordinates.lat >= bounds.minLat &&
  coordinates.lat <= bounds.maxLat &&
  coordinates.lng >= bounds.minLng &&
  coordinates.lng <= bounds.maxLng;

const fitPinViewport = ({
  map,
  lat,
  lng,
  radiusMeters,
  isLoading,
  kosList,
}: FitPinViewportOptions): void => {
  if (radiusMeters > REGION_RADIUS_METERS) {
    map.fitBounds(L.latLng(lat, lng).toBounds(radiusMeters * 2), {
      padding: [24, 24],
      animate: true,
    });
    return;
  }

  const effectiveRadius = radiusMeters > 0 ? radiusMeters : SEARCH_RADIUS_METERS;

  if (isLoading) {
    map.fitBounds(L.latLng(lat, lng).toBounds(effectiveRadius * 2), {
      padding: [24, 24],
      maxZoom: PIN_ZOOM,
      animate: true,
    });
    return;
  }

  const kosPoints = toCoordinatePairs(kosList);

  if (kosPoints.length > 0) {
    map.fitBounds(L.latLngBounds([[lat, lng], ...kosPoints]), {
      paddingTopLeft: [72, 60],
      paddingBottomRight: [56, 36],
      maxZoom: PIN_ZOOM,
      animate: true,
    });
    return;
  }

  map.fitBounds(L.latLng(lat, lng).toBounds(effectiveRadius * 2), {
    padding: [32, 32],
    maxZoom: PIN_ZOOM,
    animate: true,
  });
};

const MapViewportController: React.FC<MapViewportControllerProps> = ({
  pin,
  kosList,
  campuses,
  region,
  isLoading,
  fitKey,
}) => {
  const map = useMap();
  const [viewportVersion, setViewportVersion] = useState(0);
  const kosListRef = useRef(kosList);
  const campusesRef = useRef(campuses);

  useEffect(() => {
    kosListRef.current = kosList;
  }, [kosList]);

  useEffect(() => {
    campusesRef.current = campuses;
  }, [campuses]);

  const pinLat = pin?.coordinates.lat ?? null;
  const pinLng = pin?.coordinates.lng ?? null;
  const pinRadius = pin?.radiusMeters ?? 0;
  const pinKey = pinLat !== null && pinLng !== null ? `${pinLat},${pinLng},${pinRadius}` : 'none';
  const kosKey = useMemo(
    () => kosList.map((kos) => `${kos.id}:${kos.coordinates.lat},${kos.coordinates.lng}`).join('|'),
    [kosList],
  );

  useEffect(() => {
    const container = map.getContainer();
    let wasVisible = container.clientWidth > 0 && container.clientHeight > 0;

    const observer = new ResizeObserver(() => {
      const isVisible = container.clientWidth > 0 && container.clientHeight > 0;

      if (isVisible && !wasVisible) {
        setViewportVersion((version) => version + 1);
      }

      wasVisible = isVisible;
    });
    observer.observe(container);

    return () => observer.disconnect();
  }, [map]);

  useEffect(() => {
    const container = map.getContainer();

    if (container.clientWidth === 0 || container.clientHeight === 0) {
      return;
    }

    map.invalidateSize();

    if (region) {
      const { minLat, minLng, maxLat, maxLng } = region.bbox;
      map.fitBounds(
        [
          [minLat, minLng],
          [maxLat, maxLng],
        ],
        { padding: [24, 24], animate: true },
      );
      return;
    }

    if (pinLat !== null && pinLng !== null) {
      fitPinViewport({
        map,
        lat: pinLat,
        lng: pinLng,
        radiusMeters: pinRadius,
        isLoading,
        kosList: kosListRef.current,
      });
      return;
    }

    if (isLoading) {
      return;
    }

    const kosPoints = toCoordinatePairs(kosListRef.current);
    const fallbackPoints =
      kosPoints.length > 0 ? kosPoints : toCoordinatePairs(campusesRef.current);

    if (fallbackPoints.length > 0) {
      map.fitBounds(L.latLngBounds(fallbackPoints), { padding: [36, 36], maxZoom: DEFAULT_ZOOM });
    }
  }, [pinKey, pinLat, pinLng, pinRadius, kosKey, isLoading, fitKey, map, viewportVersion, region]);

  return null;
};

export const LeafletMap: React.FC<LeafletMapProps> = ({
  kosList,
  activeLocation,
  regionOutline = null,
  isLoading = false,
  fitKey = 0,
  hoveredKosId,
  onHoverKos,
  style,
  className = '',
}) => {
  const trpc = useTRPC();

  const searchBounds = useMemo(() => {
    if (regionOutline) {
      return regionOutline.bbox;
    }

    if (!activeLocation) {
      return null;
    }

    const degreeDelta = NEARBY_CAMPUS_METERS / METERS_PER_DEGREE_LAT;
    const { lat, lng } = activeLocation.coordinates;

    return {
      minLat: lat - degreeDelta,
      maxLat: lat + degreeDelta,
      minLng: lng - degreeDelta,
      maxLng: lng + degreeDelta,
    };
  }, [activeLocation, regionOutline]);

  const campusBox = useQuery({
    ...trpc.campus.inBox.queryOptions({
      ...(searchBounds ?? EMPTY_BOUNDS),
      limit: CAMPUS_BOX_LIMIT,
    }),
    enabled: Boolean(searchBounds),
  });

  const nearbyCampuses = useMemo(() => {
    if (campusBox.data) {
      return campusBox.data.map((campus) => ({
        id: campus.id,
        name: campus.name,
        shortName: campus.shortName,
        city: campus.city,
        coordinates: { lat: campus.lat, lng: campus.lng },
      })) as Campus[];
    }

    if (regionOutline) {
      return CAMPUSES.filter((campus) => isWithinBounds(campus.coordinates, regionOutline.bbox));
    }

    if (!activeLocation) {
      return [];
    }

    return CAMPUSES.filter(
      (campus) =>
        haversineMeters(activeLocation.coordinates, campus.coordinates) <= NEARBY_CAMPUS_METERS,
    );
  }, [activeLocation, regionOutline, campusBox.data]);

  const center: [number, number] = activeLocation
    ? [activeLocation.coordinates.lat, activeLocation.coordinates.lng]
    : DEFAULT_MAP_CENTER;
  const activeRadius = activeLocation?.radiusMeters ?? SEARCH_RADIUS_METERS;

  return (
    <div
      className={className}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        zIndex: 0,
        isolation: 'isolate',
        borderRadius: 'var(--radius-lg)',
        overflow: 'hidden',
        border: '1px solid var(--border-subtle)',
        boxShadow: 'var(--shadow-sm)',
        ...style,
      }}
    >
      <MapContainer
        center={center}
        zoom={DEFAULT_ZOOM}
        maxZoom={MAX_MAP_ZOOM}
        scrollWheelZoom={true}
        style={{ width: '100%', height: '100%', background: 'var(--bg-muted)' }}
      >
        <MapViewportController
          pin={activeLocation}
          kosList={kosList}
          campuses={nearbyCampuses}
          region={regionOutline}
          isLoading={isLoading}
          fitKey={fitKey}
        />

        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        {regionOutline?.polygon && (
          <GeoJSON
            key={regionOutline.name}
            data={regionOutline.polygon}
            interactive={false}
            style={{
              color: 'hsl(190, 95%, 36%)',
              weight: 2,
              opacity: 0.9,
              fillColor: 'hsl(190, 95%, 42%)',
              fillOpacity: 0.05,
            }}
          />
        )}

        {activeLocation && (
          <>
            <Circle
              center={[activeLocation.coordinates.lat, activeLocation.coordinates.lng]}
              radius={activeRadius}
              pathOptions={{
                color: 'hsl(190, 95%, 42%)',
                weight: 1.5,
                opacity: 0.7,
                fillColor: 'hsl(190, 95%, 42%)',
                fillOpacity: 0.07,
                dashArray: '5 6',
              }}
            />

            <Marker
              position={[activeLocation.coordinates.lat, activeLocation.coordinates.lng]}
              zIndexOffset={LOCATION_MARKER_Z_INDEX}
              icon={L.divIcon({
                className: 'kobo-location-marker-wrapper',
                html: `<div class="kobo-location-pin"><span class="kobo-location-pin__chip">${LOCATION_TARGET_SVG}<span>Titik Lokasi &middot; ${escapeHtml(activeLocation.label)}</span></span><span class="kobo-location-pin__dot"></span></div>`,
                iconSize: [0, 0],
                iconAnchor: [0, 0],
              })}
            >
              <Popup>
                <div style={{ minWidth: '200px', fontFamily: 'var(--font-sans)' }}>
                  <div
                    style={{
                      fontWeight: 800,
                      fontSize: 'var(--step--1)',
                      color: 'var(--text-main)',
                    }}
                  >
                    {activeLocation.label}
                  </div>
                  <div
                    style={{
                      fontSize: 'var(--step--2)',
                      color: 'var(--text-muted)',
                      marginTop: '0.1rem',
                    }}
                  >
                    {activeLocation.area}, {activeLocation.city}
                  </div>
                  <div
                    style={{
                      fontSize: 'var(--step--2)',
                      color: 'var(--text-muted)',
                      marginTop: '0.45rem',
                      lineHeight: 1.5,
                    }}
                  >
                    Titik acuan pencarian. Menampilkan{' '}
                    <strong style={{ color: 'var(--text-main)' }}>{kosList.length} kos</strong>
                    {nearbyCampuses.length > 0 && (
                      <>
                        {' '}
                        dan{' '}
                        <strong style={{ color: 'var(--text-main)' }}>
                          {nearbyCampuses.length} kampus
                        </strong>{' '}
                        di radius {Math.round(activeRadius / METERS_PER_KILOMETER)} km.
                      </>
                    )}
                  </div>
                </div>
              </Popup>
            </Marker>
          </>
        )}

        {nearbyCampuses.map((campus) => (
          <Marker
            key={campus.id}
            position={[campus.coordinates.lat, campus.coordinates.lng]}
            icon={L.divIcon({
              className: 'kobo-poi-marker-wrapper',
              html: `<div class="kobo-poi-pin" title="${escapeHtml(campus.name)}">${GRAD_CAP_SVG}<span>${escapeHtml(campus.name)}</span></div>`,
              iconSize: [0, 0],
              iconAnchor: [0, 0],
            })}
          >
            <Popup>
              <div style={{ minWidth: '180px', fontFamily: 'var(--font-sans)' }}>
                <div
                  style={{
                    fontWeight: 800,
                    fontSize: 'var(--step--1)',
                    color: 'var(--text-main)',
                  }}
                >
                  {campus.name}
                </div>
                <div
                  style={{
                    fontSize: 'var(--step--2)',
                    color: 'var(--text-muted)',
                    marginTop: '0.15rem',
                  }}
                >
                  {campus.city}
                  {activeLocation && (
                    <>
                      {' '}
                      &middot;{' '}
                      {formatDistance(
                        haversineMeters(activeLocation.coordinates, campus.coordinates),
                      )}{' '}
                      dari titik lokasi
                    </>
                  )}
                </div>
              </div>
            </Popup>
          </Marker>
        ))}

        <ClusteredMarkers>
          {kosList.map((kos) => {
            const isActive = hoveredKosId === kos.id;
            const priceIcon = getPriceIcon(formatCompactRupiah(kos.priceMonthlyStart), isActive);

            return (
              <Marker
                key={kos.id}
                position={[kos.coordinates.lat, kos.coordinates.lng]}
                icon={priceIcon}
                zIndexOffset={isActive ? ACTIVE_MARKER_Z_INDEX : 0}
                eventHandlers={{
                  mouseover: () => onHoverKos && onHoverKos(kos.id),
                  mouseout: () => onHoverKos && onHoverKos(null),
                }}
              >
                <Popup>
                  <div
                    style={{ width: '220px', fontFamily: 'var(--font-sans)', padding: '0.2rem' }}
                  >
                    <SafeImage
                      src={kos.images[0]}
                      alt={kos.name}
                      style={{
                        width: '100%',
                        height: '110px',
                        borderRadius: '6px',
                        objectFit: 'cover',
                        marginBottom: '0.45rem',
                      }}
                    />
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span
                        style={{
                          fontSize: 'var(--step--2)',
                          color: 'var(--text-muted)',
                          textTransform: 'capitalize',
                        }}
                      >
                        Kos {kos.gender}
                      </span>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.2rem',
                          fontSize: 'var(--step--2)',
                          fontWeight: 700,
                          color: 'var(--status-due-text)',
                        }}
                      >
                        <Star size={12} fill="var(--accent)" />
                        <span>{kos.rating}</span>
                      </div>
                    </div>
                    <h4
                      style={{
                        fontSize: 'var(--step--1)',
                        fontWeight: 700,
                        margin: '0.2rem 0',
                        color: 'var(--text-main)',
                      }}
                    >
                      {kos.name}
                    </h4>
                    <div
                      style={{
                        fontSize: 'var(--step--1)',
                        fontWeight: 800,
                        color: 'var(--primary)',
                        margin: '0.25rem 0',
                      }}
                    >
                      {formatRupiah(kos.priceMonthlyStart)}
                      <span
                        style={{
                          fontSize: 'var(--step--2)',
                          fontWeight: 500,
                          color: 'var(--text-muted)',
                        }}
                      >
                        {' '}
                        /bln
                      </span>
                    </div>
                    <Link
                      to={`/kos/${kos.id}`}
                      style={{
                        display: 'block',
                        textAlign: 'center',
                        backgroundColor: 'var(--primary)',
                        color: 'var(--text-inverse)',
                        padding: '0.4rem',
                        borderRadius: '6px',
                        fontSize: 'var(--step--2)',
                        fontWeight: 700,
                        textDecoration: 'none',
                        marginTop: '0.5rem',
                      }}
                    >
                      Lihat Kamar
                    </Link>
                  </div>
                </Popup>
              </Marker>
            );
          })}
        </ClusteredMarkers>
      </MapContainer>

      {!activeLocation && (
        <div
          style={{
            position: 'absolute',
            bottom: '0.75rem',
            left: '0.75rem',
            right: '0.75rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            backgroundColor: 'rgba(255, 255, 255, 0.94)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            padding: '0.5rem 0.75rem',
            boxShadow: 'var(--shadow-sm)',
            zIndex: 650,
            pointerEvents: 'none',
          }}
        >
          <MapPin size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
          <span style={{ fontSize: 'var(--step--2)', fontWeight: 600, color: 'var(--text-main)' }}>
            Cari lokasi atau pakai Lokasi Saya untuk menjadikannya titik acuan peta
          </span>
        </div>
      )}
    </div>
  );
};
