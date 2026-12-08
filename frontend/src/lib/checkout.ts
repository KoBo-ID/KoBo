const CHECKOUT_HOSTS = new Set([
  'checkout.xendit.co',
  'checkout-staging.xendit.co',
  'xen.to',
  'dev.xen.to',
]);

export function safeCheckoutUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    const isAllowedCheckout = url.protocol === 'https:' && CHECKOUT_HOSTS.has(url.hostname);
    return isAllowedCheckout ? url.toString() : null;
  } catch {
    return null;
  }
}
