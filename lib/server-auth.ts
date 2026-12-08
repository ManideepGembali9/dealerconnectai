import { NextResponse } from 'next/server';
import {
  extractPortalCookie,
  verifyPortalSession,
  type PortalSessionPayload,
} from './session-token';
import { getServerDb, type RealtimeEvent } from './server-db';
import { createSupabaseServerClient, getSupabaseServerEnv } from './supabase/server';
import type { Dealer } from './types';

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
    const supabase = await createSupabaseServerClient();
    if (!supabase) {
      return { ...base, customer: null };
    }
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error || !user || !user.email) {
      return {
        ...base,
        customer: null,
      };
    }

    const email = user.email.trim().toLowerCase();
    const { data: roleRow } = await supabase
      .from('user_roles')
      .select('role')
      .eq('user_id', user.id)
      .maybeSingle();

    if (roleRow?.role && roleRow.role !== 'customer') {
      return {
        ...base,
        customer: null,
      };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    return {
      ...base,
      customer: {
        role: 'customer',
        sub: user.id,
        email,
        iat: base.customer?.iat || nowSec,
        exp: base.customer?.exp || nowSec + 14 * 24 * 60 * 60,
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

export function getAllowedAdminEmails(): string[] {
  const candidates = [
    process.env.ADMIN_GMAIL,
    process.env.NEXT_PUBLIC_ADMIN_EMAIL,
  ]
    .map((v) => (typeof v === 'string' ? v.trim().replace(/^["']|["']$/g, '') : ''))
    .filter(Boolean);

  return Array.from(
    new Set(
      candidates
        .flatMap((v) => v.split(','))
        .map((e) => e.trim().toLowerCase())
        .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
    )
  );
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
