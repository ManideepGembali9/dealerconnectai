import { NextResponse } from 'next/server';
import {
  OAUTH_NEXT_COOKIE,
  resolveOAuthOrigin,
  sanitizeCustomerRedirect,
} from '@/lib/google-oauth';
import { extractCookieValue } from '@/lib/otp-store';
import { PORTAL_COOKIE_NAMES, signPortalSession } from '@/lib/session-token';
import {
  createSupabaseRouteClient,
  syncSupabaseCustomerProfile,
} from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

function clearOAuthNextCookie(res: NextResponse) {
  res.cookies.set(OAUTH_NEXT_COOKIE, '', {
    path: '/',
    maxAge: 0,
  });
  return res;
}

function redirectToCustomerLoginError(origin: string, code: string, detail?: string): NextResponse {
  const errUrl = new URL('/customer/login', origin);
  errUrl.searchParams.set('error', code);
  if (detail) {
    errUrl.searchParams.set('error_description', detail);
  }
  return clearOAuthNextCookie(NextResponse.redirect(errUrl, { headers: NO_STORE_HEADERS }));
}

/**
 * Real Supabase SSR/PKCE OAuth Callback Route (Customer Portal Only).
 * - Exchanges authorization `code` server-side via Supabase SSR client.
 * - Verifies authenticated user and syncs customer profile by Supabase `user.id`.
 * - Sets ONLY `dc_customer_session` HTTP-only cookie (never touches Dealer or Admin).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = resolveOAuthOrigin(request);

  const oauthError = url.searchParams.get('error');
  const oauthErrorDesc = url.searchParams.get('error_description') || undefined;
  if (oauthError) {
    const mapped = oauthError === 'access_denied' ? 'google_cancelled' : 'google_callback_failed';
    return redirectToCustomerLoginError(origin, mapped, oauthErrorDesc);
  }

  const code = url.searchParams.get('code');
  const cookieNext = extractCookieValue(request.headers.get('cookie'), OAUTH_NEXT_COOKIE);
  const safeNext = sanitizeCustomerRedirect(url.searchParams.get('next') || cookieNext, '/');

  if (!code) {
    const fallbackUrl = new URL('/customer/callback', origin);
    if (safeNext && safeNext !== '/') {
      fallbackUrl.searchParams.set('next', safeNext);
    }
    return clearOAuthNextCookie(NextResponse.redirect(fallbackUrl, { headers: NO_STORE_HEADERS }));
  }

  const { supabase, applyCookies } = await createSupabaseRouteClient();
  if (!supabase) {
    return redirectToCustomerLoginError(origin, 'supabase_not_configured');
  }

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

    if ((profile.preferences as Record<string, unknown>)?.account_status === 'suspended') {
      await supabase.auth.signOut().catch(() => {});
      return applyCookies(
        redirectToCustomerLoginError(
          origin,
          'google_callback_failed',
          'Your customer account has been suspended.'
        )
      );
    }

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
    response.cookies.set(PORTAL_COOKIE_NAMES.customer, customerToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: origin.startsWith('https://') || process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 14 * 24 * 60 * 60,
    });
    return clearOAuthNextCookie(applyCookies(response));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : undefined;
    if (msg?.includes('role')) {
      await supabase.auth.signOut().catch(() => {});
      return applyCookies(redirectToCustomerLoginError(origin, 'not_customer_account', msg));
    }
    return redirectToCustomerLoginError(origin, 'google_callback_failed', msg);
  }
}
