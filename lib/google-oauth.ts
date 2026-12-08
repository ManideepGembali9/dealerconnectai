export const OAUTH_NEXT_COOKIE = 'dc_oauth_next';
export const OAUTH_PORTAL_COOKIE = 'dc_oauth_portal';

export type OAuthPortal = 'customer' | 'dealer';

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

export function sanitizeDealerRedirect(
  nextPath: string | null | undefined,
  fallback = '/dealer'
): string {
  if (!nextPath || typeof nextPath !== 'string') return fallback;
  const trimmed = nextPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return fallback;
  const lower = trimmed.toLowerCase();
  if (
    lower === '/dealer' ||
    lower.startsWith('/dealer?') ||
    lower.startsWith('/dealer/login') ||
    lower.startsWith('/dealer/register')
  ) {
    return trimmed;
  }
  return fallback;
}

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower.startsWith('localhost:') ||
    lower.startsWith('127.0.0.1:')
  );
}

function normalizeOriginCandidate(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Resolves the canonical application origin for OAuth redirects and middleware guards:
 * - Local development (`localhost` / `127.0.0.1`): preserves local origin (`http://localhost:3000`)
 * - Production / Vercel: uses `NEXT_PUBLIC_APP_URL` (ignoring accidental localhost values),
 *   else forwarded request host, `VERCEL_PROJECT_PRODUCTION_URL`, or `https://dealerconnectai.vercel.app`.
 */
export function resolveOAuthOrigin(request: Request): string {
  const reqUrl = new URL(request.url);
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const hostHeader = forwardedHost || request.headers.get('host')?.split(',')[0]?.trim() || reqUrl.host;
  const forwardedProto =
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
    (isLocalHostname(hostHeader) ? 'http' : reqUrl.protocol.replace(/:$/, '') || 'https');

  const isLocalRequest = isLocalHostname(hostHeader);
  const isProdEnv = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);

  const envAppUrl = normalizeOriginCandidate(process.env.NEXT_PUBLIC_APP_URL);

  // On local machine (dev or local next start), always keep the active localhost origin
  if (isLocalRequest && !process.env.VERCEL) {
    return `${forwardedProto}://${hostHeader}`;
  }

  // In production or deployed hosts, prefer configured non-localhost NEXT_PUBLIC_APP_URL
  if (envAppUrl && !isLocalHostname(new URL(envAppUrl).hostname)) {
    return envAppUrl;
  }

  // Next, prefer verified non-localhost forwarded host on deployed requests
  if (forwardedHost && !isLocalHostname(forwardedHost)) {
    return `${forwardedProto}://${forwardedHost}`;
  }

  // Vercel production / preview URL fallback before unforwarded internal host
  const vercelProd = normalizeOriginCandidate(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (vercelProd) return vercelProd;

  const vercelUrl = normalizeOriginCandidate(process.env.VERCEL_URL);
  if (vercelUrl) return vercelUrl;

  if (hostHeader && !isLocalRequest && !process.env.VERCEL) {
    return `${forwardedProto}://${hostHeader}`;
  }

  if (isProdEnv) {
    return 'https://dealerconnectai.vercel.app';
  }

  return envAppUrl || 'http://localhost:3000';
}

export function getSafeRequestOrigin(request: Request): string {
  return resolveOAuthOrigin(request);
}
