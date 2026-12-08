import { NextResponse } from 'next/server';
import {
  OAUTH_NEXT_COOKIE,
  OAUTH_PORTAL_COOKIE,
  resolveOAuthOrigin,
  sanitizeCustomerRedirect,
  sanitizeDealerRedirect,
  type OAuthPortal,
} from '@/lib/google-oauth';
import { createSupabaseRouteClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

/**
 * Initiates Customer-Only Supabase Google OAuth flow.
 * Resolves origin dynamically from `NEXT_PUBLIC_APP_URL` / request host,
 * uses clean `/auth/callback` without query-string mismatches, and never simulates accounts.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = resolveOAuthOrigin(request);
  const rawPortal = url.searchParams.get('portal');
  const portal: OAuthPortal = rawPortal === 'dealer' ? 'dealer' : 'customer';
  const safeNext =
    portal === 'dealer'
      ? sanitizeDealerRedirect(url.searchParams.get('next'), '/dealer')
      : sanitizeCustomerRedirect(url.searchParams.get('next'), '/');
  const wantsJson =
    url.searchParams.get('format') === 'json' ||
    request.headers.get('accept')?.includes('application/json');

  const { supabase, applyCookies } = await createSupabaseRouteClient();
  if (!supabase) {
    if (wantsJson) {
      return NextResponse.json(
        { error: 'Supabase authentication is not configured.' },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    const errUrl = new URL(portal === 'dealer' ? '/dealer/login' : '/customer/login', origin);
    errUrl.searchParams.set('error', 'supabase_not_configured');
    return NextResponse.redirect(errUrl, { headers: NO_STORE_HEADERS });
  }

  const redirectTo = `${origin}/auth/callback`;
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      queryParams: {
        access_type: 'online',
        prompt: 'select_account',
      },
    },
  });

  if (error || !data?.url) {
    if (wantsJson) {
      return NextResponse.json(
        { error: error?.message || 'Unable to initiate Google OAuth with Supabase.' },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }
    const errUrl = new URL(portal === 'dealer' ? '/dealer/login' : '/customer/login', origin);
    errUrl.searchParams.set('error', 'google_not_configured');
    return NextResponse.redirect(errUrl, { headers: NO_STORE_HEADERS });
  }

  const attachNextCookie = (res: NextResponse) => {
    res.cookies.set(OAUTH_NEXT_COOKIE, safeNext, {
      httpOnly: false,
      sameSite: 'lax',
      secure: origin.startsWith('https://'),
      path: '/',
      maxAge: 600,
    });
    res.cookies.set(OAUTH_PORTAL_COOKIE, portal, {
      httpOnly: false,
      sameSite: 'lax',
      secure: origin.startsWith('https://'),
      path: '/',
      maxAge: 600,
    });
    return applyCookies(res);
  };

  if (wantsJson) {
    return attachNextCookie(
      NextResponse.json(
        {
          mode: 'oauth',
          portal,
          authUrl: data.url,
          redirectTo,
          nextPath: safeNext,
        },
        { headers: NO_STORE_HEADERS }
      )
    );
  }

  return attachNextCookie(NextResponse.redirect(data.url, { headers: NO_STORE_HEADERS }));
}
