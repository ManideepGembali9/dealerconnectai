
import crypto from 'crypto';
import { NextResponse } from 'next/server';
import {
  isValidPortalRole,
  PORTAL_COOKIE_NAMES,
  signPortalSession,
} from '@/lib/session-token';
import { getAllowedAdminEmails } from '@/lib/mail-otp';
import { verifyDealerLoginInServerDb } from '@/lib/server-db';
import { getResolvedPortalAuth } from '@/lib/server-auth';
import {
  createSupabaseRouteClient,
  syncSupabaseCustomerProfile,
} from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

const SESSION_MAX_AGE = {
  customer: 14 * 24 * 60 * 60,
  dealer: 7 * 24 * 60 * 60,
  admin: 7 * 24 * 60 * 60,
};

function cookieOptions(maxAge?: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    ...(typeof maxAge === 'number' ? { maxAge } : {}),
  };
}

function jsonError(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    { status, headers: NO_STORE_HEADERS }
  );
}

function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'Session authentication failed';
}

/**
 * GET /api/auth/session?portal=customer|dealer|admin
 *
 * Returns the authentication status of an individual portal
 * or all three independent portal sessions.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const portalParam = url.searchParams.get('portal');
  const resolved = await getResolvedPortalAuth(request);

  if (portalParam) {
    if (!isValidPortalRole(portalParam)) {
      return jsonError('Invalid portal identifier', 400);
    }

    const verified =
      portalParam === 'customer'
        ? resolved.customer
        : portalParam === 'dealer'
          ? resolved.dealer
          : resolved.admin;

    if (!verified) {
      return NextResponse.json(
        {
          authenticated: false,
          portal: portalParam,
        },
        {
          status: 401,
          headers: NO_STORE_HEADERS,
        }
      );
    }

    if (portalParam === 'dealer' && verified.dealerStatus !== 'approved') {
      return NextResponse.json(
        {
          authenticated: false,
          portal: 'dealer',
          error: 'Dealer account is not approved',
        },
        {
          status: 403,
          headers: NO_STORE_HEADERS,
        }
      );
    }

    return NextResponse.json(
      {
        authenticated: true,
        portal: portalParam,
        session: verified,
        ...(portalParam === 'dealer' && resolved.dealerRecord ? { dealer: resolved.dealerRecord } : {}),
      },
      { headers: NO_STORE_HEADERS }
    );
  }

  // Check each portal using its own independent resolved session.
  const customerSession = resolved.customer;
  const dealerSession = resolved.dealer;
  const adminSession = resolved.admin;

  return NextResponse.json(
    {
      sessions: {
        customer: customerSession
          ? { authenticated: true, ...customerSession }
          : { authenticated: false },

        dealer:
          dealerSession?.dealerStatus === 'approved'
            ? { authenticated: true, ...dealerSession }
            : { authenticated: false },

        admin: adminSession
          ? { authenticated: true, ...adminSession }
          : { authenticated: false },
      },
    },
    { headers: NO_STORE_HEADERS }
  );
}

/**
 * Issue a portal-scoped HMAC HTTP-only cookie after validating portal rules.
 * - Admin Portal authenticates directly using configured ADMIN_GMAIL and password.
 * - Customer & Dealer Portals remain isolated with their own authentication flows.
 */
export async function POST(request: Request) {
  try {
    const body: unknown = await request.json();

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonError('Invalid request body', 400);
    }

    const data = body as Record<string, unknown>;

    const portal = data.portal;
    const emailRaw = normalizeEmail(data.email);
    const password = typeof data.password === 'string' ? data.password : '';

    if (!isValidPortalRole(portal)) {
      return jsonError(
        'Valid portal (customer, dealer, or admin) is required',
        400
      );
    }

    if (!emailRaw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
      return jsonError('Valid account email is required', 400);
    }

    // 1. ADMIN PORTAL AUTHENTICATION (Configured ADMIN_GMAIL + Password)
    if (portal === 'admin') {
      const allowedAdmins = getAllowedAdminEmails();
      if (allowedAdmins.length === 0) {
        return jsonError(
          'Admin authentication is not configured. Set ADMIN_GMAIL on the server.',
          503
        );
      }

      const configuredAdminPw = process.env.ADMIN_MASTER_PASSWORD?.trim();
      if (!configuredAdminPw) {
        return jsonError(
          'Admin authentication is not configured. Set ADMIN_MASTER_PASSWORD on the server.',
          503
        );
      }

      if (!allowedAdmins.includes(emailRaw)) {
        return jsonError('This account does not have admin access.', 403);
      }

      if (!password) {
        return jsonError('Admin password is required.', 401);
      }

      const providedDigest = crypto.createHash('sha256').update(password).digest();
      const expectedDigest = crypto.createHash('sha256').update(configuredAdminPw).digest();
      const passwordOk = crypto.timingSafeEqual(providedDigest, expectedDigest);

      if (!passwordOk) {
        return jsonError('Invalid admin credentials.', 401);
      }

      const token = signPortalSession({
        role: 'admin',
        sub: `admin:${emailRaw}`,
        email: emailRaw,
      });
      const response = NextResponse.json(
        { success: true, portal: 'admin', email: emailRaw },
        { headers: NO_STORE_HEADERS }
      );
      response.cookies.set(
        PORTAL_COOKIE_NAMES.admin,
        token,
        cookieOptions(SESSION_MAX_AGE.admin)
      );
      return response;
    }

    // -----------------------------------------------
    // 2. DEALER AUTHENTICATION (Approved dealers only)
    // -----------------------------------------------
    if (portal === 'dealer') {
      if (!password) {
        return jsonError('Dealer password is required.', 401);
      }

      const verification = verifyDealerLoginInServerDb(emailRaw, password);

      if (!verification.ok || !verification.dealer) {
        const statusCode =
          verification.error?.toLowerCase().includes('password') ? 401 : 403;

        return jsonError(
          verification.error || 'Only approved dealers can access the Dealer Dashboard.',
          statusCode
        );
      }

      const dealer = verification.dealer;

      if (dealer.status !== 'approved') {
        return jsonError('Dealer account is not approved.', 403);
      }

      const dealerEmail = dealer.email.toLowerCase();

      const token = signPortalSession({
        role: 'dealer',
        sub: dealer.id,
        email: dealerEmail,
        dealerId: dealer.id,
        dealerStatus: dealer.status,
      });

      const response = NextResponse.json(
        {
          success: true,
          portal: 'dealer',
          dealerId: dealer.id,
          email: dealerEmail,
          dealer,
        },
        { headers: NO_STORE_HEADERS }
      );

      response.cookies.set(
        PORTAL_COOKIE_NAMES.dealer,
        token,
        cookieOptions(SESSION_MAX_AGE.dealer)
      );

      return response;
    }

    // -----------------------------------------------
    // 3. CUSTOMER AUTHENTICATION (Strict Supabase Auth + Customer Role Check)
    // -----------------------------------------------
    const { supabase, applyCookies } = await createSupabaseRouteClient();
    if (!supabase) {
      return jsonError('Supabase authentication is not configured.', 503);
    }

    let authedUser = (await supabase.auth.getUser()).data.user;
    if (!authedUser && password) {
      const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
        email: emailRaw,
        password,
      });
      if (signInError || !signInData.user) {
        return jsonError(signInError?.message || 'Invalid customer credentials.', 401);
      }
      authedUser = signInData.user;
    }

    if (!authedUser || !authedUser.email) {
      return jsonError('Customer credentials or valid Supabase session required.', 401);
    }

    let syncedProfile;
    try {
      const synced = await syncSupabaseCustomerProfile(supabase, authedUser);
      syncedProfile = synced.profile;
    } catch (roleErr: unknown) {
      await supabase.auth.signOut().catch(() => {});
      return applyCookies(
        jsonError(
          roleErr instanceof Error
            ? roleErr.message
            : 'This account is not permitted in the Customer portal.',
          403
        )
      );
    }

    if ((syncedProfile.preferences as Record<string, unknown>)?.account_status === 'suspended') {
      await supabase.auth.signOut().catch(() => {});
      return applyCookies(
        jsonError('Your customer account has been suspended. Please contact support.', 403)
      );
    }

    const token = signPortalSession({
      role: 'customer',
      sub: syncedProfile.id,
      email: syncedProfile.email.toLowerCase(),
    });

    const response = NextResponse.json(
      {
        success: true,
        portal: 'customer',
        customerId: syncedProfile.id,
        email: syncedProfile.email.toLowerCase(),
      },
      { headers: NO_STORE_HEADERS }
    );
    response.cookies.set(
      PORTAL_COOKIE_NAMES.customer,
      token,
      cookieOptions(SESSION_MAX_AGE.customer)
    );
    return applyCookies(response);
  } catch (error: unknown) {
    console.error('Portal session authentication failed:', error);
    return jsonError(getErrorMessage(error), 500);
  }
}

/**
 * DELETE /api/auth/session?portal=customer|dealer|admin
 *
 * Logs out only the requested portal.
 * Other portal cookies remain unchanged.
 */
export async function DELETE(request: Request) {
  const url = new URL(request.url);
  const portalParam = url.searchParams.get('portal');

  if (!isValidPortalRole(portalParam)) {
    return jsonError('Specify ?portal=customer|dealer|admin', 400);
  }

  let applyCookies = (res: NextResponse) => res;
  if (portalParam === 'customer') {
    const routeClient = await createSupabaseRouteClient();
    applyCookies = routeClient.applyCookies;
    if (routeClient.supabase) {
      await routeClient.supabase.auth.signOut().catch(() => {});
    }
  }

  const response = NextResponse.json(
    {
      success: true,
      loggedOutPortal: portalParam,
    },
    { headers: NO_STORE_HEADERS }
  );
  response.cookies.set(PORTAL_COOKIE_NAMES[portalParam], '', cookieOptions(0));
  return applyCookies(response);
}
