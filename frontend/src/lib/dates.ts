import { formatDateID, formatDateTimeWIB as sharedDateTimeWIB } from '@kobo/shared/domain';

export const formatLongDateWIB = (day: string | null | undefined): string => {
  if (!day) {
    return '-';
  }
  return formatDateID(day) ?? '-';
};

export const formatDateTimeWIB = (isoTimestamp: string | null | undefined): string => {
  if (!isoTimestamp) {
    return '-';
  }
  return sharedDateTimeWIB(isoTimestamp) ?? '-';
};
