import { NextResponse } from 'next/server';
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

/**
 * Verifies the active Supabase Auth session server-side, syncs the customer
 * profile into public.customer_profiles & user_roles, and issues ONLY the
 * customer HTTP-only cookie. Never accepts unverified emails or fake logins.
 */
async function handleVerifiedSupabaseCustomerSession() {
  const { supabase, applyCookies } = await createSupabaseRouteClient();
  if (!supabase) {
    return NextResponse.json(
      { authenticated: false, error: 'Supabase authentication is not configured.' },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user || !user.email) {
    return NextResponse.json(
      { authenticated: false, error: 'No active authenticated Google/Supabase session found.' },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const { profile, isNewCustomer } = await syncSupabaseCustomerProfile(supabase, user);

    const customerToken = signPortalSession(
      {
        role: 'customer',
        sub: profile.id,
        email: profile.email.toLowerCase(),
      },
      14 * 24 * 60 * 60
    );

    if ((profile.preferences as Record<string, unknown>)?.account_status === 'suspended') {
      await supabase.auth.signOut().catch(() => {});
      return applyCookies(
        NextResponse.json(
          { authenticated: false, error: 'Your customer account has been suspended.' },
          { status: 403, headers: NO_STORE_HEADERS }
        )
      );
    }

    const res = NextResponse.json(
      {
        authenticated: true,
        portal: 'customer',
        customer: profile,
        isNewCustomer,
      },
      { headers: NO_STORE_HEADERS }
    );

    res.cookies.set(PORTAL_COOKIE_NAMES.customer, customerToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 14 * 24 * 60 * 60,
    });

    return applyCookies(res);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Customer authentication failed';
    if (msg.includes('role')) {
      await supabase.auth.signOut().catch(() => {});
      return applyCookies(
        NextResponse.json(
          { authenticated: false, error: msg },
          { status: 403, headers: NO_STORE_HEADERS }
        )
      );
    }
    return NextResponse.json(
      { authenticated: false, error: msg },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }
}

export async function GET() {
  return handleVerifiedSupabaseCustomerSession();
}

export async function POST() {
  return handleVerifiedSupabaseCustomerSession();
}
