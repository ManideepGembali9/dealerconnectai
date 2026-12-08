import { NextResponse } from 'next/server';
import {
  extractPortalCookie,
  verifyPortalSession,
  type PortalSessionPayload,
} from './session-token';
import { getServerDb, mutateServerDb, type RealtimeEvent } from './server-db';
import { createSupabaseAdminClient, getSupabaseUserRoles } from './supabase/admin';
import { createSupabaseServerClient, getSupabaseServerEnv } from './supabase/server';
import type { Dealer } from './types';

export { getAllowedAdminEmails } from './session-token';

export type PortalAuthContext = {
  customer: PortalSessionPayload | null;
  dealer: PortalSessionPayload | null;
  dealerRecord: Dealer | null;
  admin: PortalSessionPayload | null;
};

export function getPortalAuthContext(request?: Request | { headers: Headers }): PortalAuthContext {
  const cookieHeader = request?.headers?.get('cookie') ?? null;
  const customer = verifyPortalSession(extractPortalCookie(cookieHeader, 'customer'), 'customer');
  const dealerRaw = verifyPortalSession(extractPortalCookie(cookieHeader, 'dealer'), 'dealer');
  const admin = verifyPortalSession(extractPortalCookie(cookieHeader, 'admin'), 'admin');

  let dealer: PortalSessionPayload | null = null;
  let dealerRecord: Dealer | null = null;
  if (dealerRaw && dealerRaw.dealerId) {
    const db = getServerDb();
    const matched = db.dealers.find((d) => d.id === dealerRaw.dealerId);
    if (matched && matched.status === 'approved') {
      dealer = dealerRaw;
      dealerRecord = matched;
    }
  }

  return {
    customer,
    dealer,
    dealerRecord,
    admin,
  };
}

/**
 * Resolves full server authentication context, verifying Customer sessions
 * directly against Supabase Auth SSR (`supabase.auth.getUser()`) whenever Supabase
 * is configured so fake/stale cookies never bypass real authentication.
 */
export async function getResolvedPortalAuth(
  request?: Request | { headers: Headers }
): Promise<PortalAuthContext> {
  const base = getPortalAuthContext(request);
  const env = getSupabaseServerEnv();
  if (!env) {
    return base;
  }

  try {
    let { customer, dealer, dealerRecord } = base;
    const cookieHeader = request?.headers?.get('cookie') ?? null;
    const dealerRaw = verifyPortalSession(extractPortalCookie(cookieHeader, 'dealer'), 'dealer');

    // On serverless cold starts, hydrate approved dealer session from Supabase DB if not yet in local state
    if (!dealerRecord && dealerRaw && dealerRaw.email) {
      const supabaseAdmin = createSupabaseAdminClient();
      if (supabaseAdmin) {
        const cleanDealerEmail = dealerRaw.email.trim().toLowerCase();
        const { data: supaDealer } = await supabaseAdmin
          .from('dealers')
          .select('*')
          .eq('email', cleanDealerEmail)
          .limit(1)
          .maybeSingle();

        if (supaDealer && supaDealer.status === 'approved') {
          let roleAllowed = true;
          if (supaDealer.user_id) {
            const roles = await getSupabaseUserRoles(supabaseAdmin, supaDealer.user_id);
            roleAllowed = !roles.includes('admin') && roles.includes('dealer');
          }

          if (roleAllowed) {
            const prefs =
              supaDealer.preferences && typeof supaDealer.preferences === 'object'
                ? (supaDealer.preferences as Record<string, unknown>)
                : {};
            const hydrated: Dealer = {
              id: supaDealer.id,
              shop_name: supaDealer.shop_name,
              description: typeof prefs.description === 'string' ? prefs.description : null,
              owner_name: supaDealer.owner_name,
              email: supaDealer.email,
              phone: supaDealer.phone,
              whatsapp: supaDealer.whatsapp ?? supaDealer.phone,
              address: supaDealer.address,
              village: supaDealer.village ?? null,
              city: supaDealer.city,
              district: supaDealer.district || 'Konaseema',
              state: supaDealer.state || 'Andhra Pradesh',
              pin_code: supaDealer.pin_code,
              gst_number: supaDealer.gst_number ?? null,
              logo_url: supaDealer.logo_url ?? null,
              banner_url: supaDealer.banner_url ?? null,
              map_lat: supaDealer.map_lat ?? null,
              map_lng: supaDealer.map_lng ?? null,
              working_hours: supaDealer.working_hours || { mon_sat: '09:00 AM - 09:00 PM', sun: '10:00 AM - 02:00 PM' },
              rating: Number(supaDealer.rating) || 0,
              rating_count: Number(supaDealer.rating_count) || 0,
              status: 'approved',
              auth_user_id: supaDealer.user_id || supaDealer.id,
              business_category_id: supaDealer.business_category_id ?? null,
              delivery_available: supaDealer.delivery_available ?? true,
              pickup_available: supaDealer.pickup_available ?? true,
              home_delivery_radius_km: Number(supaDealer.home_delivery_radius_km) || 10,
              product_count: Number(supaDealer.product_count) || 0,
              view_count: Number(supaDealer.view_count) || 0,
              preferences: prefs,
              created_at: supaDealer.created_at || new Date().toISOString(),
              updated_at: new Date().toISOString(),
              approved_at: supaDealer.approved_at ?? null,
            };
            dealer = dealerRaw;
            dealerRecord = hydrated;
            mutateServerDb((state) => {
              const idx = state.dealers.findIndex(
                (d) => d.id === hydrated.id || d.email.toLowerCase() === cleanDealerEmail
              );
              if (idx >= 0) {
                state.dealers[idx] = { ...state.dealers[idx], ...hydrated, id: hydrated.id };
              } else {
                state.dealers = [hydrated, ...state.dealers];
              }
            });
          }
        }
      }
    }

    const supabase = await createSupabaseServerClient();
    if (!supabase) {
      return { ...base, dealer, dealerRecord, customer: null };
    }
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error || !user || !user.email) {
      return {
        ...base,
        dealer,
        dealerRecord,
        customer: null,
      };
    }

    const email = user.email.trim().toLowerCase();
    const { data: roleRows } = await supabase
      .from('user_roles')
      .select('role')
      .eq('user_id', user.id);

    const roles = (roleRows || []).map((r) => String(r.role).toLowerCase());
    if (roles.includes('admin') || (roles.length > 0 && !roles.includes('customer'))) {
      return {
        ...base,
        dealer,
        dealerRecord,
        customer: null,
      };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    return {
      ...base,
      dealer,
      dealerRecord,
      customer: {
        role: 'customer',
        sub: user.id,
        email,
        iat: customer?.iat || nowSec,
        exp: customer?.exp || nowSec + 14 * 24 * 60 * 60,
      },
    };
  } catch {
    return {
      ...base,
      customer: null,
    };
  }
}

export function unauthorizedResponse(message = 'Authentication required', status: 401 | 403 = 401) {
  return NextResponse.json({ error: message }, { status });
}

export function canClientReceiveRealtimeEvent(
  event: RealtimeEvent,
  auth: PortalAuthContext
): boolean {
  // Public catalog, dealers, approved/moderated reviews, categories, brands, settings update all portals
  if (
    event.topic === 'products' ||
    event.topic === 'dealers' ||
    event.topic === 'reviews' ||
    event.topic === 'categories' ||
    event.topic === 'brands' ||
    event.topic === 'settings'
  ) {
    return true;
  }

  if (auth.admin) {
    return true;
  }

  if (event.topic === 'moderation_logs') {
    return Boolean(auth.admin);
  }

  if (event.topic === 'dealer_enquiries') {
    if (auth.dealer && event.dealerId && auth.dealer.dealerId === event.dealerId) {
      return true;
    }
    return false;
  }

  if (event.topic === 'enquiries') {
    if (auth.dealer && event.dealerId && auth.dealer.dealerId === event.dealerId) {
      return true;
    }
    if (
      auth.customer &&
      ((event.customerId && auth.customer.sub === event.customerId) ||
        (event.customerEmail && auth.customer.email.toLowerCase() === event.customerEmail.toLowerCase()))
    ) {
      return true;
    }
    return false;
  }

  if (event.topic === 'dealer_applications') {
    if (auth.customer && event.customerId && auth.customer.sub === event.customerId) {
      return true;
    }
    return false;
  }

  if (event.topic === 'notifications') {
    if (event.recipientRole === 'all') {
      return Boolean(auth.admin || auth.dealer || auth.customer);
    }
    if (event.recipientRole === 'dealer' && auth.dealer) {
      return !event.dealerId || auth.dealer.dealerId === event.dealerId;
    }
    if (event.recipientRole === 'customer' && auth.customer) {
      if (!event.customerId && !event.customerEmail) return true;
      return Boolean(
        (event.customerId && auth.customer.sub === event.customerId) ||
          (event.customerEmail &&
            auth.customer.email.toLowerCase() === event.customerEmail.toLowerCase())
      );
    }
    return false;
  }

  return false;
}
