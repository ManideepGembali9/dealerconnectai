import { createServerClient } from '@supabase/ssr';
import type { User } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';
import { resolveOAuthOrigin } from '@/lib/google-oauth';

type PortalRole = 'customer' | 'dealer' | 'admin';

const PORTAL_COOKIE_NAMES: Record<PortalRole, string> = {
  customer: 'dc_customer_session',
  dealer: 'dc_dealer_session',
  admin: 'dc_admin_session',
};

const PROTECTED_CUSTOMER_ROUTES = [
  '/profile',
  '/cart',
  '/wishlist',
  '/customer/dashboard',
  '/customer/personal-info',
  '/customer/saved-location',
  '/customer/saved-stores',
  '/customer/enquiries',
  '/customer/favorites',
  '/customer/notifications',
  '/customer/preferences',
  '/customer/search-history',
  '/customer/settings',
];

function base64UrlToUint8Array(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const binary = atob(b64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function verifyPortalCookieEdge(
  token: string | undefined,
  expectedRole: PortalRole
): Promise<{ role: PortalRole; dealerStatus?: string } | null> {
  if (!token || !token.includes('.')) return null;
  const secret = (process.env.AUTH_SECRET || process.env.OTP_SECRET || '').trim();
  if (!secret) return null;

  const dotIdx = token.indexOf('.');
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const sigBytes = base64UrlToUint8Array(sigB64);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes.buffer.slice(sigBytes.byteOffset, sigBytes.byteOffset + sigBytes.byteLength) as ArrayBuffer,
      encoder.encode(payloadB64)
    );
    if (!valid) return null;

    const payloadBytes = base64UrlToUint8Array(payloadB64);
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as {
      role?: string;
      exp?: number;
      sub?: string;
      email?: string;
      dealerStatus?: string;
    };

    if (!parsed || parsed.role !== expectedRole) return null;
    if (!parsed.exp || Math.floor(Date.now() / 1000) > parsed.exp) return null;
    if (!parsed.sub || !parsed.email) return null;
    if (expectedRole === 'dealer' && parsed.dealerStatus !== 'approved') return null;

    return { role: expectedRole, dealerStatus: parsed.dealerStatus };
  } catch {
    return null;
  }
}

function isProtectedCustomerPath(pathname: string): boolean {
  return PROTECTED_CUSTOMER_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`)
  );
}

/**
 * Refreshes Supabase SSR cookies cleanly while enforcing independent server-side
 * session guards for Customer, Dealer, and Admin portal routes without redirect loops.
 */
export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabaseAnonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY?.trim();

  let authedCustomerUser: User | null = null;
  let supabaseCheckOffline = false;

  if (supabaseUrl && supabaseAnonKey) {
    try {
      const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
            response = NextResponse.next({
              request: {
                headers: request.headers,
              },
            });
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options)
            );
          },
        },
      });
      const { data } = await supabase.auth.getUser();
      authedCustomerUser = data?.user ?? null;
    } catch {
      supabaseCheckOffline = true;
    }
  }

  // Server-side route protection for non-API page navigations
  if (!pathname.startsWith('/api/')) {
    const requestOrigin = resolveOAuthOrigin(request);

    if (pathname === '/admin' || (pathname.startsWith('/admin/') && !pathname.startsWith('/admin/login'))) {
      const adminCookie = request.cookies.get(PORTAL_COOKIE_NAMES.admin)?.value;
      const verifiedAdmin = await verifyPortalCookieEdge(adminCookie, 'admin');
      if (!verifiedAdmin) {
        const loginUrl = new URL('/admin/login', requestOrigin);
        const redirectRes = NextResponse.redirect(loginUrl);
        redirectRes.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        return redirectRes;
      }
    } else if (pathname === '/dealer' || pathname === '/dealer/') {
      const dealerCookie = request.cookies.get(PORTAL_COOKIE_NAMES.dealer)?.value;
      const verifiedDealer = await verifyPortalCookieEdge(dealerCookie, 'dealer');
      if (!verifiedDealer) {
        const loginUrl = new URL('/dealer/login', requestOrigin);
        const redirectRes = NextResponse.redirect(loginUrl);
        redirectRes.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        return redirectRes;
      }
    } else if (isProtectedCustomerPath(pathname)) {
      let customerAllowed = Boolean(authedCustomerUser?.email);
      if (!customerAllowed && (!supabaseUrl || !supabaseAnonKey || supabaseCheckOffline)) {
        const custCookie = request.cookies.get(PORTAL_COOKIE_NAMES.customer)?.value;
        customerAllowed = Boolean(await verifyPortalCookieEdge(custCookie, 'customer'));
      }
      if (!customerAllowed) {
        const loginUrl = new URL('/customer/login', requestOrigin);
        loginUrl.searchParams.set('redirect', `${pathname}${search}`);
        const redirectRes = NextResponse.redirect(loginUrl);
        redirectRes.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        return redirectRes;
      }
    }
  }

  let portalContext: 'admin' | 'dealer' | 'customer' = 'customer';
  if (pathname.startsWith('/admin')) {
    portalContext = 'admin';
  } else if (pathname === '/dealer' || pathname === '/dealer/login' || pathname === '/dealer/register') {
    portalContext = 'dealer';
  }

  response.headers.set('X-Portal-Context', portalContext);

  if (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/admin') ||
    pathname.startsWith('/dealer') ||
    pathname.startsWith('/profile') ||
    pathname.startsWith('/customer') ||
    pathname.startsWith('/cart') ||
    pathname.startsWith('/wishlist') ||
    pathname.startsWith('/messages') ||
    pathname.startsWith('/notifications')
  ) {
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  }

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|icons/|icon\\.svg|icon-192\\.svg|manifest.*\\.json|sw\\.js|offline\\.html).*)',
  ],
};
