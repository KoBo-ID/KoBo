import { formatDateID, formatDateTimeWIB as sharedDateTimeWIB } from '@kobo/shared/domain';

export const formatLongDateWIB = (day: string | null | undefined): string => (day ? (formatDateID(day) ?? '-') : '-');

export const formatDateTimeWIB = (iso: string | null | undefined): string => (iso ? (sharedDateTimeWIB(iso) ?? '-') : '-');
