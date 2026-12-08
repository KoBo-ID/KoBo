import { FACILITY_GROUPS, statusLabel } from '@kobo/shared/facilities';
import type { FacilityItem } from '@kobo/shared/facilities';
import {
  Armchair,
  Bed,
  Check,
  CircleParking,
  DoorClosed,
  GlassWater,
  Shield,
  Shirt,
  ShowerHead,
  Tv,
  Utensils,
  WashingMachine,
  Wifi,
  Wind,
} from 'lucide-react';
import React from 'react';

import { formatRupiah } from '../../lib/format';

interface AmenitiesSectionProps {
  facilities: FacilityItem[];
  building?: {
    floors: number | null;
    yearBuilt: number | null;
    areaM2: number | null;
    roomCount: number;
  };
}

interface AmenityIconRule {
  matches: (lowerName: string) => boolean;
  Icon: React.ComponentType<{ size?: number; color?: string }>;
}

const AMENITY_ICON_RULES: AmenityIconRule[] = [
  { matches: (lowerName) => /\bac\b/.test(lowerName), Icon: Wind },
  {
    matches: (lowerName) => lowerName.includes('mandi') || lowerName.includes('water heater'),
    Icon: ShowerHead,
  },
  {
    matches: (lowerName) => lowerName.includes('kasur') || lowerName.includes('bed'),
    Icon: Bed,
  },
  {
    matches: (lowerName) => lowerName.includes('wi-fi') || lowerName.includes('wifi'),
    Icon: Wifi,
  },
  {
    matches: (lowerName) => lowerName.includes('meja') || lowerName.includes('kursi'),
    Icon: Armchair,
  },
  { matches: (lowerName) => lowerName.includes('lemari'), Icon: DoorClosed },
  { matches: (lowerName) => lowerName.includes('parkir'), Icon: CircleParking },
  { matches: (lowerName) => lowerName.includes('jemur'), Icon: Shirt },
  { matches: (lowerName) => lowerName.includes('dispenser'), Icon: GlassWater },
  {
    matches: (lowerName) => lowerName.includes('dapur') || lowerName.includes('masak'),
    Icon: Utensils,
  },
  { matches: (lowerName) => lowerName.includes('cuci'), Icon: WashingMachine },
  {
    matches: (lowerName) =>
      lowerName.includes('security') ||
      lowerName.includes('cctv') ||
      lowerName.includes('kartu'),
    Icon: Shield,
  },
  { matches: (lowerName) => /\btv\b/.test(lowerName), Icon: Tv },
];

const ROOM_ORDER = [
  /mandi|shower|toilet|wc|heater/i,
  /kasur|bed|lemari|meja|kursi|sofa|rak/i,
  /\bac\b|kipas|\btv\b|jendela|balkon/i,
];

const getIconForAmenity = (name: string) => {
  const lowerName = name.toLowerCase();
  const matchedRule = AMENITY_ICON_RULES.find((rule) => rule.matches(lowerName));
  const Icon = matchedRule ? matchedRule.Icon : Check;

  return <Icon size={18} color="var(--primary)" />;
};

const sortFacilitiesByTopic = (items: FacilityItem[], order: RegExp[]) => {
  const getRank = (label: string) => {
    const index = order.findIndex((pattern) => pattern.test(label));
    return index === -1 ? order.length : index;
  };
  const indexed = items.map((item, position) => ({ item, position }));
  const sorted = [...indexed].sort(
    (left, right) =>
      getRank(left.item.label) - getRank(right.item.label) || left.position - right.position,
  );

  return sorted.map((entry) => entry.item);
};

const AmenityItem: React.FC<{ item: FacilityItem }> = ({ item }) => (
  <li className="kos-amenities__item">
    <span className="kos-amenities__icon" aria-hidden="true">
      {getIconForAmenity(item.label)}
    </span>
    <span className="kos-amenities__label">
      {item.label}
      {item.note && <small>{item.note}</small>}
    </span>
    {item.status === 'PAID' && (
      <span className="kos-amenities__status is-paid">{statusLabel(item, formatRupiah)}</span>
    )}
  </li>
);

export const AmenitiesSection: React.FC<AmenitiesSectionProps> = ({ facilities, building }) => {
  const headingId = React.useId();
  const roomFacilities = facilities.filter((facility) => facility.scope === 'KAMAR');
  const sortedRoomFacilities = sortFacilitiesByTopic(roomFacilities, ROOM_ORDER);

  const buildingGroups = FACILITY_GROUPS.filter((group) => group.scope === 'GEDUNG');
  const groupsWithItems = buildingGroups.map((group) => ({
    ...group,
    items: facilities.filter(
      (facility) => facility.scope === 'GEDUNG' && facility.group === group.id,
    ),
  }));
  const populatedGroups = groupsWithItems.filter((group) => group.items.length > 0);

  const rawFacts = [
    building?.floors ? { label: 'Lantai', value: String(building.floors) } : null,
    building?.roomCount ? { label: 'Kamar', value: String(building.roomCount) } : null,
    building?.areaM2 ? { label: 'Luas bangunan', value: `${building.areaM2} m²` } : null,
  ];
  const facts = rawFacts.filter(
    (fact): fact is { label: string; value: string } => fact !== null,
  );

  return (
    <section className="kos-amenities detail-card" aria-labelledby={`${headingId}-all`}>
      <div className="section-head">
        <h2 id={`${headingId}-all`} className="section-title">
          Fasilitas
        </h2>
      </div>

      {facts.length > 0 && (
        <dl className="kos-amenities__facts" aria-label="Informasi bangunan">
          {facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="kos-amenities__scopes">
        <section className="kos-amenities__scope" aria-labelledby={`${headingId}-room`}>
          <h3 id={`${headingId}-room`}>Kamar</h3>
          {sortedRoomFacilities.length === 0 ? (
            <p className="kos-amenities__empty">Pemilik belum mengisi fasilitas kamar.</p>
          ) : (
            <ul className="kos-amenities__list">
              {sortedRoomFacilities.map((item) => (
                <AmenityItem key={item.label} item={item} />
              ))}
            </ul>
          )}
        </section>

        <section className="kos-amenities__scope" aria-labelledby={`${headingId}-building`}>
          <h3 id={`${headingId}-building`}>Gedung</h3>
          {populatedGroups.length === 0 ? (
            <p className="kos-amenities__empty">Pemilik belum mengisi fasilitas gedung.</p>
          ) : (
            populatedGroups.map((group) => (
              <div key={group.id} className="kos-amenities__group">
                <h4>{group.label}</h4>
                <ul className="kos-amenities__list">
                  {group.items.map((item) => (
                    <AmenityItem key={item.label} item={item} />
                  ))}
                </ul>
              </div>
            ))
          )}
        </section>
      </div>
    </section>
  );
};
