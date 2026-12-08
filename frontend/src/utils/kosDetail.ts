import type { KosDetail } from '../../../backend/src/trpc/router';
import type { Kos, Review } from '../types';
import { kosCardToKos, walkMinutes } from './kosCard';

export const formatMonthYear = (iso: string) =>
  new Date(iso).toLocaleDateString('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export const formatLongDate = (iso: string) =>
  new Date(iso).toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });

export function kosDetailToKos(detail: KosDetail): Kos {
  const base = kosCardToKos(detail);

  return {
    ...base,
    address: detail.address,
    applicationFee: detail.applicationFee,
    privateAmenities: detail.privateAmenities,
    sharedAmenities: detail.sharedAmenities,
    facilities: detail.facilities,
    building: detail.building,
    campusProximity: {
      campusId: detail.nearestCampus?.id ?? '',
      campusName: detail.nearestCampus?.shortName ?? '',
      distanceMeters: detail.nearestCampusMeters ?? 0,
      walkMinutes: walkMinutes(detail.nearestCampusMeters),
    },
    owner: {
      id: detail.owner.id,
      name: detail.owner.name,
      phone: detail.owner.phone ?? '',
      avatar: detail.owner.avatar ?? '',
      responseRate: detail.owner.responseRate ?? '-',
      memberSince: formatMonthYear(detail.owner.memberSince),
      verified: detail.owner.verified,
      totalProperties: detail.owner.totalProperties,
      bio: detail.owner.bio ?? undefined,
    },
    rules: detail.rules.map((rule) => ({
      id: rule.id,
      tier: rule.tier as 1 | 2 | 3 | 4,
      categoryTitle: rule.categoryTitle,
      rules: rule.rules,
      penaltyAmount: rule.penaltyAmount ?? undefined,
      penaltyClause: rule.penaltyClause ?? undefined,
    })),
    pois: detail.pois.map((poi) => ({
      ...poi,
      category: poi.category as Kos['pois'][number]['category'],
    })),
    rooms: detail.rooms.map((room) => ({
      id: room.id,
      kosId: detail.id,
      roomNumber: room.roomNumber,
      floor: room.floor,
      roomType: room.type,
      size: room.size,
      bedType: room.bedType,
      priceMonthly: room.priceMonthly,
      maxOccupants: room.maxOccupants,
      pricePerPersonMonthly: room.pricePerPersonMonthly,
      status: room.status,
      reservedForWaitlist: room.reservedForWaitlist,
      offeredToMe: room.offeredToMe,
    })),
  };
}

export function reviewsToLegacy(detail: KosDetail): Review[] {
  return detail.reviews.map((review) => ({
    id: review.id,
    kosId: detail.id,
    authorName: review.authorName,
    authorCampus: review.authorCampus ?? 'Penyewa KoBo',
    authorAvatar: review.authorAvatar ?? '',
    ratingOverall: review.rating,
    subRatings: { cleanliness: 0, wifi: 0, owner: 0, quietness: 0 },
    date: formatLongDate(review.createdAt),
    comment: review.comment,
    verifiedStudent: review.verified,
    ownerReply: review.ownerReply
      ? {
          text: review.ownerReply.text,
          date: review.ownerReply.at ? formatLongDate(review.ownerReply.at) : '',
        }
      : undefined,
  }));
}
