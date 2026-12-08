import { branchById, groupOfBranch } from '@kobo/shared/campuses';
import type { KosSearchInput } from '@kobo/shared/schemas';
import {
  DEFAULT_FILTERS,
  parseSearchParams,
  PRICE_MAX,
  PRICE_MIN,
  PRICE_STEP,
  SEARCH_RADIUS_METERS,
  serializeSearchParams,
  type GenderFilter,
  type SearchFilters,
  type SortKey,
} from '@kobo/shared/search';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  BedDouble,
  ChevronDown,
  GraduationCap,
  List,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import React, {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation, useNavigationType, useSearchParams } from 'react-router-dom';

import { VisitModal } from '../components/booking/VisitModal';
import { KosCardSkeleton } from '../components/kos/KosCardSkeleton';
import { formatCompactRupiah, LeafletMap } from '../components/kos/LeafletMap';
import { ListingCard } from '../components/kos/ListingCard';
import { CampusSearchField } from '../components/search/CampusSearchField';
import { Button } from '../components/ui/Button';
import { Popover } from '../components/ui/Popover';
import { ErrorState } from '../components/ui/QueryState';
import { PRESET_LOCATIONS } from '../data/locations';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useResizeObserver } from '../hooks/useResizeObserver';
import { useTRPC } from '../lib/trpc';
import { setHoveredKosId, useHoveredKosId } from '../store/hoverStore';
import { Kos, LocationPin } from '../types';
import { averageLatLng } from '../utils/geo';
import { kosCardToKos } from '../utils/kosCard';

const formatJuta = formatCompactRupiah;

const priceFillPercent = (value: number) =>
  `${((value - PRICE_MIN) / (PRICE_MAX - PRICE_MIN)) * 100}%`;

const REGION_PREFIX_PATTERN =
  /^(provinsi|kota administrasi|kabupaten administrasi|kota adm|kabupaten|kab|kota)\s+/;

const bareRegionName = (name: string) =>
  name
    .toLowerCase()
    .replace(/\./g, ' ')
    .replace(REGION_PREFIX_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim();

export function pickRegion<
  T extends { code: string; level: number; kind: string; name: string },
>(query: string, hits: T[]): T | null {
  const want = bareRegionName(query);
  const normalizedQuery = query.trim().toLowerCase();
  const exact = hits.filter(
    (hit) =>
      hit.level <= 2 &&
      (bareRegionName(hit.name) === want || hit.name.toLowerCase() === normalizedQuery),
  );
  exact.sort(
    (first, second) =>
      first.level - second.level ||
      Number(second.kind === 'kota') - Number(first.kind === 'kota'),
  );
  return exact[0] ?? null;
}

type MapProps = React.ComponentProps<typeof LeafletMap>;
const HoverLinkedMap: React.FC<Omit<MapProps, 'hoveredKosId' | 'onHoverKos'>> = (props) => (
  <LeafletMap {...props} hoveredKosId={useHoveredKosId()} onHoverKos={setHoveredKosId} />
);

export const Search: React.FC = () => {
  const trpc = useTRPC();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigationType = useNavigationType();

  const [mobileViewMode, setMobileViewMode] = useState<'list' | 'map'>('list');
  const [typedInput, setTypedInput] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [mapFitVersion, setMapFitVersion] = useState(0);
  const [priceDraft, setPriceDraft] = useState<number | null>(null);
  const priceTimer = useRef<number | undefined>(undefined);
  const filterBarRef = useRef<HTMLDivElement>(null);
  const filterBarDimensions = useResizeObserver(filterBarRef);
  const filterBarHeight = Math.max(filterBarDimensions.height, 112);

  const filters = useMemo(() => parseSearchParams(searchParams), [searchParams]);
  const updateFilters = (patch: Partial<SearchFilters>) =>
    setSearchParams(
      (previous) => serializeSearchParams({ ...parseSearchParams(previous), ...patch }),
      { replace: true },
    );

  const defaultedCampusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!filters.campus) {
      defaultedCampusRef.current = null;
      return;
    }
    if (defaultedCampusRef.current !== filters.campus) {
      defaultedCampusRef.current = filters.campus;
      if (!searchParams.has('sort')) {
        updateFilters({ sort: 'distance_asc' });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.campus, searchParams]);

  useEffect(() => () => window.clearTimeout(priceTimer.current), []);

  const searchQuery = filters.q;
  const genderFilter = filters.gender;
  const sortBy = filters.sort;
  const filterDiscountOnly = filters.discountOnly;
  const filterSurveyOnly = filters.surveyOnly;
  const maxPrice = priceDraft ?? filters.maxPrice;
  const setGenderFilter = (gender: GenderFilter) => updateFilters({ gender });
  const setSortBy = (sort: SortKey) => updateFilters({ sort });
  const setFilterDiscountOnly = (discountOnly: boolean) => updateFilters({ discountOnly });
  const setFilterSurveyOnly = (surveyOnly: boolean) => updateFilters({ surveyOnly });
  const setMaxPrice = (value: number) => {
    setPriceDraft(value);
    window.clearTimeout(priceTimer.current);
    priceTimer.current = window.setTimeout(() => {
      updateFilters({ maxPrice: value });
      setPriceDraft(null);
    }, 250);
  };

  const universe = useQuery(trpc.kos.list.queryOptions());
  const kosList = useMemo(() => (universe.data ?? []).map(kosCardToKos), [universe.data]);

  const areaLocations = useMemo<LocationPin[]>(() => {
    const groups = new Map<string, Kos[]>();
    kosList.forEach((kos) => {
      const key = `${kos.district}|${kos.city}`;
      groups.set(key, [...(groups.get(key) || []), kos]);
    });

    const result: LocationPin[] = [];
    groups.forEach((items, key) => {
      const [district, city] = key.split('|');
      const center = averageLatLng(items.map((kos) => kos.coordinates));
      if (!center) {
        return;
      }
      result.push({
        id: `area-${district.toLowerCase().replace(/\s+/g, '-')}`,
        label: district,
        area: district,
        city,
        coordinates: center,
        source: 'kos',
        aliases: [district, city],
      });
    });
    return result;
  }, [kosList]);

  const allLocations = useMemo(() => {
    const presetLabels = new Set(PRESET_LOCATIONS.map((pin) => pin.label.toLowerCase()));
    return [
      ...PRESET_LOCATIONS,
      ...areaLocations.filter((pin) => !presetLabels.has(pin.label.toLowerCase())),
    ];
  }, [areaLocations]);

  const activeLocation = useMemo<LocationPin | null>(() => {
    if (filters.lat !== null && filters.lng !== null) {
      const named = filters.place;
      return {
        id: named ? 'geo-place' : 'geo-me',
        label: named ?? 'Lokasi Saya',
        area: named ?? 'Sekitar Anda',
        city: `Radius ${Math.round((filters.radius ?? SEARCH_RADIUS_METERS) / 1000)} km`,
        coordinates: { lat: filters.lat, lng: filters.lng },
        source: 'geolocation',
        ...(filters.radius ? { radiusMeters: filters.radius } : {}),
      };
    }

    if (filters.campus) {
      const branch = branchById(filters.campus);
      const group = groupOfBranch(filters.campus);
      if (branch && group) {
        const campusLabel =
          group.branches.length === 1 ? group.shortName : `${group.shortName} ${branch.label}`;
        return {
          id: `campus-${branch.id}`,
          label: campusLabel,
          area: branch.label,
          city: branch.city,
          coordinates: { lat: branch.lat, lng: branch.lng },
          source: 'preset',
        };
      }
    }

    return filters.loc ? (allLocations.find((pin) => pin.id === filters.loc) ?? null) : null;
  }, [
    filters.lat,
    filters.lng,
    filters.place,
    filters.radius,
    filters.campus,
    filters.loc,
    allLocations,
  ]);

  const documentTitle =
    filters.campus && activeLocation?.id.startsWith('campus-')
      ? `Kos dekat ${activeLocation.label}`
      : 'Cari kos';
  useDocumentTitle(documentTitle);

  const regionOutline = useQuery({
    ...trpc.region.outline.queryOptions({ code: filters.region ?? '00' }),
    enabled: !!filters.region,
    staleTime: Infinity,
    retry: false,
  });
  const regionName = filters.region ? (regionOutline.data?.name ?? null) : null;
  const fallbackLocationLabel = activeLocation ? activeLocation.label : (regionName ?? filters.q);
  const locationInput = typedInput ?? fallbackLocationLabel;
  const setLocationInput = (value: string) => setTypedInput(value);
  const clearLocationInput = () => {
    setTypedInput('');
    updateFilters({
      q: '',
      loc: null,
      campus: null,
      lat: null,
      lng: null,
      place: null,
      radius: null,
      region: null,
    });
  };

  const isLocationPending = !!filters.loc && !activeLocation && universe.isPending;

  const shouldResolveText =
    filters.q.length >= 2 &&
    filters.lat === null &&
    !filters.loc &&
    !filters.campus &&
    !filters.region;
  const regionQuery = useQuery({
    ...trpc.region.search.queryOptions({ q: filters.q, limit: 8 }),
    enabled: shouldResolveText,
    staleTime: Infinity,
    retry: false,
  });
  const regionHit = useMemo(() => {
    if (!shouldResolveText || !regionQuery.data) {
      return null;
    }
    return pickRegion(filters.q, regionQuery.data);
  }, [shouldResolveText, regionQuery.data, filters.q]);
  useEffect(() => {
    if (!regionHit) {
      return;
    }
    setTypedInput((current) => current ?? filters.q);
    updateFilters({
      q: '',
      loc: null,
      campus: null,
      lat: null,
      lng: null,
      place: null,
      radius: null,
      region: regionHit.code,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regionHit]);
  const isRegionResolving = shouldResolveText && (regionQuery.isPending || !!regionHit);
  const shouldResolvePlace = shouldResolveText && !isRegionResolving;
  const placeQuery = useQuery({
    ...trpc.place.search.queryOptions({ q: filters.q }),
    enabled: shouldResolvePlace,
    staleTime: Infinity,
    retry: false,
  });
  const isPlaceResolving = shouldResolvePlace && placeQuery.isPending;
  const place = placeQuery.data;
  useEffect(() => {
    if (!shouldResolvePlace || !place) {
      return;
    }
    setTypedInput((current) => current ?? filters.q);
    updateFilters({
      q: '',
      loc: null,
      campus: null,
      lat: place.lat,
      lng: place.lng,
      place: place.label,
      radius: place.radiusMeters,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldResolvePlace, place]);
  let placeNotice: string | null = null;
  if (shouldResolvePlace) {
    if (placeQuery.isError) {
      placeNotice = 'Pencarian lokasi sedang tidak tersedia, jadi kata ini dicari di alamat kos.';
    } else if (place === null) {
      placeNotice =
        `Lokasi "${filters.q}" tidak ditemukan di peta, jadi kata ini dicari di alamat kos.`;
    }
  }
  const searchInput = useMemo<KosSearchInput>(
    () => ({
      q: filters.q,
      ...(filters.region ? { regionCode: filters.region } : {}),
      ...(activeLocation
        ? {
            lat: activeLocation.coordinates.lat,
            lng: activeLocation.coordinates.lng,
            ...(filters.radius ? { radius: filters.radius } : {}),
          }
        : {}),
      gender: filters.gender,
      maxPrice: filters.maxPrice,
      discountOnly: filters.discountOnly,
      surveyOnly: filters.surveyOnly,
      sort: filters.sort,
    }),
    [filters, activeLocation],
  );
  const [visitKos, setVisitKos] = useState<Kos | null>(null);
  const search = useQuery({
    ...trpc.kos.search.queryOptions(searchInput),
    placeholderData: keepPreviousData,
    enabled: !isLocationPending && !isPlaceResolving && !isRegionResolving,
  });
  const isSearchPending = search.isPending;
  const isSearchFailed = search.isError && !search.data;
  const deferredResults = useDeferredValue(search.data);
  const isListPending = isSearchPending || deferredResults !== search.data;

  const scrollKey = `kobo:search-scroll:${location.pathname}${location.search}`;
  const restorePending = useRef(navigationType === 'POP');
  useLayoutEffect(() => {
    const save = () => {
      if (restorePending.current) {
        return;
      }
      try {
        sessionStorage.setItem(scrollKey, String(Math.round(window.scrollY)));
      } catch {
      }
    };
    window.addEventListener('scroll', save, { passive: true });
    return () => window.removeEventListener('scroll', save);
  }, [scrollKey]);
  useLayoutEffect(() => {
    if (!restorePending.current || isSearchPending || deferredResults !== search.data) {
      return;
    }
    restorePending.current = false;
    let savedScrollY = 0;
    try {
      savedScrollY = Number(sessionStorage.getItem(scrollKey)) || 0;
    } catch {
    }
    if (savedScrollY > 0) {
      window.scrollTo({ top: savedScrollY, left: 0, behavior: 'instant' });
    }
  }, [isSearchPending, scrollKey, deferredResults, search.data]);

  const sortedKos = useMemo(() => (deferredResults ?? []).map(kosCardToKos), [deferredResults]);
  const distanceById = useMemo(
    () => new Map((search.data ?? []).map((card) => [card.id, card.distanceMeters])),
    [search.data],
  );

  const applyLocation = (selectedLocation: LocationPin | null, clearQuery = false) => {
    setTypedInput(null);
    const isGeolocation = selectedLocation?.source === 'geolocation';
    updateFilters({
      loc: selectedLocation && !isGeolocation ? selectedLocation.id : null,
      campus: null,
      lat: selectedLocation && isGeolocation ? selectedLocation.coordinates.lat : null,
      lng: selectedLocation && isGeolocation ? selectedLocation.coordinates.lng : null,
      place: null,
      radius: null,
      region: null,
      ...(clearQuery ? { q: '' } : {}),
      ...(selectedLocation && !searchParams.has('sort')
        ? { sort: 'distance_asc' as const }
        : {}),
    });
  };

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) {
      applyLocation(null);
      return;
    }
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setIsLocating(false);
        setMapFitVersion((version) => version + 1);
        applyLocation(
          {
            id: 'geo-me',
            label: 'Lokasi Saya',
            area: 'Sekitar Anda',
            city: `Radius ${Math.round(SEARCH_RADIUS_METERS / 1000)} km`,
            coordinates: {
              lat: position.coords.latitude,
              lng: position.coords.longitude,
            },
            source: 'geolocation',
          },
          true,
        );
      },
      () => {
        setIsLocating(false);
        applyLocation(null);
      },
      { enableHighAccuracy: false, timeout: 8000 }
    );
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const typed = new FormData(event.currentTarget).get('location');
    const query = (typeof typed === 'string' ? typed : locationInput).trim();
    const exactLocation = allLocations.find(
      (pin) => pin.label.toLowerCase() === query.toLowerCase(),
    );

    if (exactLocation) {
      applyLocation(exactLocation, true);
      return;
    }

    updateFilters({
      q: query,
      loc: null,
      campus: null,
      lat: null,
      lng: null,
      place: null,
      radius: null,
      region: null,
    });
  };

  const handlePickCampus = (campusId: string) => {
    setTypedInput(null);
    defaultedCampusRef.current = campusId;
    updateFilters({
      q: '',
      loc: null,
      campus: campusId,
      lat: null,
      lng: null,
      place: null,
      radius: null,
      region: null,
      sort: 'distance_asc',
    });
  };

  const handleSearchText = (text: string) => {
    const query = text.trim();
    const exactLocation = allLocations.find(
      (pin) => pin.label.toLowerCase() === query.toLowerCase(),
    );
    if (exactLocation) {
      applyLocation(exactLocation, true);
      return;
    }
    updateFilters({
      q: query,
      loc: null,
      campus: null,
      lat: null,
      lng: null,
      place: null,
      radius: null,
      region: null,
    });
  };

  const hasActiveFilters =
    genderFilter !== 'all' ||
    !!searchQuery ||
    filterDiscountOnly ||
    filterSurveyOnly ||
    maxPrice < PRICE_MAX;

  const handleResetFilters = () => {
    window.clearTimeout(priceTimer.current);
    setPriceDraft(null);
    setTypedInput(null);
    const { campus, loc, lat, lng, place, radius, region, sort } = filters;
    setSearchParams(
      serializeSearchParams({
        ...DEFAULT_FILTERS,
        campus,
        loc,
        lat,
        lng,
        place,
        radius,
        region,
        sort,
      }),
      { replace: true },
    );
  };

  const secondaryFilterCount =
    (filterDiscountOnly ? 1 : 0) + (filterSurveyOnly ? 1 : 0) + (maxPrice < PRICE_MAX ? 1 : 0);

  const sortOptions = [
    { id: 'rating', label: 'Rating Tertinggi' },
    { id: 'price_asc', label: 'Harga Terendah' },
    {
      id: 'distance_asc',
      label: activeLocation ? 'Terdekat dari Titik Lokasi' : 'Terdekat ke Kampus',
    },
  ] as const;
  const currentSortLabel = sortOptions.find((option) => option.id === sortBy)?.label ?? 'Urutkan';
  const totalKosCount = universe.data ? kosList.length : sortedKos.length;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: 'calc(100vh - var(--header-height))',
        ['--filter-bar-height' as string]: `${filterBarHeight}px`,
      }}
    >
      <div
        ref={filterBarRef}
        className="search-filter-bar"
        style={{
          position: 'sticky',
          top: 'var(--header-height)',
          zIndex: 'var(--z-sticky)',
          backgroundColor: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-subtle)',
          padding: '0.6rem 0',
          boxShadow: 'var(--shadow-xs)',
        }}
      >
        <div
          className="app-container"
          style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}
        >
          <div style={{ position: 'relative' }}>
            <form
              onSubmit={handleSubmit}
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
            >
              <CampusSearchField
                value={locationInput}
                label="Cari lokasi"
                placeholder="Cari area atau lokasi…"
                onChange={setLocationInput}
                liftDelayMs={250}
                onClear={clearLocationInput}
                onSubmitText={handleSearchText}
                onPickCampus={(branch) => handlePickCampus(branch.id)}
                onPickRegion={(region) => {
                  setTypedInput(null);
                  updateFilters({
                    q: '',
                    loc: null,
                    campus: null,
                    lat: null,
                    lng: null,
                    place: null,
                    radius: null,
                    region: region.code,
                  });
                }}
                onPickPoint={(point) => {
                  setTypedInput(null);
                  updateFilters({
                    q: '',
                    loc: null,
                    campus: null,
                    lat: point.lat,
                    lng: point.lng,
                    place: point.label,
                    radius: 3000,
                    region: null,
                    sort: searchParams.has('sort') ? filters.sort : 'distance_asc',
                  });
                }}
                style={{ flex: 1, minWidth: 0 }}
              />
              <button
                type="button"
                className="kobo-icon-btn"
                onClick={handleUseMyLocation}
                aria-label="Gunakan lokasi saya"
                title="Gunakan lokasi saya"
              >
                <LocateFixed size={16} color={isLocating ? 'var(--text-subtle)' : undefined} />
              </button>
              <Button
                type="submit"
                variant="primary"
                style={{ flexShrink: 0, height: 'var(--control-height-lg)' }}
              >
                Cari
              </Button>
            </form>

            {searchQuery.trim() && (
              <div style={{ marginTop: '0.5rem' }}>
                <span className="kobo-token">
                  {searchQuery}
                  <button
                    type="button"
                    aria-label="Hapus kata kunci"
                    onClick={() => {
                      setLocationInput('');
                      updateFilters({ q: '' });
                    }}
                  >
                    <X size={12} />
                  </button>
                </span>
              </div>
            )}

            {placeNotice && (
              <p
                role="status"
                style={{
                  marginTop: '0.5rem',
                  fontSize: 'var(--step--1)',
                  color: 'var(--text-muted)',
                }}
              >
                {placeNotice}
              </p>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.5rem',
            }}
          >
            <div className="kobo-segmented kobo-segmented--wrap" role="group" aria-label="Tipe kos">
              {(
                [
                  { id: 'all', label: 'Semua Tipe' },
                  { id: 'campur', label: 'Campur' },
                  { id: 'putri', label: 'Khusus Putri' },
                  { id: 'putra', label: 'Khusus Putra' },
                ] as const
              ).map((item) => {
                const isActive = genderFilter === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => setGenderFilter(item.id)}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
              <Popover
                label="Filter pencarian"
                trigger={(triggerProps) => (
                  <button
                    {...triggerProps}
                    type="button"
                    className={`kobo-control${secondaryFilterCount > 0 ? ' is-active' : ''}`}
                  >
                    <SlidersHorizontal size={15} />
                    Filter
                    {secondaryFilterCount > 0 && (
                      <span className="kobo-control__count">{secondaryFilterCount}</span>
                    )}
                    <ChevronDown size={14} />
                  </button>
                )}
              >
                {({ close }) => (
                  <>
                    <div className="kobo-popover__title">Filter Tambahan</div>
                    <button
                      type="button"
                      className="kobo-optionrow"
                      aria-pressed={filterDiscountOnly}
                      onClick={() => setFilterDiscountOnly(!filterDiscountOnly)}
                    >
                      <GraduationCap size={16} />
                      <span>Diskon Kampus Mitra</span>
                    </button>
                    <button
                      type="button"
                      className="kobo-optionrow"
                      aria-pressed={filterSurveyOnly}
                      onClick={() => setFilterSurveyOnly(!filterSurveyOnly)}
                    >
                      <BedDouble size={16} />
                      <span>Kamar tersedia</span>
                    </button>

                    <div style={{ padding: '0.75rem 0.25rem 0.25rem' }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'baseline',
                          justifyContent: 'space-between',
                          marginBottom: '0.4rem',
                        }}
                      >
                        <label
                          htmlFor="search-price"
                          style={{
                            fontSize: 'var(--step--2)',
                            color: 'var(--text-muted)',
                            fontWeight: 600,
                          }}
                        >
                          Maks. Sewa
                        </label>
                        <span
                          style={{
                            fontSize: 'var(--step--1)',
                            fontWeight: 700,
                            color: 'var(--text-main)',
                          }}
                        >
                          {formatJuta(maxPrice)}
                        </span>
                      </div>
                      <input
                        id="search-price"
                        type="range"
                        className="kobo-range"
                        min={PRICE_MIN}
                        max={PRICE_MAX}
                        step={PRICE_STEP}
                        value={maxPrice}
                        onChange={(event) => setMaxPrice(Number(event.target.value))}
                        style={{ ['--fill' as string]: priceFillPercent(maxPrice) }}
                      />
                    </div>

                    <div className="kobo-popover__footer">
                      {hasActiveFilters && (
                        <button
                          type="button"
                          onClick={handleResetFilters}
                          style={{
                            fontSize: 'var(--step--1)',
                            fontWeight: 600,
                            color: 'var(--text-muted)',
                          }}
                        >
                          Reset filter
                        </button>
                      )}
                      <Button type="button" variant="primary" size="sm" onClick={close}>
                        Selesai
                      </Button>
                    </div>
                  </>
                )}
              </Popover>

              <Popover
                role="menu"
                label="Urutkan hasil"
                trigger={(triggerProps) => (
                  <button {...triggerProps} type="button" className="kobo-control">
                    {currentSortLabel}
                    <ChevronDown size={14} />
                  </button>
                )}
              >
                {({ close }) => (
                  <>
                    {sortOptions.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        role="menuitemradio"
                        className="kobo-optionrow"
                        aria-checked={sortBy === option.id}
                        onClick={() => {
                          setSortBy(option.id);
                          close();
                        }}
                      >
                        {option.label}
                      </button>
                    ))}
                  </>
                )}
              </Popover>
            </div>
          </div>
        </div>
      </div>

      <div
        className="app-container"
        style={{ flex: 1, paddingBottom: '1.5rem', paddingTop: '0.85rem' }}
      >
        {filters.region && !activeLocation && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.75rem',
              padding: '0.65rem 0.9rem',
              marginBottom: '1rem',
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <MapPin size={15} color="var(--accent)" style={{ flexShrink: 0 }} />
            <span
              style={{
                fontSize: 'var(--step--1)',
                fontWeight: 700,
                color: 'var(--text-main)',
              }}
            >
              {regionName ?? 'Wilayah'}
            </span>
            <div
              style={{
                marginLeft: 'auto',
                fontSize: 'var(--step--2)',
                color: 'var(--text-muted)',
              }}
            >
              <strong style={{ color: 'var(--text-main)' }}>{sortedKos.length}</strong> kos di{' '}
              {regionName ?? 'wilayah ini'}
            </div>
          </div>
        )}

        <div
          className="search-split-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr',
            gap: '1.5rem',
            alignItems: 'start',
          }}
        >
          <div
            className="search-feed-column"
            style={{
              display: mobileViewMode === 'map' ? 'none' : 'flex',
              flexDirection: 'column',
              gap: '0.75rem',
              minWidth: 0,
              paddingBottom: '6.5rem',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: '1rem',
              }}
            >
              <div>
                <h1
                  style={{
                    fontSize: 'var(--step-1)',
                    fontWeight: 800,
                    color: 'var(--text-main)',
                  }}
                >
                  {activeLocation ? `Kos di Sekitar ${activeLocation.label}` : 'Semua Kos'}
                </h1>
                <p
                  style={{
                    fontSize: 'var(--step--1)',
                    color: 'var(--text-muted)',
                    marginTop: '0.15rem',
                  }}
                >
                  {!isSearchFailed &&
                    (isListPending ? (
                      'Memuat daftar kos…'
                    ) : (
                      <>
                        Menampilkan <strong>{sortedKos.length}</strong> pilihan dari{' '}
                        {totalKosCount} kos terdaftar
                      </>
                    ))}
                </p>
              </div>
            </div>

            {isSearchFailed && (
              <ErrorState
                message="Gagal memuat daftar kos. Periksa koneksi Anda lalu coba lagi."
                onRetry={() => void search.refetch()}
              />
            )}

            <div
              className="search-cards-grid"
              aria-busy={isListPending}
              style={isSearchFailed ? { display: 'none' } : undefined}
            >
              {isListPending &&
                [0, 1, 2, 3, 4, 5].map((skeletonIndex) => <KosCardSkeleton key={skeletonIndex} />)}
              {sortedKos.map((kos, index) => (
                <div key={kos.id}>
                  <ListingCard
                    kos={kos}
                    index={index}
                    onOpenSurvey={setVisitKos}
                    distance={activeLocation ? (distanceById.get(kos.id) ?? undefined) : undefined}
                  />
                </div>
              ))}
            </div>

            {!isListPending && !isSearchFailed && sortedKos.length === 0 && (
              <div
                style={{
                  textAlign: 'center',
                  padding: '3.5rem 1.5rem',
                  backgroundColor: 'var(--bg-surface)',
                  borderRadius: 'var(--radius-card)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <MapPin size={36} color="var(--text-subtle)" style={{ margin: '0 auto 0.85rem' }} />
                <h3 style={{ fontSize: 'var(--step-0)', fontWeight: 700 }}>
                  Tidak ada kos yang cocok
                </h3>
                <p
                  style={{
                    fontSize: 'var(--step--1)',
                    color: 'var(--text-muted)',
                    marginTop: '0.35rem',
                    maxWidth: '380px',
                    margin: '0.35rem auto 1.25rem',
                  }}
                >
                  Coba perluas titik lokasi, naikkan batas sewa, atau kurangi kriteria filter.
                </p>
                <Button variant="outline" size="sm" onClick={handleResetFilters}>
                  Reset filter
                </Button>
              </div>
            )}
          </div>

          <aside
            className="search-map-column"
            style={{
              display: mobileViewMode === 'list' ? 'none' : 'block',
              position: 'sticky',
              top: `calc(var(--header-height) + ${filterBarHeight}px + 1rem)`,
              height:
                `min(calc(100vh - var(--header-height) - ${filterBarHeight}px - 3.5rem), 520px)`,
              minHeight: '400px',
              zIndex: 0,
              isolation: 'isolate',
            }}
          >
            <HoverLinkedMap
              kosList={sortedKos}
              activeLocation={activeLocation}
              regionOutline={regionOutline.data ?? null}
              isLoading={isSearchPending || search.isPlaceholderData}
              fitKey={mapFitVersion}
            />
          </aside>
        </div>
      </div>

      <div
        style={{
          position: 'fixed',
          bottom: 'calc(4.75rem + env(safe-area-inset-bottom, 0px))',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 35,
          maxWidth: 'calc(100vw - 2rem)',
        }}
        className="mobile-map-toggle"
      >
        <button
          type="button"
          onClick={() => {
            setMobileViewMode(mobileViewMode === 'list' ? 'map' : 'list');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="interactive-tap"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem',
            backgroundColor: 'var(--text-main)',
            color: 'white',
            padding: '0.5rem 1.15rem',
            borderRadius: 'var(--radius-btn)',
            fontSize: 'var(--step--1)',
            fontWeight: 700,
            whiteSpace: 'nowrap',
            boxShadow: 'var(--shadow-xl)',
            border: 'none',
          }}
        >
          {mobileViewMode === 'list' ? (
            <>
              <MapIcon size={18} />
              <span>Lihat Peta</span>
            </>
          ) : (
            <>
              <List size={18} />
              <span>Lihat Daftar</span>
            </>
          )}
        </button>
      </div>

      {visitKos && <VisitModal isOpen onClose={() => setVisitKos(null)} kos={visitKos} />}
    </div>
  );
};
