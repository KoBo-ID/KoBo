import { DISCOUNT_LABEL } from '@kobo/shared/domain';

import type { KosCard } from '../../../backend/src/trpc/router';
import { CAMPUSES } from '../data/campuses';
import type { Kos } from '../types';

const formatThousands = (amount: number) => `Rp ${Math.round(amount / 1000)}rb`;

export const studentDiscountLabel = (amount: number) =>
  amount > 0 ? `${DISCOUNT_LABEL} ${formatThousands(amount)}` : '';

export const walkMinutes = (meters: number | null) => Math.max(1, Math.round((meters ?? 0) / 80));

export function kosCardToKos(card: KosCard): Kos {
  const campus = CAMPUSES.find((item) => item.id === card.nearestCampusId);

  return {
    id: card.id,
    name: card.name,
    slug: card.slug,
    gender: card.gender.toLowerCase() as Kos['gender'],
    address: '',
    district: card.district,
    city: card.city,
    coordinates: { lat: card.lat, lng: card.lng },
    campusProximity: {
      campusId: card.nearestCampusId ?? '',
      campusName: campus?.shortName ?? '',
      distanceMeters: card.nearestCampusMeters ?? 0,
      walkMinutes: walkMinutes(card.nearestCampusMeters),
    },
    rating: card.rating ?? 0,
    reviewCount: card.reviewCount,
    priceMonthlyStart: card.priceMonthlyStart ?? 0,
    studentDiscountAmount: card.studentDiscountAmount,
    studentDiscountLabel: studentDiscountLabel(card.studentDiscountAmount),
    isDemoListing: card.isDemoListing,
    applicationFee: 0,
    images: card.images,
    privateAmenities: [],
    sharedAmenities: [],
    electricityType: card.electricityType === 'INCLUDED' ? 'included' : 'token',
    totalRooms: card.totalRooms,
    availableRooms: card.availableRooms,
    owner: undefined as unknown as Kos['owner'],
    rules: [],
    pois: [],
    rooms: [],
  };
}
