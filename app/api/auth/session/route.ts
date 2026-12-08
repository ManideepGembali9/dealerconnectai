
import crypto from 'crypto';
import { NextResponse } from 'next/server';
import {
  isValidPortalRole,
  PORTAL_COOKIE_NAMES,
  signPortalSession,
} from '@/lib/session-token';
import { getServerDb, mutateServerDb, verifyDealerLoginInServerDb } from '@/lib/server-db';
import { getAllowedAdminEmails, getResolvedPortalAuth } from '@/lib/server-auth';
import {
  createSupabaseAdminClient,
  findSupabaseAuthUserByEmail,
  getSupabaseUserRoles,
  syncApprovedDealerAuthOnLogin,
  verifySupabaseUserPasswordStateless,
} from '@/lib/supabase/admin';
import type { Dealer } from '@/lib/types';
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
    // 2. DEALER AUTHENTICATION (Admin-approved dealers only)
    // -----------------------------------------------
    if (portal === 'dealer') {
      if (!password) {
        return jsonError('Dealer password is required.', 401);
      }

      if (getAllowedAdminEmails().includes(emailRaw)) {
        return jsonError('Administrator accounts must sign in through the Admin Portal.', 403);
      }

      const supabaseAdmin = createSupabaseAdminClient();
      const serverDb = getServerDb();

      let supaDealerRow: Record<string, unknown> | null = null;
      if (supabaseAdmin) {
        const { data } = await supabaseAdmin
          .from('dealers')
          .select('*')
          .eq('email', emailRaw)
          .limit(1)
          .maybeSingle();
        if (data) supaDealerRow = data as Record<string, unknown>;
      }

      const serverDealer =
        serverDb.dealers.find((d) => d.email.toLowerCase() === emailRaw) || null;
      const pendingApp =
        serverDb.dealerApplications.find((a) => a.email.toLowerCase() === emailRaw) || null;

      // Resolve authoritative status (preferring persistent Supabase DB row when present)
      const authoritativeStatus = supaDealerRow
        ? String(supaDealerRow.status || 'pending')
        : serverDealer
          ? serverDealer.status
          : pendingApp
            ? pendingApp.status
            : null;

      if (!authoritativeStatus) {
        return jsonError(
          'Dealer account not found. Submit a dealership application first.',
          403
        );
      }

      if (authoritativeStatus !== 'approved') {
        if (authoritativeStatus === 'rejected') {
          const supaPrefs =
            supaDealerRow?.preferences && typeof supaDealerRow.preferences === 'object'
              ? (supaDealerRow.preferences as Record<string, unknown>)
              : {};
          const reason =
            (typeof supaPrefs.rejection_reason === 'string' && supaPrefs.rejection_reason) ||
            pendingApp?.rejection_reason ||
            '';
          return jsonError(
            `Your dealer application was rejected${reason ? `: ${reason}` : '.'}`,
            403
          );
        }
        if (authoritativeStatus === 'pending' || authoritativeStatus === 'under_review') {
          return jsonError(
            `Your dealer application is currently "${authoritativeStatus.replace('_', ' ')}". Wait for Admin approval.`,
            403
          );
        }
        return jsonError(
          `Dealer account is ${authoritativeStatus}. Only Admin-approved dealers can sign in.`,
          403
        );
      }

      let existingAuthUser = null;
      if (supabaseAdmin) {
        const lookup = await findSupabaseAuthUserByEmail(supabaseAdmin, emailRaw, [
          typeof supaDealerRow?.user_id === 'string' ? supaDealerRow.user_id : null,
        ]);
        existingAuthUser = lookup.user;
      }

      // If this account exists in Supabase Auth (e.g. an existing Customer approved as Dealer),
      // require granted `'dealer'` role in `user_roles` AND verify against existing Supabase credentials.
      if (existingAuthUser && supabaseAdmin) {
        const roles = await getSupabaseUserRoles(supabaseAdmin, existingAuthUser.id);
        if (roles.includes('admin')) {
          return jsonError('Administrator accounts must sign in through the Admin Portal.', 403);
        }
        if (!roles.includes('dealer')) {
          return jsonError(
            'Your account has not been granted the Dealer role yet. Wait for Admin approval.',
            403
          );
        }

        const authRes = await verifySupabaseUserPasswordStateless(emailRaw, password);
        if (!authRes.ok) {
          return jsonError('Invalid dealer password.', 401);
        }

        if (supaDealerRow && !supaDealerRow.user_id) {
          await supabaseAdmin
            .from('dealers')
            .update({ user_id: existingAuthUser.id })
            .eq('id', String(supaDealerRow.id))
            .is('user_id', null);
        }
      } else {
        // Legacy seeded demo dealer or newly approved non-Customer dealer
        const verification = verifyDealerLoginInServerDb(emailRaw, password);
        if (!verification.ok || !verification.dealer) {
          const statusCode =
            verification.error?.toLowerCase().includes('password') ? 401 : 403;
          return jsonError(
            verification.error || 'Only approved dealers can access the Dealer Dashboard.',
            statusCode
          );
        }

        const verifiedDealerId =
          (typeof supaDealerRow?.id === 'string' && supaDealerRow.id) ||
          verification.dealer.id;
        await syncApprovedDealerAuthOnLogin({
          email: emailRaw,
          password,
          dealerId: verifiedDealerId,
          ownerName: verification.dealer.owner_name,
          shopName: verification.dealer.shop_name,
        }).catch(() => {});
      }

      // Build/hydrate Dealer record for session response
      const dealer: Dealer = serverDealer
        ? { ...serverDealer, status: 'approved' }
        : {
            id: String(supaDealerRow!.id),
            shop_name: String(supaDealerRow!.shop_name || ''),
            description:
              typeof (supaDealerRow!.preferences as Record<string, unknown> | undefined)?.description ===
              'string'
                ? String((supaDealerRow!.preferences as Record<string, unknown>).description)
                : null,
            owner_name: String(supaDealerRow!.owner_name || ''),
            email: emailRaw,
            phone: String(supaDealerRow!.phone || ''),
            whatsapp:
              typeof supaDealerRow!.whatsapp === 'string' ? supaDealerRow!.whatsapp : null,
            address: String(supaDealerRow!.address || ''),
            village:
              typeof supaDealerRow!.village === 'string' ? supaDealerRow!.village : null,
            city: String(supaDealerRow!.city || ''),
            district:
              typeof supaDealerRow!.district === 'string' ? supaDealerRow!.district : 'Konaseema',
            state:
              typeof supaDealerRow!.state === 'string' ? supaDealerRow!.state : 'Andhra Pradesh',
            pin_code: String(supaDealerRow!.pin_code || ''),
            gst_number:
              typeof supaDealerRow!.gst_number === 'string' ? supaDealerRow!.gst_number : null,
            logo_url:
              typeof supaDealerRow!.logo_url === 'string' ? supaDealerRow!.logo_url : null,
            banner_url:
              typeof supaDealerRow!.banner_url === 'string' ? supaDealerRow!.banner_url : null,
            map_lat: typeof supaDealerRow!.map_lat === 'number' ? supaDealerRow!.map_lat : 16.5787,
            map_lng: typeof supaDealerRow!.map_lng === 'number' ? supaDealerRow!.map_lng : 82.0061,
            working_hours: (supaDealerRow!.working_hours as Dealer['working_hours']) || {
              mon_sat: '09:00 AM - 09:00 PM',
              sun: '10:00 AM - 02:00 PM',
            },
            rating: Number(supaDealerRow!.rating) || 0,
            rating_count: Number(supaDealerRow!.rating_count) || 0,
            status: 'approved',
            auth_user_id: existingAuthUser?.id || String(supaDealerRow!.id),
            business_category_id:
              typeof supaDealerRow!.business_category_id === 'string'
                ? supaDealerRow!.business_category_id
                : null,
            delivery_available: supaDealerRow!.delivery_available !== false,
            pickup_available: supaDealerRow!.pickup_available !== false,
            home_delivery_radius_km: Number(supaDealerRow!.home_delivery_radius_km) || 10,
            product_count: Number(supaDealerRow!.product_count) || 0,
            view_count: Number(supaDealerRow!.view_count) || 0,
            created_at: String(supaDealerRow!.created_at || new Date().toISOString()),
            updated_at: new Date().toISOString(),
            approved_at:
              typeof supaDealerRow!.approved_at === 'string'
                ? supaDealerRow!.approved_at
                : new Date().toISOString(),
          };

      mutateServerDb((state) => {
        const idx = state.dealers.findIndex(
          (d) => d.id === dealer.id || d.email.toLowerCase() === emailRaw
        );
        if (idx >= 0) {
          state.dealers[idx] = { ...state.dealers[idx], ...dealer, status: 'approved' };
        } else {
          state.dealers = [dealer, ...state.dealers];
        }
      });

      const dealerEmail = dealer.email.toLowerCase();

      const token = signPortalSession({
        role: 'dealer',
        sub: dealer.id,
        email: dealerEmail,
        dealerId: dealer.id,
        dealerStatus: 'approved',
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
