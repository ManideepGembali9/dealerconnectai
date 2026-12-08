import { NextResponse } from 'next/server';
import { getResolvedPortalAuth, unauthorizedResponse } from '@/lib/server-auth';
import {
  getServerDb,
  mutateServerDb,
  toPublicCustomerProfile,
} from '@/lib/server-db';
import { PORTAL_COOKIE_NAMES, signPortalSession } from '@/lib/session-token';
import { getPinCentroid, isValidIndianPin } from '@/lib/geo';
import { createConfirmedSupabaseCustomer } from '@/lib/supabase/admin';
import {
  createSupabaseRouteClient,
  createSupabaseServerClient,
  syncSupabaseCustomerProfile,
} from '@/lib/supabase/server';
import type { CustomerProfile } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge,
  };
}

/**
 * GET /api/customers
 * - Admin: returns all registered customers with enquiry counts
 * - Customer: returns the authenticated Supabase customer's own profile (401 when unauthenticated)
 */
export async function GET(request: Request) {
  const auth = await getResolvedPortalAuth(request);
  const db = getServerDb();

  if (auth.admin) {
    const customers = db.customers.map((c) => {
      const publicProfile = toPublicCustomerProfile(c);
      const emailLower = c.email.toLowerCase();
      const enquiryCount = db.enquiries.filter(
        (e) =>
          e.customer_id === c.id ||
          (e.customer_email && e.customer_email.toLowerCase() === emailLower)
      ).length;
      const state = db.customerStates[c.id];
      return {
        ...publicProfile,
        status: c.status || 'active',
        enquiry_count: enquiryCount,
        search_count: state ? state.wishlist.length + state.cart.length + state.compare.length + 1 : 1,
      };
    });
    return NextResponse.json({ customers }, { headers: NO_STORE_HEADERS });
  }

  if (auth.customer) {
    const supabase = await createSupabaseServerClient();
    if (!supabase) {
      return NextResponse.json(
        { error: 'Supabase authentication is not configured.' },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    try {
      const { data: existingRow } = await supabase
        .from('customer_profiles')
        .select('*')
        .eq('id', auth.customer.sub)
        .maybeSingle();

      if (existingRow) {
        const profile: CustomerProfile = {
          id: existingRow.id,
          full_name: existingRow.full_name,
          email: existingRow.email,
          phone: existingRow.phone ?? null,
          pin_code: existingRow.pin_code ?? null,
          preferred_city: existingRow.preferred_city ?? null,
          preferred_location: (existingRow.preferred_location as Record<string, unknown>) || {},
          avatar_url: existingRow.avatar_url ?? null,
          preferences: (existingRow.preferences as Record<string, unknown>) || {},
          created_at: existingRow.created_at,
          updated_at: existingRow.updated_at,
        };
        return NextResponse.json({ customer: profile }, { headers: NO_STORE_HEADERS });
      }

      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError || !user || !user.email) {
        return unauthorizedResponse('Customer authentication required', 401);
      }

      const { profile } = await syncSupabaseCustomerProfile(supabase, user, {
        readOnlyIfExists: true,
      });
      return NextResponse.json({ customer: profile }, { headers: NO_STORE_HEADERS });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to load customer profile';
      return NextResponse.json({ error: msg }, { status: 403, headers: NO_STORE_HEADERS });
    }
  }

  return unauthorizedResponse('Authentication required', 401);
}

/**
 * POST /api/customers
 * Real Supabase Auth Customer operations:
 * - signup: supabase.auth.signUp + customer_profiles sync
 * - login: supabase.auth.signInWithPassword + customer_profiles sync (no demo fallbacks)
 * - google: verifies authenticated Supabase Google user strictly server-side
 * - update: updates authenticated customer's own profile in public.customer_profiles & Supabase Auth
 * - status: Admin-only customer account moderation
 */
export async function POST(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    const body = await request.json();
    const action = typeof body?.action === 'string' ? body.action.trim() : '';

    // 1. REAL CUSTOMER SIGN UP (Supabase Auth — immediate sign-in, no email confirmation)
    if (action === 'signup') {
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      const fullName = typeof body?.full_name === 'string' ? body.full_name.trim() : '';
      const phone = typeof body?.phone === 'string' ? body.phone.trim() : '';
      const pinCode = typeof body?.pin_code === 'string' ? body.pin_code.trim() : '';

      if (!fullName || fullName.length < 2) {
        return NextResponse.json(
          { error: 'Please enter your full name.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json(
          { error: 'Please enter a valid email address.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      if (!isValidIndianPin(pinCode)) {
        return NextResponse.json(
          { error: 'Please enter a valid 6-digit Indian PIN code.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      if (password.length < 6) {
        return NextResponse.json(
          { error: 'Password must be at least 6 characters.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const { supabase, applyCookies } = await createSupabaseRouteClient();
      if (!supabase) {
        return NextResponse.json(
          { error: 'Supabase authentication is not configured.' },
          { status: 503, headers: NO_STORE_HEADERS }
        );
      }

      const centroid = getPinCentroid(pinCode);
      const userMetadata = {
        full_name: fullName,
        phone: phone || null,
        pin_code: pinCode,
        preferred_city: centroid?.city || centroid?.label || `PIN ${pinCode}`,
      };

      // Prefer Admin API (email_confirm: true) so Supabase never sends signup confirmation emails
      // and never fails with "Error sending confirmation email".
      const adminCreate = await createConfirmedSupabaseCustomer({
        email,
        password,
        userMetadata,
      });

      let signedInUser = null;

      if (adminCreate.configured) {
        if (!adminCreate.user) {
          return applyCookies(
            NextResponse.json(
              { error: adminCreate.error || 'Unable to create customer account.' },
              { status: adminCreate.status || 400, headers: NO_STORE_HEADERS }
            )
          );
        }

        const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signInError || !signInData.user) {
          return applyCookies(
            NextResponse.json(
              {
                error:
                  signInError?.message ||
                  'Account created, but automatic sign-in failed. Please try signing in.',
              },
              { status: 400, headers: NO_STORE_HEADERS }
            )
          );
        }
        signedInUser = signInData.user;
      } else {
        // Fallback when SUPABASE_SERVICE_ROLE_KEY is absent locally: only succeeds without email confirmation
        const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
          email,
          password,
          options: {
            data: userMetadata,
          },
        });

        if (signUpError) {
          const lowerMsg = signUpError.message.toLowerCase();
          const isMailerError =
            lowerMsg.includes('confirmation email') || lowerMsg.includes('sending confirmation');
          const status = lowerMsg.includes('already') ? 409 : 400;
          return applyCookies(
            NextResponse.json(
              {
                error: isMailerError
                  ? 'Signup could not auto-confirm your account. Turn off "Confirm email" in Supabase Authentication -> Providers -> Email (or configure SUPABASE_SERVICE_ROLE_KEY on the server).'
                  : signUpError.message || 'Unable to create customer account.',
              },
              { status, headers: NO_STORE_HEADERS }
            )
          );
        }

        if (!signUpData.user || !signUpData.session) {
          return applyCookies(
            NextResponse.json(
              {
                error:
                  'Email confirmation is enabled in Supabase Auth. Disable "Confirm email" in Supabase Dashboard (Authentication -> Providers -> Email) or set SUPABASE_SERVICE_ROLE_KEY on the server for immediate login.',
              },
              { status: 400, headers: NO_STORE_HEADERS }
            )
          );
        }

        signedInUser = signUpData.user;
      }

      const { profile } = await syncSupabaseCustomerProfile(supabase, signedInUser, {
        full_name: fullName,
        phone: phone || null,
        pin_code: pinCode,
        preferred_city: centroid?.city || centroid?.label || `PIN ${pinCode}`,
        preferred_location: centroid
          ? {
              lat: centroid.lat,
              lng: centroid.lng,
              city: centroid.city || centroid.label,
              pin_code: pinCode,
            }
          : { pin_code: pinCode },
      });

      const token = signPortalSession(
        { role: 'customer', sub: profile.id, email: profile.email },
        14 * 24 * 60 * 60
      );
      const db = getServerDb();
      const res = NextResponse.json(
        {
          customer: profile,
          customerState: db.customerStates[profile.id] || null,
        },
        { status: 201, headers: NO_STORE_HEADERS }
      );
      res.cookies.set(PORTAL_COOKIE_NAMES.customer, token, cookieOptions(14 * 24 * 60 * 60));
      return applyCookies(res);
    }

    // 2. REAL CUSTOMER LOGIN (Supabase Auth signInWithPassword)
    if (action === 'login') {
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password) {
        return NextResponse.json(
          { error: 'Please enter a valid email address and password.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const { supabase, applyCookies } = await createSupabaseRouteClient();
      if (!supabase) {
        return NextResponse.json(
          { error: 'Supabase authentication is not configured.' },
          { status: 503, headers: NO_STORE_HEADERS }
        );
      }

      const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (signInError || !signInData.user) {
        const msg = signInError?.message || 'Invalid email or password.';
        return applyCookies(
          NextResponse.json({ error: msg }, { status: 401, headers: NO_STORE_HEADERS })
        );
      }

      let profile: CustomerProfile;
      try {
        const synced = await syncSupabaseCustomerProfile(supabase, signInData.user);
        profile = synced.profile;
      } catch (roleErr: unknown) {
        await supabase.auth.signOut().catch(() => {});
        return applyCookies(
          NextResponse.json(
            {
              error:
                roleErr instanceof Error
                  ? roleErr.message
                  : 'This account is not authorized as a Customer.',
            },
            { status: 403, headers: NO_STORE_HEADERS }
          )
        );
      }

      if ((profile.preferences as Record<string, unknown>)?.account_status === 'suspended') {
        await supabase.auth.signOut().catch(() => {});
        return applyCookies(
          NextResponse.json(
            { error: 'Your customer account has been suspended. Please contact support.' },
            { status: 403, headers: NO_STORE_HEADERS }
          )
        );
      }

      const token = signPortalSession(
        { role: 'customer', sub: profile.id, email: profile.email },
        14 * 24 * 60 * 60
      );
      const db = getServerDb();
      const res = NextResponse.json(
        {
          customer: profile,
          customerState: db.customerStates[profile.id] || null,
        },
        { headers: NO_STORE_HEADERS }
      );
      res.cookies.set(PORTAL_COOKIE_NAMES.customer, token, cookieOptions(14 * 24 * 60 * 60));
      return applyCookies(res);
    }

    // 3. SERVER-VERIFIED GOOGLE / SUPABASE OAUTH PROFILE SYNC
    if (action === 'google') {
      const { supabase, applyCookies } = await createSupabaseRouteClient();
      if (!supabase) {
        return NextResponse.json(
          { error: 'Supabase authentication is not configured.' },
          { status: 503, headers: NO_STORE_HEADERS }
        );
      }

      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError || !user || !user.email) {
        return unauthorizedResponse(
          'Real Google OAuth verification with Supabase is required.',
          401
        );
      }

      const { profile, isNewCustomer } = await syncSupabaseCustomerProfile(supabase, user);
      if ((profile.preferences as Record<string, unknown>)?.account_status === 'suspended') {
        await supabase.auth.signOut().catch(() => {});
        return applyCookies(
          NextResponse.json(
            { error: 'Your customer account has been suspended. Please contact support.' },
            { status: 403, headers: NO_STORE_HEADERS }
          )
        );
      }

      const token = signPortalSession(
        { role: 'customer', sub: profile.id, email: profile.email },
        14 * 24 * 60 * 60
      );
      const db = getServerDb();
      const res = NextResponse.json(
        {
          customer: profile,
          isNewCustomer,
          customerState: db.customerStates[profile.id] || null,
        },
        { headers: NO_STORE_HEADERS }
      );
      res.cookies.set(PORTAL_COOKIE_NAMES.customer, token, cookieOptions(14 * 24 * 60 * 60));
      return applyCookies(res);
    }

    // 4. AUTHENTICATED CUSTOMER PROFILE / PASSWORD UPDATE
    if (action === 'update') {
      if (!auth.customer) {
        return unauthorizedResponse('Customer login required to update profile', 401);
      }

      const supabase = await createSupabaseServerClient();
      if (!supabase) {
        return NextResponse.json(
          { error: 'Supabase authentication is not configured.' },
          { status: 503, headers: NO_STORE_HEADERS }
        );
      }

      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError || !user) {
        return unauthorizedResponse('Verified Supabase customer session required.', 401);
      }

      const updates = (body?.data || {}) as Partial<CustomerProfile> & { new_password?: string };

      if (typeof updates.new_password === 'string' && updates.new_password.length >= 6) {
        const { error: pwErr } = await supabase.auth.updateUser({
          password: updates.new_password,
        });
        if (pwErr) {
          return NextResponse.json(
            { error: pwErr.message || 'Unable to update password.' },
            { status: 400, headers: NO_STORE_HEADERS }
          );
        }
      }

      if (typeof updates.full_name === 'string' && updates.full_name.trim()) {
        await supabase.auth
          .updateUser({
            data: {
              ...(user.user_metadata || {}),
              full_name: updates.full_name.trim(),
            },
          })
          .catch(() => {});
      }

      const { profile } = await syncSupabaseCustomerProfile(supabase, user, {
        ...(typeof updates.full_name === 'string' && updates.full_name.trim()
          ? { full_name: updates.full_name.trim() }
          : {}),
        ...(updates.phone !== undefined ? { phone: updates.phone } : {}),
        ...(updates.pin_code !== undefined ? { pin_code: updates.pin_code } : {}),
        ...(updates.preferred_city !== undefined ? { preferred_city: updates.preferred_city } : {}),
        ...(updates.preferred_location ? { preferred_location: updates.preferred_location } : {}),
        ...(updates.avatar_url !== undefined ? { avatar_url: updates.avatar_url } : {}),
        ...(updates.preferences ? { preferences: updates.preferences } : {}),
      });

      return NextResponse.json({ customer: profile }, { headers: NO_STORE_HEADERS });
    }

    // 5. ADMIN ACCOUNT STATUS UPDATE
    if (action === 'status') {
      if (!auth.admin) {
        return unauthorizedResponse('Admin authorization required', 403);
      }
      const customerId = typeof body?.id === 'string' ? body.id.trim() : '';
      const nextStatus = body?.status as 'active' | 'inactive' | 'suspended';
      if (!customerId || !['active', 'inactive', 'suspended'].includes(nextStatus)) {
        return NextResponse.json(
          { error: 'Valid customer ID and status are required' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      const result = mutateServerDb((state, emit) => {
        const idx = state.customers.findIndex((c) => c.id === customerId);
        if (idx === -1) {
          return { error: 'Customer not found', status: 404 as const };
        }
        const cur = state.customers[idx];
        const updated = {
          ...cur,
          status: nextStatus,
          preferences: { ...(cur.preferences || {}), account_status: nextStatus },
          updated_at: new Date().toISOString(),
        };
        state.customers[idx] = updated;
        emit({
          topic: 'customers',
          action: 'status_changed',
          recordId: updated.id,
          customerId: updated.id,
          customerEmail: updated.email,
        });
        return { record: updated, status: 200 as const };
      });
      if ('error' in result) {
        return NextResponse.json(
          { error: result.error },
          { status: result.status, headers: NO_STORE_HEADERS }
        );
      }
      return NextResponse.json(
        { customer: toPublicCustomerProfile(result.record) },
        { headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { error: 'Invalid customer action' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Customer request failed';
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
