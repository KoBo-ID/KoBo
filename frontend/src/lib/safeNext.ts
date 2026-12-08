import { safeNextPath } from '@kobo/shared/safe-next';

export const safeNext = (rawPath: string | null | undefined, fallback = '/'): string =>
  safeNextPath(rawPath, window.location.origin, fallback);
