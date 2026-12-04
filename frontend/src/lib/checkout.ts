const CHECKOUT_HOSTS = new Set(['checkout.xendit.co', 'checkout-staging.xendit.co', 'xen.to', 'dev.xen.to']);
export function safeCheckoutUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && CHECKOUT_HOSTS.has(url.hostname) ? url.toString() : null;
  } catch {
    return null;
  }
}
