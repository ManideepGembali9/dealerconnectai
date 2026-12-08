import { createServerClient, type CookieOptions } from '@supabase/ssr';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import type { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { mutateServerDb, toPublicCustomerProfile, type CustomerAccountRecord } from '@/lib/server-db';
import type { CustomerProfile } from '@/lib/types';

export type PendingSupabaseCookie = {
  name: string;
  value: string;
  options: CookieOptions;
};

export function getSupabaseServerEnv(): { url: string; anonKey: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || '';
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY?.trim() ||
    '';

  if (!url || !anonKey) {
    return null;
  }
  return { url, anonKey };
}

export async function createSupabaseServerClient(): Promise<SupabaseClient | null> {
  const env = getSupabaseServerEnv();
  if (!env) return null;

  const cookieStore = await cookies();

  return createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Server Component read-only cookie store — middleware refreshes session
        }
      },
    },
  });
}

/**
 * Route-handler Supabase SSR client that captures auth cookie mutations so
 * responses (`NextResponse.json` / `NextResponse.redirect`) explicitly attach them.
 */
export async function createSupabaseRouteClient(): Promise<{
  supabase: SupabaseClient | null;
  applyCookies: (response: NextResponse) => NextResponse;
}> {
  const env = getSupabaseServerEnv();
  if (!env) {
    return {
      supabase: null,
      applyCookies: (response) => response,
    };
  }

  const cookieStore = await cookies();
  const pendingCookies: PendingSupabaseCookie[] = [];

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
          // Attached directly onto returned NextResponse below
        }
      },
    },
  });

  return {
    supabase,
    applyCookies: (response: NextResponse) => {
      pendingCookies.forEach(({ name, value, options }) => {
        response.cookies.set(name, value, options);
      });
      return response;
    },
  };
}

function cleanDisplayNameFromUser(user: User, fallbackEmail: string): string {
  const meta = (user.user_metadata || {}) as Record<string, unknown>;
  const candidates = [meta.full_name, meta.name, meta.display_name];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  const prefix = fallbackEmail.split('@')[0]?.replace(/[._-]+/g, ' ').trim();
  return prefix ? prefix.replace(/\b\w/g, (c) => c.toUpperCase()) : 'Customer';
}

function cleanAvatarUrlFromUser(user: User): string | null {
  const meta = (user.user_metadata || {}) as Record<string, unknown>;
  const raw = meta.avatar_url ?? meta.picture;
  if (typeof raw === 'string' && raw.trim() && !raw.startsWith('data:image/svg+xml')) {
    return raw.trim();
  }
  return null;
}

/**
 * Synchronizes an authenticated Supabase Auth user into:
 * 1) `public.user_roles` (strictly preserving or assigning 'customer' role)
 * 2) `public.customer_profiles` (keyed by Supabase auth.uid(), never duplicated)
 * 3) Server customer mirror (`lib/server-db.ts`) for shared portal routes & customer state
 */
export async function syncSupabaseCustomerProfile(
  supabase: SupabaseClient,
  user: User,
  extra?: {
    full_name?: string;
    phone?: string | null;
    pin_code?: string | null;
    preferred_city?: string | null;
    preferred_location?: Record<string, unknown>;
    avatar_url?: string | null;
    preferences?: Record<string, unknown>;
    readOnlyIfExists?: boolean;
  }
): Promise<{
  profile: CustomerProfile;
  isNewCustomer: boolean;
  error?: string;
}> {
  const email = (user.email || '').trim().toLowerCase();
  if (!email) {
    throw new Error('Authenticated account does not contain an email address.');
  }

  // Ensure user_roles allows existing Customers (even if also approved as Dealer) while isolating Admins and pure Dealers
  const { data: existingRoleRows, error: roleReadErr } = await supabase
    .from('user_roles')
    .select('role')
    .eq('user_id', user.id);

  if (roleReadErr) {
    throw new Error(roleReadErr.message || 'Could not verify customer permissions in Supabase.');
  }

  const roles = (existingRoleRows || []).map((r) => String(r.role).toLowerCase());
  if (roles.includes('admin')) {
    throw new Error(
      'This account is registered under the admin role and cannot sign in as a Customer.'
    );
  }
  if (roles.length > 0 && !roles.includes('customer')) {
    throw new Error(
      `This account is registered under the ${roles.join(', ')} role and cannot sign in as a Customer.`
    );
  }

  if (!roles.includes('customer')) {
    const { error: roleInsertError } = await supabase
      .from('user_roles')
      .insert({ user_id: user.id, role: 'customer' });
    if (roleInsertError && roleInsertError.code !== '23505') {
      throw new Error(roleInsertError.message || 'Could not assign customer role in Supabase.');
    }
  }

  // Fetch existing profile in public.customer_profiles by authenticated user.id
  const { data: existingRow } = await supabase
    .from('customer_profiles')
    .select('*')
    .eq('id', user.id)
    .maybeSingle();

  const authProvider =
    typeof user.app_metadata?.provider === 'string' ? user.app_metadata.provider : 'email';
  const nowIso = new Date().toISOString();

  const resolvedFullName =
    extra?.full_name?.trim() ||
    (typeof existingRow?.full_name === 'string' && existingRow.full_name.trim()
      ? existingRow.full_name.trim()
      : cleanDisplayNameFromUser(user, email));

  const resolvedAvatar =
    extra?.avatar_url !== undefined
      ? extra.avatar_url
      : cleanAvatarUrlFromUser(user) ||
        (typeof existingRow?.avatar_url === 'string' ? existingRow.avatar_url : null);

  const resolvedPhone =
    extra?.phone !== undefined
      ? extra.phone
      : (typeof existingRow?.phone === 'string' ? existingRow.phone : null) ||
        user.phone ||
        null;

  const metaPin =
    typeof user.user_metadata?.pin_code === 'string' ? user.user_metadata.pin_code : null;
  const resolvedPin =
    extra?.pin_code !== undefined
      ? extra.pin_code
      : (typeof existingRow?.pin_code === 'string' ? existingRow.pin_code : null) || metaPin;

  const resolvedCity =
    extra?.preferred_city !== undefined
      ? extra.preferred_city
      : (typeof existingRow?.preferred_city === 'string' ? existingRow.preferred_city : null);

  const existingLocation =
    existingRow?.preferred_location && typeof existingRow.preferred_location === 'object'
      ? (existingRow.preferred_location as Record<string, unknown>)
      : {};
  const resolvedLocation = extra?.preferred_location
    ? { ...existingLocation, ...extra.preferred_location }
    : existingLocation;

  const existingPrefs =
    existingRow?.preferences && typeof existingRow.preferences === 'object'
      ? (existingRow.preferences as Record<string, unknown>)
      : {};

  const mergedPrefs: Record<string, unknown> = {
    notifications: true,
    in_stock_alerts: true,
    price_drop_alerts: true,
    nearby_alerts: true,
    share_location: true,
    personalized_ai: true,
    show_contact: true,
    account_status: 'active',
    ...existingPrefs,
    ...(extra?.preferences || {}),
    auth_provider: authProvider,
    verified: Boolean(user.email_confirmed_at || existingPrefs.verified || authProvider === 'google'),
    email_verified: Boolean(
      user.email_confirmed_at || existingPrefs.email_verified || authProvider === 'google'
    ),
  };

  const shouldSkipWrite = Boolean(extra?.readOnlyIfExists && existingRow);
  let savedRow = existingRow;
  if (!shouldSkipWrite) {
    const upsertPayload = {
      id: user.id,
      full_name: resolvedFullName,
      email,
      phone: resolvedPhone,
      pin_code: resolvedPin,
      preferred_city: resolvedCity,
      preferred_location: resolvedLocation,
      avatar_url: resolvedAvatar,
      preferences: mergedPrefs,
      updated_at: nowIso,
    };

    const { data: upsertedRow, error: upsertErr } = await supabase
      .from('customer_profiles')
      .upsert(upsertPayload, { onConflict: 'id' })
      .select('*')
      .single();

    if (upsertErr) {
      throw new Error(upsertErr.message || 'Could not save customer profile in Supabase.');
    }
    savedRow = upsertedRow;
  }

  const normalizedProfile: CustomerProfile = {
    id: savedRow.id,
    full_name: savedRow.full_name,
    email: savedRow.email,
    phone: savedRow.phone ?? null,
    pin_code: savedRow.pin_code ?? null,
    preferred_city: savedRow.preferred_city ?? null,
    preferred_location: (savedRow.preferred_location as Record<string, unknown>) || {},
    avatar_url: savedRow.avatar_url ?? null,
    preferences: (savedRow.preferences as Record<string, unknown>) || mergedPrefs,
    created_at: savedRow.created_at || user.created_at || nowIso,
    updated_at: savedRow.updated_at || nowIso,
  };

  // Keep server store synchronized by Supabase user.id without storing plaintext passwords
  const serverResult = mutateServerDb((state) => {
    const existingIdx = state.customers.findIndex(
      (c) => c.id === normalizedProfile.id || c.email.toLowerCase() === email
    );
    const oldId = existingIdx >= 0 ? state.customers[existingIdx].id : null;
    const accountRecord: CustomerAccountRecord = {
      ...normalizedProfile,
      password: null,
      status:
        (normalizedProfile.preferences?.account_status as CustomerAccountRecord['status']) ||
        'active',
    };

    if (existingIdx >= 0) {
      state.customers[existingIdx] = accountRecord;
      if (oldId && oldId !== accountRecord.id && state.customerStates[oldId]) {
        state.customerStates[accountRecord.id] = state.customerStates[oldId];
        delete state.customerStates[oldId];
      }
    } else {
      state.customers = [accountRecord, ...state.customers];
    }

    if (!state.customerStates[accountRecord.id]) {
      state.customerStates[accountRecord.id] = {
        wishlist: [],
        cart: [],
        compare: [],
        savedDealers: [],
        location: accountRecord.pin_code
          ? {
              pinCode: accountRecord.pin_code,
              label: accountRecord.preferred_city || `PIN ${accountRecord.pin_code}`,
              lat:
                typeof accountRecord.preferred_location?.lat === 'number'
                  ? accountRecord.preferred_location.lat
                  : null,
              lng:
                typeof accountRecord.preferred_location?.lng === 'number'
                  ? accountRecord.preferred_location.lng
                  : null,
            }
          : null,
        updatedAt: nowIso,
      };
    }

    return {
      publicProfile: toPublicCustomerProfile(accountRecord),
      isNewCustomer: !existingRow,
    };
  });

  return {
    profile: {
      ...serverResult.publicProfile,
      avatar_url: normalizedProfile.avatar_url,
    },
    isNewCustomer: serverResult.isNewCustomer,
  };
}
