import { NextResponse } from 'next/server';
import {
  OAUTH_NEXT_COOKIE,
  OAUTH_PORTAL_COOKIE,
  resolveOAuthOrigin,
  sanitizeCustomerRedirect,
  sanitizeDealerRedirect,
  type OAuthPortal,
} from '@/lib/google-oauth';
import { getAllowedAdminEmails } from '@/lib/mail-otp';
import { extractCookieValue } from '@/lib/otp-store';
import { getServerDb } from '@/lib/server-db';
import { PORTAL_COOKIE_NAMES, signPortalSession } from '@/lib/session-token';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  createSupabaseRouteClient,
  syncSupabaseCustomerProfile,
} from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

function clearOAuthCookies(res: NextResponse) {
  res.cookies.set(OAUTH_NEXT_COOKIE, '', {
    path: '/',
    maxAge: 0,
  });
  res.cookies.set(OAUTH_PORTAL_COOKIE, '', {
    path: '/',
    maxAge: 0,
  });
  return res;
}

function redirectToPortalLoginError(
  origin: string,
  portal: OAuthPortal,
  code: string,
  detail?: string
): NextResponse {
  const errUrl = new URL(portal === 'dealer' ? '/dealer/login' : '/customer/login', origin);
  errUrl.searchParams.set('error', code);
  if (detail) {
    errUrl.searchParams.set('error_description', detail);
  }
  return clearOAuthCookies(NextResponse.redirect(errUrl, { headers: NO_STORE_HEADERS }));
}

/**
 * Real Supabase SSR/PKCE OAuth Callback Route (Isolated Customer & Dealer Portals).
 * - Exchanges authorization `code` server-side via Supabase SSR client.
 * - Verifies portal isolation (Customer vs Dealer) and never exposes cross-portal cookies.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = resolveOAuthOrigin(request);

  const cookieHeader = request.headers.get('cookie');
  const rawPortal =
    url.searchParams.get('portal') || extractCookieValue(cookieHeader, OAUTH_PORTAL_COOKIE);
  const portal: OAuthPortal = rawPortal === 'dealer' ? 'dealer' : 'customer';

  const oauthError = url.searchParams.get('error');
  const oauthErrorDesc = url.searchParams.get('error_description') || undefined;
  if (oauthError) {
    const mapped = oauthError === 'access_denied' ? 'google_cancelled' : 'google_callback_failed';
    return redirectToPortalLoginError(origin, portal, mapped, oauthErrorDesc);
  }

  const code = url.searchParams.get('code');
  const cookieNext = extractCookieValue(cookieHeader, OAUTH_NEXT_COOKIE);
  const safeNext =
    portal === 'dealer'
      ? sanitizeDealerRedirect(url.searchParams.get('next') || cookieNext, '/dealer')
      : sanitizeCustomerRedirect(url.searchParams.get('next') || cookieNext, '/');

  if (!code) {
    if (portal === 'dealer') {
      return redirectToPortalLoginError(origin, 'dealer', 'google_callback_failed');
    }
    const fallbackUrl = new URL('/customer/callback', origin);
    if (safeNext && safeNext !== '/') {
      fallbackUrl.searchParams.set('next', safeNext);
    }
    return clearOAuthCookies(NextResponse.redirect(fallbackUrl, { headers: NO_STORE_HEADERS }));
  }

  const { supabase, applyCookies } = await createSupabaseRouteClient();
  if (!supabase) {
    return redirectToPortalLoginError(origin, portal, 'supabase_not_configured');
  }

  try {
    const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
    if (exchangeError) {
      return redirectToPortalLoginError(
        origin,
        portal,
        'google_token_exchange_failed',
        exchangeError.message
      );
    }

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user || !user.email) {
      return redirectToPortalLoginError(origin, portal, 'google_profile_incomplete');
    }

    const cleanEmail = user.email.trim().toLowerCase();

    // DEALER GOOGLE OAUTH FLOW (Isolated Dealer Session Only)
    if (portal === 'dealer') {
      const allowedAdmins = getAllowedAdminEmails();
      if (allowedAdmins.includes(cleanEmail)) {
        await supabase.auth.signOut().catch(() => {});
        return applyCookies(
          redirectToPortalLoginError(
            origin,
            'dealer',
            'not_dealer_account',
            'Administrator accounts must sign in through the Admin Portal.'
          )
        );
      }

      const supabaseAdmin = createSupabaseAdminClient();
      const roleClient = supabaseAdmin || supabase;
      const { data: roleRow } = await roleClient
        .from('user_roles')
        .select('role')
        .eq('user_id', user.id)
        .maybeSingle();

      if (roleRow?.role && roleRow.role !== 'dealer') {
        await supabase.auth.signOut().catch(() => {});
        return applyCookies(
          redirectToPortalLoginError(
            origin,
            'dealer',
            'not_dealer_account',
            `This Google email is already registered under the ${roleRow.role} account type.`
          )
        );
      }

      const db = getServerDb();
      const matchedDealer = db.dealers.find((d) => d.email.toLowerCase() === cleanEmail);
      const matchedApp = db.dealerApplications.find((a) => a.email.toLowerCase() === cleanEmail);

      if (!matchedDealer || matchedDealer.status !== 'approved') {
        await supabase.auth.signOut().catch(() => {});
        if (matchedApp && (matchedApp.status === 'pending' || matchedApp.status === 'under_review')) {
          return applyCookies(
            redirectToPortalLoginError(
              origin,
              'dealer',
              'dealer_pending',
              `Application ${matchedApp.id} for "${matchedApp.shop_name}" is currently ${matchedApp.status === 'under_review' ? 'under review' : 'pending admin approval'}.`
            )
          );
        }
        if (matchedApp && matchedApp.status === 'rejected') {
          return applyCookies(
            redirectToPortalLoginError(
              origin,
              'dealer',
              'dealer_rejected',
              `Application ${matchedApp.id} was not approved.${matchedApp.rejection_reason ? ` Reason: ${matchedApp.rejection_reason}` : ''}`
            )
          );
        }
        if (matchedDealer) {
          return applyCookies(
            redirectToPortalLoginError(
              origin,
              'dealer',
              'dealer_suspended',
              `Your dealership account is currently ${matchedDealer.status}.`
            )
          );
        }
        return applyCookies(
          redirectToPortalLoginError(
            origin,
            'dealer',
            'dealer_not_found',
            `No dealership account found for ${cleanEmail}. Please register your dealership first.`
          )
        );
      }

      // Lock Supabase role to 'dealer' (if role write fails, clear SSR cookie so it cannot leak as customer)
      let lockedDealerRole = roleRow?.role === 'dealer';
      if (!lockedDealerRole) {
        const { error: insertRoleErr } = await roleClient
          .from('user_roles')
          .insert({ user_id: user.id, role: 'dealer' });
        lockedDealerRole = !insertRoleErr || insertRoleErr.code === '23505';
      }
      if (!lockedDealerRole) {
        await supabase.auth.signOut().catch(() => {});
      }

      const dealerToken = signPortalSession(
        {
          role: 'dealer',
          sub: matchedDealer.id,
          email: cleanEmail,
          dealerId: matchedDealer.id,
          dealerStatus: 'approved',
        },
        7 * 24 * 60 * 60
      );

      const destination = new URL(safeNext, origin);
      const response = NextResponse.redirect(destination, { headers: NO_STORE_HEADERS });
      response.cookies.set(PORTAL_COOKIE_NAMES.dealer, dealerToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: origin.startsWith('https://') || process.env.NODE_ENV === 'production',
        path: '/',
        maxAge: 7 * 24 * 60 * 60,
      });
      return clearOAuthCookies(applyCookies(response));
    }

    // CUSTOMER GOOGLE OAUTH FLOW (Isolated Customer Session Only)
    const { profile } = await syncSupabaseCustomerProfile(supabase, user);

    if ((profile.preferences as Record<string, unknown>)?.account_status === 'suspended') {
      await supabase.auth.signOut().catch(() => {});
      return applyCookies(
        redirectToPortalLoginError(
          origin,
          'customer',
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
    return clearOAuthCookies(applyCookies(response));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : undefined;
    if (msg?.includes('role')) {
      await supabase.auth.signOut().catch(() => {});
      return applyCookies(
        redirectToPortalLoginError(
          origin,
          portal,
          portal === 'dealer' ? 'not_dealer_account' : 'not_customer_account',
          msg
        )
      );
    }
    return redirectToPortalLoginError(origin, portal, 'google_callback_failed', msg);
  }
}
