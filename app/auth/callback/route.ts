import { NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { sanitizeCustomerRedirect } from '@/lib/google-oauth';
import { PORTAL_COOKIE_NAMES, signPortalSession } from '@/lib/session-token';
import {
  getSupabaseServerEnv,
  syncSupabaseCustomerProfile,
} from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

function getRequestOrigin(request: Request): string {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get('x-forwarded-host');
  const forwardedProto = request.headers.get('x-forwarded-proto') || 'https';
  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }
  return url.origin;
}

function redirectToCustomerLoginError(origin: string, code: string, detail?: string): NextResponse {
  const errUrl = new URL('/customer/login', origin);
  errUrl.searchParams.set('error', code);
  if (detail) {
    errUrl.searchParams.set('error_description', detail);
  }
  return NextResponse.redirect(errUrl, { headers: NO_STORE_HEADERS });
}

/**
 * Real Supabase SSR/PKCE OAuth Callback Route (Customer Portal Only).
 * - Exchanges authorization `code` server-side via Supabase SSR client.
 * - Verifies authenticated user and syncs customer profile by Supabase `user.id`.
 * - Sets ONLY `dc_customer_session` HTTP-only cookie (never touches Dealer or Admin).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = getRequestOrigin(request);

  const oauthError = url.searchParams.get('error');
  const oauthErrorDesc = url.searchParams.get('error_description') || undefined;
  if (oauthError) {
    const mapped = oauthError === 'access_denied' ? 'google_cancelled' : 'google_callback_failed';
    return redirectToCustomerLoginError(origin, mapped, oauthErrorDesc);
  }

  const code = url.searchParams.get('code');
  const safeNext = sanitizeCustomerRedirect(url.searchParams.get('next'), '/');

  if (!code) {
    // Support redirects when Supabase returns to client /customer/callback or missing code
    const fallbackUrl = new URL('/customer/callback', origin);
    if (safeNext && safeNext !== '/') {
      fallbackUrl.searchParams.set('next', safeNext);
    }
    return NextResponse.redirect(fallbackUrl, { headers: NO_STORE_HEADERS });
  }

  const env = getSupabaseServerEnv();
  if (!env) {
    return redirectToCustomerLoginError(origin, 'supabase_not_configured');
  }

  const cookieStore = await cookies();
  const pendingCookies: Array<{
    name: string;
    value: string;
    options?: Parameters<typeof cookieStore.set>[2];
  }> = [];

  const supabase = createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        pendingCookies.push(...cookiesToSet);
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Handled directly on the returned NextResponse below
        }
      },
    },
  });

  try {
    const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
    if (exchangeError) {
      return redirectToCustomerLoginError(
        origin,
        'google_token_exchange_failed',
        exchangeError.message
      );
    }

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user || !user.email) {
      return redirectToCustomerLoginError(origin, 'google_profile_incomplete');
    }

    const { profile } = await syncSupabaseCustomerProfile(supabase, user);

    const customerToken = signPortalSession(
      {
        role: 'customer',
        sub: profile.id,
        email: profile.email.toLowerCase(),
      },
      14 * 24 * 60 * 60
    );

    const destination = new URL(safeNext, origin);
    const response = NextResponse.redirect(destination, { headers: NO_STORE_HEADERS });
    pendingCookies.forEach(({ name, value, options }) => {
      response.cookies.set(name, value, options);
    });
    response.cookies.set(PORTAL_COOKIE_NAMES.customer, customerToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 14 * 24 * 60 * 60,
    });
    return response;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : undefined;
    if (msg?.includes('role')) {
      await supabase.auth.signOut().catch(() => {});
      return redirectToCustomerLoginError(origin, 'not_customer_account', msg);
    }
    return redirectToCustomerLoginError(origin, 'google_callback_failed', msg);
  }
}
