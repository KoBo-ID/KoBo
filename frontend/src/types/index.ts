import type { FacilityItem } from '@kobo/shared/facilities';

export type KosGender = 'campur' | 'putra' | 'putri';

export type RoomStatus = 'paid' | 'due' | 'overdue' | 'vacant' | 'booking';

export interface Room {
  id: string;
  kosId: string;
  roomNumber: string;
  floor: number;
  roomType: string;
  size: string;
  bedType: string;
  priceMonthly: number;
  maxOccupants?: number;
  pricePerPersonMonthly?: number | null;
  status: RoomStatus;
  tenantName?: string;
  tenantPhone?: string;
  tenantCampus?: string;
  dueDate?: string;
  daysOverdue?: number;
  lastPaymentDate?: string;
  activeBookingRef?: string;
  reservedForWaitlist?: boolean;
  offeredToMe?: boolean;
}

export type PoiCategory = 'campus' | 'food' | 'laundry' | 'print' | 'market' | 'health';

export interface Poi {
  id: string;
  category: PoiCategory;
  name: string;
  distanceMeters: number;
  walkMinutes: number;
  description: string;
}

export interface HouseRule {
  id: string;
  tier: 1 | 2 | 3 | 4;
  categoryTitle: string;
  rules: string[];
  penaltyAmount?: number;
  penaltyClause?: string;
}

export interface ReviewSubRatings {
  cleanliness: number;
  wifi: number;
  owner: number;
  quietness: number;
}

export interface Review {
  id: string;
  kosId: string;
  authorName: string;
  authorCampus: string;
  authorAvatar: string;
  ratingOverall: number;
  subRatings: ReviewSubRatings;
  date: string;
  comment: string;
  verifiedStudent: boolean;
  ownerReply?: {
    text: string;
    date: string;
  };
}

export interface CampusProximity {
  campusId: string;
  campusName: string;
  distanceMeters: number;
  walkMinutes: number;
}

export interface OwnerInfo {
  id: string;
  name: string;
  phone: string;
  avatar: string;
  responseRate: string;
  memberSince: string;
  verified: boolean;
  totalProperties: number;
  bio?: string;
}

export interface Kos {
  id: string;
  name: string;
  slug: string;
  gender: KosGender;
  address: string;
  district: string;
  city: string;
  coordinates: {
    lat: number;
    lng: number;
  };
  campusProximity: CampusProximity;
  rating: number;
  reviewCount: number;
  priceMonthlyStart: number;
  studentDiscountAmount: number;
  studentDiscountLabel: string;
  isDemoListing?: boolean;
  applicationFee: number;
  images: string[];
  privateAmenities: string[];
  sharedAmenities: string[];
  facilities?: FacilityItem[];
  building?: {
    floors: number | null;
    yearBuilt: number | null;
    areaM2: number | null;
    roomCount: number;
  };
  electricityType: 'included' | 'token';
  totalRooms: number;
  availableRooms: number;
  owner: OwnerInfo;
  rules: HouseRule[];
  pois: Poi[];
  rooms: Room[];
}

export interface Campus {
  id: string;
  name: string;
  shortName: string;
  city: string;
  coordinates: {
    lat: number;
    lng: number;
  };
  suggestedDistricts: string[];
}

export type LocationSource = 'preset' | 'geolocation' | 'kos';

export interface LocationPin {
  id: string;
  label: string;
  area: string;
  city: string;
  coordinates: {
    lat: number;
    lng: number;
  };
  source: LocationSource;
  aliases?: string[];
  radiusMeters?: number;
}
