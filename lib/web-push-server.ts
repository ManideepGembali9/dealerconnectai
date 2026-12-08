import webpush from 'web-push';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdminClient } from './supabase/admin';
import { createSupabaseServerClient } from './supabase/server';

export const APP_NOTIFICATION_NAME = 'Local Shop Product Finder';

export type PushRecipientRole = 'customer' | 'dealer';

export type WebPushSubscriptionJson = {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
};

export type PushSubscriptionRow = {
  id: string;
  customer_id: string;
  recipient_role: PushRecipientRole;
  user_id: string | null;
  dealer_id: string | null;
  email: string | null;
  endpoint: string;
  subscription: WebPushSubscriptionJson;
  preferences: {
    in_stock: boolean;
    price_drop: boolean;
    nearby: boolean;
  };
  pin_code: string | null;
  product_ids: string[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type PushDeliverySummary = {
  configured: boolean;
  totalTargets: number;
  sentCount: number;
  failedCount: number;
  removedCount: number;
  error?: string;
};

function sanitizeVapidKey(raw?: string): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/\s+/g, '')
    .replace(/=+$/g, '');
}

export function getVapidPublicKey(): string {
  return sanitizeVapidKey(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY);
}

function getVapidPrivateKey(): string {
  return sanitizeVapidKey(process.env.VAPID_PRIVATE_KEY);
}

function getVapidSubject(): string {
  const configured = process.env.VAPID_SUBJECT?.trim().replace(/^['"]|['"]$/g, '');
  if (configured) {
    if (configured.startsWith('mailto:') || configured.startsWith('https://')) {
      return configured;
    }
    if (configured.includes('@')) {
      return `mailto:${configured}`;
    }
  }
  const adminEmail = process.env.ADMIN_GMAIL?.trim();
  if (adminEmail && adminEmail.includes('@')) {
    return `mailto:${adminEmail}`;
  }
  return 'mailto:dealerconnectaii@gmail.com';
}

export function isWebPushConfigured(): boolean {
  const publicKey = getVapidPublicKey();
  const privateKey = getVapidPrivateKey();
  return Boolean(publicKey && privateKey);
}

function configureWebPush(): boolean {
  const publicKey = getVapidPublicKey();
  const privateKey = getVapidPrivateKey();
  if (!publicKey || !privateKey) {
    return false;
  }
  try {
    webpush.setVapidDetails(getVapidSubject(), publicKey, privateKey);
    return true;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Invalid VAPID configuration';
    console.error('[WebPush] VAPID initialization failed:', message);
    return false;
  }
}

async function getPushSupabaseClient(requireServiceRole = false): Promise<SupabaseClient | null> {
  const admin = createSupabaseAdminClient();
  if (admin) return admin;
  if (requireServiceRole) return null;
  return await createSupabaseServerClient();
}

export function isValidPushSubscriptionPayload(
  sub: unknown
): sub is WebPushSubscriptionJson {
  if (!sub || typeof sub !== 'object') return false;
  const candidate = sub as Record<string, unknown>;
  const endpoint = typeof candidate.endpoint === 'string' ? candidate.endpoint.trim() : '';
  if (!endpoint.startsWith('https://')) return false;

  const keys = candidate.keys as Record<string, unknown> | undefined;
  if (!keys || typeof keys !== 'object') return false;

  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';
  return Boolean(p256dh && auth);
}

export async function upsertPushSubscription(params: {
  recipientRole: PushRecipientRole;
  userId: string;
  dealerId?: string | null;
  email?: string | null;
  subscription: WebPushSubscriptionJson;
  preferences?: { in_stock: boolean; price_drop: boolean; nearby: boolean };
  pinCode?: string | null;
  productIds?: string[];
}): Promise<{ ok: boolean; error?: string }> {
  const requiresServiceRole = params.recipientRole === 'dealer';
  const supabase = await getPushSupabaseClient(requiresServiceRole);
  if (!supabase) {
    return {
      ok: false,
      error: requiresServiceRole
        ? 'SUPABASE_SERVICE_ROLE_KEY must be configured on the server for dealer push subscriptions.'
        : 'Supabase is not configured for push subscriptions.',
    };
  }

  const cleanEmail = params.email ? params.email.trim().toLowerCase() : null;
  const now = new Date().toISOString();
  const row = {
    customer_id: params.userId,
    recipient_role: params.recipientRole,
    user_id: params.userId,
    dealer_id: params.recipientRole === 'dealer' ? (params.dealerId || params.userId) : null,
    email: cleanEmail,
    endpoint: params.subscription.endpoint.trim(),
    subscription: {
      endpoint: params.subscription.endpoint.trim(),
      expirationTime: params.subscription.expirationTime ?? null,
      keys: {
        p256dh: params.subscription.keys.p256dh.trim(),
        auth: params.subscription.keys.auth.trim(),
      },
    },
    preferences: params.preferences ?? { in_stock: true, price_drop: true, nearby: true },
    pin_code: params.pinCode ?? null,
    product_ids: Array.isArray(params.productIds) ? params.productIds : [],
    is_active: true,
    updated_at: now,
  };

  const { error } = await supabase
    .from('push_subscriptions')
    .upsert(row, { onConflict: 'endpoint,recipient_role' });

  if (error) {
    console.error('[WebPush] Failed to save subscription:', error.message);
    return { ok: false, error: 'Failed to save push subscription.' };
  }

  return { ok: true };
}

export async function getActivePushSubscriptionStatus(params: {
  recipientRole: PushRecipientRole;
  userId: string;
  endpoint?: string | null;
}): Promise<{ subscribed: boolean; activeCount: number }> {
  const requiresServiceRole = params.recipientRole === 'dealer';
  const supabase = await getPushSupabaseClient(requiresServiceRole);
  if (!supabase) {
    return { subscribed: false, activeCount: 0 };
  }

  let query = supabase
    .from('push_subscriptions')
    .select('id, endpoint', { count: 'exact' })
    .eq('recipient_role', params.recipientRole)
    .eq('user_id', params.userId)
    .eq('is_active', true);

  if (params.endpoint) {
    query = query.eq('endpoint', params.endpoint);
  }

  const { data, count, error } = await query;
  if (error) {
    return { subscribed: false, activeCount: 0 };
  }

  const realSubs = (data || []).filter(
    (row) => typeof row.endpoint === 'string' && row.endpoint.startsWith('https://')
  );
  return {
    subscribed: realSubs.length > 0,
    activeCount: typeof count === 'number' ? realSubs.length : realSubs.length,
  };
}

export async function updatePushSubscriptionSettings(params: {
  recipientRole: PushRecipientRole;
  userId: string;
  preferences?: { in_stock: boolean; price_drop: boolean; nearby: boolean };
  pinCode?: string | null;
  watchProductId?: string;
  unwatchProductId?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const requiresServiceRole = params.recipientRole === 'dealer';
  const supabase = await getPushSupabaseClient(requiresServiceRole);
  if (!supabase) {
    return { ok: false, error: 'Supabase is not configured.' };
  }

  const { data: rows, error: fetchError } = await supabase
    .from('push_subscriptions')
    .select('id, preferences, pin_code, product_ids')
    .eq('recipient_role', params.recipientRole)
    .eq('user_id', params.userId)
    .eq('is_active', true);

  if (fetchError) {
    return { ok: false, error: fetchError.message };
  }
  if (!rows || rows.length === 0) {
    return { ok: true };
  }

  const now = new Date().toISOString();
  for (const row of rows) {
    let nextProductIds = Array.isArray(row.product_ids) ? [...row.product_ids] : [];
    if (params.watchProductId && !nextProductIds.includes(params.watchProductId)) {
      nextProductIds.push(params.watchProductId);
    }
    if (params.unwatchProductId) {
      nextProductIds = nextProductIds.filter((pid) => pid !== params.unwatchProductId);
    }

    const patch: Record<string, unknown> = {
      updated_at: now,
      product_ids: nextProductIds,
    };
    if (params.preferences) {
      patch.preferences = params.preferences;
    }
    if (params.pinCode !== undefined) {
      patch.pin_code = params.pinCode;
    }

    await supabase.from('push_subscriptions').update(patch).eq('id', row.id);
  }

  return { ok: true };
}

export async function removePushSubscription(params: {
  recipientRole: PushRecipientRole;
  userId: string;
  endpoint?: string | null;
  deactivateOnly?: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const requiresServiceRole = params.recipientRole === 'dealer';
  const supabase = await getPushSupabaseClient(requiresServiceRole);
  if (!supabase) {
    return { ok: false, error: 'Supabase is not configured.' };
  }

  if (params.deactivateOnly) {
    let deactivateQuery = supabase
      .from('push_subscriptions')
      .update({
        is_active: false,
        updated_at: new Date().toISOString(),
      })
      .eq('recipient_role', params.recipientRole)
      .eq('user_id', params.userId);

    if (params.endpoint) {
      deactivateQuery = deactivateQuery.eq('endpoint', params.endpoint);
    }

    const { error } = await deactivateQuery;
    if (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true };
  }

  let query = supabase
    .from('push_subscriptions')
    .delete()
    .eq('recipient_role', params.recipientRole)
    .eq('user_id', params.userId);

  if (params.endpoint) {
    query = query.eq('endpoint', params.endpoint);
  }

  const { error } = await query;
  if (error) {
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

/**
 * Ensures an endpoint on a shared browser cannot remain bound to a previous user account
 * for the same portal role when a different user signs in or loads status.
 */
export async function reconcileEndpointForAuthenticatedUser(params: {
  recipientRole: PushRecipientRole;
  userId: string;
  endpoint?: string | null;
}): Promise<void> {
  if (!params.endpoint) return;
  const supabase = createSupabaseAdminClient();
  if (!supabase) return;

  await supabase
    .from('push_subscriptions')
    .delete()
    .eq('recipient_role', params.recipientRole)
    .eq('endpoint', params.endpoint)
    .neq('user_id', params.userId);
}

async function deleteExpiredEndpoints(
  supabase: SupabaseClient,
  endpoints: string[]
): Promise<number> {
  if (endpoints.length === 0) return 0;
  const unique = Array.from(new Set(endpoints));
  const { error } = await supabase
    .from('push_subscriptions')
    .delete()
    .in('endpoint', unique);

  if (!error) {
    return unique.length;
  }

  // Fallback to marking inactive if delete policy blocks for any reason
  const { error: updateErr } = await supabase
    .from('push_subscriptions')
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .in('endpoint', unique);

  return updateErr ? 0 : unique.length;
}

function normalizeTargets(targetUserIds: string[] | null | undefined): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(targetUserIds)) return set;
  for (const entry of targetUserIds) {
    for (const part of String(entry || '').split(',')) {
      const cleaned = part.trim().toLowerCase();
      if (cleaned) set.add(cleaned);
    }
  }
  return set;
}

export async function dispatchWebPushNotifications(params: {
  title: string;
  body: string;
  targetAudience: 'all' | 'customers' | 'dealers' | 'specific';
  targetUserIds?: string[] | null;
  pushId: string;
  url?: string;
}): Promise<PushDeliverySummary> {
  if (!configureWebPush()) {
    return {
      configured: false,
      totalTargets: 0,
      sentCount: 0,
      failedCount: 0,
      removedCount: 0,
      error: 'VAPID keys are not configured on the server.',
    };
  }

  const supabase = await getPushSupabaseClient(true);
  if (!supabase) {
    return {
      configured: false,
      totalTargets: 0,
      sentCount: 0,
      failedCount: 0,
      removedCount: 0,
      error: 'SUPABASE_SERVICE_ROLE_KEY is required on the server to send push notifications.',
    };
  }

  let query = supabase
    .from('push_subscriptions')
    .select('*')
    .eq('is_active', true);

  if (params.targetAudience === 'customers') {
    query = query.eq('recipient_role', 'customer');
  } else if (params.targetAudience === 'dealers') {
    query = query.eq('recipient_role', 'dealer');
  } else {
    query = query.in('recipient_role', ['customer', 'dealer']);
  }

  const { data, error } = await query;
  if (error) {
    console.error('[WebPush] Failed to fetch subscriptions:', error.message);
    return {
      configured: true,
      totalTargets: 0,
      sentCount: 0,
      failedCount: 0,
      removedCount: 0,
      error: 'Failed to load subscribed devices.',
    };
  }

  let rows = ((data || []) as PushSubscriptionRow[]).filter((row) =>
    isValidPushSubscriptionPayload(row.subscription)
  );

  if (params.targetAudience === 'specific') {
    const targets = normalizeTargets(params.targetUserIds);
    rows = rows.filter((row) => {
      if (targets.size === 0) return false;
      const candidates = [row.user_id, row.customer_id, row.dealer_id, row.email]
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => v.trim().toLowerCase());
      return candidates.some((candidate) => targets.has(candidate));
    });
  }

  // Deduplicate identical (endpoint, recipient_role) subscriptions
  const dedupedMap = new Map<string, PushSubscriptionRow>();
  for (const row of rows) {
    const key = `${row.endpoint}::${row.recipient_role}`;
    if (!dedupedMap.has(key)) {
      dedupedMap.set(key, row);
    }
  }
  const uniqueRows = Array.from(dedupedMap.values());

  if (uniqueRows.length === 0) {
    return {
      configured: true,
      totalTargets: 0,
      sentCount: 0,
      failedCount: 0,
      removedCount: 0,
    };
  }

  let sentCount = 0;
  let failedCount = 0;
  const expiredEndpoints: string[] = [];

  const BATCH_SIZE = 20;
  for (let i = 0; i < uniqueRows.length; i += BATCH_SIZE) {
    const batch = uniqueRows.slice(i, i + BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map(async (row) => {
        const isDealer = row.recipient_role === 'dealer';
        const targetUrl =
          params.url || (isDealer ? '/dealer?tab=06-notifications' : '/customer/notifications');
        const payload = JSON.stringify({
          title: params.title,
          body: params.body,
          appName: APP_NOTIFICATION_NAME,
          icon: isDealer ? '/icons/dealer-192x192.png' : '/icons/icon-192x192.png',
          badge: '/icons/icon-192x192.png',
          tag: `lspf-${params.pushId}`,
          recipientRole: row.recipient_role,
          url: targetUrl,
          notificationId: params.pushId,
        });

        await webpush.sendNotification(row.subscription, payload, {
          TTL: 86400,
          urgency: 'high',
        });
      })
    );

    results.forEach((res, idx) => {
      if (res.status === 'fulfilled') {
        sentCount += 1;
        return;
      }

      failedCount += 1;
      const errObj = res.reason as { statusCode?: number; body?: string; message?: string };
      const statusCode = typeof errObj?.statusCode === 'number' ? errObj.statusCode : 0;
      if (statusCode === 404 || statusCode === 410) {
        expiredEndpoints.push(batch[idx].endpoint);
      } else {
        console.error(
          `[WebPush] Delivery failed (status=${statusCode || 'unknown'}):`,
          errObj?.message || 'Push send error'
        );
      }
    });
  }

  const removedCount = await deleteExpiredEndpoints(supabase, expiredEndpoints);

  return {
    configured: true,
    totalTargets: uniqueRows.length,
    sentCount,
    failedCount,
    removedCount,
  };
}
