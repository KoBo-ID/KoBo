import { safeNextPath } from '@kobo/shared/safe-next';

export const safeNext = (raw: string | null | undefined, fallback = '/'): string => safeNextPath(raw, window.location.origin, fallback);
