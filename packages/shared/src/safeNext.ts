export const MAX_NEXT_LENGTH = 512
const BLOCKED_PATHS = ['/masuk', '/reset-password', '/verifikasi-email']

export function safeNextPath(
  raw: string | null | undefined,
  origin: string,
  fallback = '/',
): string {
  if (!raw || raw.length > MAX_NEXT_LENGTH || !raw.startsWith('/')) {
    return fallback
  }
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) {
    return fallback
  }

  let url: URL
  try {
    url = new URL(raw, origin)
  } catch {
    return fallback
  }
  if (url.origin !== new URL(origin).origin) {
    return fallback
  }

  let path: string
  try {
    path = decodeURIComponent(url.pathname).toLowerCase()
  } catch {
    return fallback
  }
  if (path.includes('\\') || path.startsWith('//')) {
    return fallback
  }
  const isBlocked = BLOCKED_PATHS.some((blocked) => {
    return path === blocked || path.startsWith(`${blocked}/`)
  })
  if (isBlocked) {
    return fallback
  }
  return url.pathname + url.search + url.hash
}
