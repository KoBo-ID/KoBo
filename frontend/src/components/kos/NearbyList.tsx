import type { PlaceCategoryId } from '@kobo/shared/places';
import {
  Banknote,
  Bike,
  Bus,
  Church,
  Coffee,
  Cross,
  Dumbbell,
  Footprints,
  GraduationCap,
  Hospital,
  MapPin,
  Navigation,
  Printer,
  ShoppingBasket,
  Siren,
  Star,
  Stethoscope,
  Store,
  Utensils,
  WashingMachine,
  type LucideIcon,
} from 'lucide-react';
import React, { useState } from 'react';

import type { NearbyItem, NearbyView } from '../../../../backend/src/trpc/router';

type NearbyGroup = NearbyView['groups'][number];

interface HighlightItem {
  item: NearbyItem;
  label: string;
}

const SHOWN_ROWS = 5;
const SOROTAN_TAB_ID = 'sorotan';

const CATEGORY_ICONS: Record<PlaceCategoryId, LucideIcon> = {
  campus: GraduationCap,
  food: Utensils,
  minimarket: ShoppingBasket,
  laundry: WashingMachine,
  print: Printer,
  atm: Banknote,
  pharmacy: Cross,
  clinic: Stethoscope,
  hospital: Hospital,
  police: Siren,
  worship: Church,
  gym: Dumbbell,
  cafe: Coffee,
  transit: Bus,
  pasar: Store,
};

const HIGHLIGHT_RULES: { categories: PlaceCategoryId[]; take: number }[] = [
  { categories: ['campus'], take: 2 },
  { categories: ['food'], take: 1 },
  { categories: ['minimarket'], take: 1 },
  { categories: ['pharmacy'], take: 1 },
  { categories: ['clinic', 'hospital'], take: 1 },
  { categories: ['atm'], take: 1 },
  { categories: ['transit'], take: 1 },
];

const buildDirectionsUrl = (place: Pick<NearbyItem, 'lat' | 'lng'>): string =>
  `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lng}`;

const buildHighlightItems = (groupsByCategory: Map<string, NearbyGroup>): HighlightItem[] => {
  const result: HighlightItem[] = [];

  for (const rule of HIGHLIGHT_RULES) {
    const candidates: HighlightItem[] = [];

    for (const categoryId of rule.categories) {
      const categoryGroup = groupsByCategory.get(categoryId);

      if (!categoryGroup) {
        continue;
      }

      for (const item of categoryGroup.items) {
        candidates.push({ item, label: categoryGroup.label });
      }
    }

    const sortedCandidates = candidates.sort(
      (first, second) => first.item.distanceM - second.item.distanceM,
    );
    result.push(...sortedCandidates.slice(0, rule.take));
  }

  return result;
};

const PlaceRow: React.FC<{ place: NearbyItem; tag?: string }> = ({ place, tag }) => (
  <div
    style={{
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr) auto',
      columnGap: '1rem',
      alignItems: 'center',
      padding: '0.75rem 0',
      borderTop: '1px solid var(--border-subtle)',
    }}
  >
    <div style={{ minWidth: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.4rem',
          fontWeight: 700,
          fontSize: 'var(--step--1)',
        }}
      >
        <MapPin size={14} color="var(--text-muted)" aria-hidden="true" style={{ flexShrink: 0 }} />
        <span style={{ overflowWrap: 'anywhere' }}>{place.name}</span>
      </div>
      {tag && (
        <div
          style={{
            marginTop: '0.15rem',
            fontSize: 'var(--step--1)',
            color: 'var(--text-muted)',
          }}
        >
          {tag}
        </div>
      )}
    </div>
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexShrink: 0 }}>
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '0.3rem',
          fontSize: 'var(--step--1)',
          fontWeight: 600,
          color: 'var(--text-secondary, var(--text-muted))',
          fontVariantNumeric: 'tabular-nums',
        }}
        title={place.minutesNote}
      >
        {place.mode === 'walk' ? (
          <Footprints size={14} aria-hidden="true" />
        ) : (
          <Bike size={14} aria-hidden="true" />
        )}
        {place.distanceLabel}, ± {place.minutes} mnt
      </span>
      <a
        href={buildDirectionsUrl(place)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Rute ke ${place.name} di Google Maps`}
        className="nearby-route"
        title="Rute di Google Maps"
      >
        <Navigation size={20} strokeWidth={2.5} aria-hidden="true" />
      </a>
    </div>
  </div>
);

export const NearbyList: React.FC<{ nearby: NearbyView }> = ({ nearby }) => {
  const [selectedTab, setSelectedTab] = useState<string>(SOROTAN_TAB_ID);
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(new Set());
  const [hoveredTabLabel, setHoveredTabLabel] = useState<string | null>(null);

  const populatedGroups = nearby.groups.filter(
    (group) => group.items.length + group.more.length > 0,
  );
  const groupsByCategory = new Map<string, NearbyGroup>(
    populatedGroups.map((group) => [group.category, group]),
  );
  const highlights = buildHighlightItems(groupsByCategory);
  const tabs: { id: string; label: string; Icon: LucideIcon }[] = [
    ...(highlights.length > 0 ? [{ id: SOROTAN_TAB_ID, label: 'Sorotan', Icon: Star }] : []),
    ...populatedGroups.map((group) => ({
      id: group.category,
      label: group.label,
      Icon: CATEGORY_ICONS[group.category as PlaceCategoryId] ?? MapPin,
    })),
  ];
  const activeTabId = tabs.some((tab) => tab.id === selectedTab) ? selectedTab : tabs[0]?.id;
  const activeGroup = activeTabId ? groupsByCategory.get(activeTabId) : undefined;
  const attributions = nearby.attributions?.length ? nearby.attributions : [nearby.attribution];

  const isGroupExpanded = activeGroup ? expandedCategories.has(activeGroup.category) : false;
  const sortedGroupItems = activeGroup
    ? [...activeGroup.items, ...activeGroup.more].sort(
        (first, second) => first.distanceM - second.distanceM,
      )
    : [];
  const visibleGroupItems = isGroupExpanded
    ? sortedGroupItems
    : sortedGroupItems.slice(0, SHOWN_ROWS);
  const hiddenCount = sortedGroupItems.length - SHOWN_ROWS;

  const handleToggleCategory = (category: string) => {
    setExpandedCategories((previousCategories) => {
      const nextCategories = new Set(previousCategories);

      if (nextCategories.has(category)) {
        nextCategories.delete(category);
      } else {
        nextCategories.add(category);
      }

      return nextCategories;
    });
  };

  return (
    <section className="kos-poi detail-card">
      <div className="section-head">
        <h2 className="section-title">Lokasi dan sekitar kos</h2>
      </div>

      {tabs.length === 0 ? (
        <p style={{ margin: 0, fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>
          Belum ada data lokasi untuk kos ini.
        </p>
      ) : (
        <>
          <div
            className="nearby-chips"
            role="group"
            aria-label="Filter kategori lokasi"
            onMouseLeave={() => setHoveredTabLabel(null)}
          >
            {tabs.map((tab) => {
              const isActive = activeTabId === tab.id;

              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSelectedTab(tab.id)}
                  className={`nearby-chip${isActive ? ' is-selected' : ''}`}
                  aria-pressed={isActive}
                  aria-label={tab.label}
                  title={tab.label}
                  onMouseEnter={() => setHoveredTabLabel(tab.label)}
                  onFocus={(event) => {
                    if (event.currentTarget.matches(':focus-visible')) {
                      setHoveredTabLabel(tab.label);
                    }
                  }}
                  onBlur={() => setHoveredTabLabel(null)}
                >
                  <tab.Icon size={18} aria-hidden="true" />
                </button>
              );
            })}
          </div>
          <p className="nearby-caption" aria-hidden="true">
            {hoveredTabLabel ?? tabs.find((tab) => tab.id === activeTabId)?.label}
          </p>

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {activeTabId === SOROTAN_TAB_ID && (
              <div data-testid="nearby-sorotan">
                {highlights.map(({ item, label }) => (
                  <PlaceRow key={item.id} place={item} tag={label} />
                ))}
              </div>
            )}
            {activeGroup && (
              <div data-testid={`nearby-${activeGroup.category}`}>
                {visibleGroupItems.map((place) => (
                  <PlaceRow key={place.id} place={place} />
                ))}
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    onClick={() => handleToggleCategory(activeGroup.category)}
                    style={{
                      margin: '0.25rem 0 0',
                      padding: '0.4rem 0',
                      color: 'var(--primary)',
                      fontWeight: 700,
                      fontSize: 'var(--step--1)',
                    }}
                    aria-expanded={isGroupExpanded}
                  >
                    {isGroupExpanded
                      ? 'Tampilkan lebih sedikit'
                      : `Tampilkan ${hiddenCount} ${activeGroup.label.toLowerCase()} lagi`}
                  </button>
                )}
              </div>
            )}
          </div>
          <p
            style={{
              margin: '0.75rem 0 0',
              fontSize: 'var(--step--2)',
              color: 'var(--text-muted)',
              lineHeight: 1.5,
            }}
          >
            Jarak &amp; waktu tempuh merupakan perkiraan ({nearby.distanceNote}). Data peta &amp;
            tempat:{' '}
            {attributions.map((attribution, index) => (
              <React.Fragment key={`${attribution.href}-${index}`}>
                {index > 0 && ', '}
                <a
                  href={attribution.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'inherit', textDecoration: 'underline' }}
                >
                  {attribution.text}
                </a>
              </React.Fragment>
            ))}
          </p>
        </>
      )}
    </section>
  );
};
