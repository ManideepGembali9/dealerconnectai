/**
 * Ensures customer Google login redirects stay strictly within the Customer App.
 * Never allows open redirects, OAuth callback loops, or Dealer/Admin portal escalation.
 */
export function sanitizeCustomerRedirect(
  nextPath: string | null | undefined,
  fallback = '/'
): string {
  if (!nextPath || typeof nextPath !== 'string') return fallback;
  const trimmed = nextPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return fallback;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('/admin') ||
    lower.startsWith('/dealer') ||
    lower.startsWith('/api') ||
    lower.startsWith('/customer/callback') ||
    lower.startsWith('/auth/callback')
  ) {
    return fallback;
  }
  return trimmed;
}

/**
 * Safely extracts the primary public origin behind single or multi-hop proxies (e.g. Vercel).
 */
export function getSafeRequestOrigin(request: Request): string {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const forwardedProto =
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https';
  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }
  return url.origin;
}
