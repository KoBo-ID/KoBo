export const SUPPORT_EMAIL = 'support@kobo.rent';

export const supportMailto = (subject: string): string =>
  `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`;
