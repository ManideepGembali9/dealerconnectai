import { NextResponse } from 'next/server';
import { getSafeRequestOrigin, sanitizeCustomerRedirect } from '@/lib/google-oauth';
import { createSupabaseRouteClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = getSafeRequestOrigin(request);
  const safeNext = sanitizeCustomerRedirect(url.searchParams.get('next'), '/');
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
    const errUrl = new URL('/customer/login', origin);
    errUrl.searchParams.set('error', 'supabase_not_configured');
    return NextResponse.redirect(errUrl, { headers: NO_STORE_HEADERS });
  }

  const redirectTo = `${origin}/auth/callback?next=${encodeURIComponent(safeNext)}`;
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
    const errUrl = new URL('/customer/login', origin);
    errUrl.searchParams.set('error', 'google_not_configured');
    return NextResponse.redirect(errUrl, { headers: NO_STORE_HEADERS });
  }

  if (wantsJson) {
    return applyCookies(
      NextResponse.json(
        {
          mode: 'oauth',
          portal: 'customer',
          authUrl: data.url,
          nextPath: safeNext,
        },
        { headers: NO_STORE_HEADERS }
      )
    );
  }

  return applyCookies(NextResponse.redirect(data.url, { headers: NO_STORE_HEADERS }));
}
