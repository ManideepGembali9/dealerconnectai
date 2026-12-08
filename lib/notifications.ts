import { supabase } from './supabase';
import { getDbNotifications } from './firebase-db';
import { apiSync } from './api-sync';
import type { Notification, PushSubscription } from './types';

const CUSTOMER_ID_KEY = 'dc_customer_id';
const PREFS_KEY = 'dc_notif_prefs';
const READ_BROADCASTS_KEY = 'dc_read_broadcasts';

export function getCustomerId(): string {
  if (typeof window === 'undefined') return '';
  let id = localStorage.getItem(CUSTOMER_ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(CUSTOMER_ID_KEY, id);
  }
  return id;
}

export function getNotificationPrefs(): { in_stock: boolean; price_drop: boolean; nearby: boolean } {
  if (typeof window === 'undefined') return { in_stock: true, price_drop: true, nearby: true };
  const stored = localStorage.getItem(PREFS_KEY);
  if (stored) {
    try { return JSON.parse(stored); } catch { /* fall through */ }
  }
  return { in_stock: true, price_drop: true, nearby: true };
}

export function setNotificationPrefs(prefs: { in_stock: boolean; price_drop: boolean; nearby: boolean }): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}

export type PushRole = 'customer' | 'dealer';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

export async function ensureServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('Service worker activation timed out. Please reload and try again.')), 10000);
  });
  return Promise.race([navigator.serviceWorker.ready, timeoutPromise]);
}

async function getCurrentDevicePushSubscription(): Promise<globalThis.PushSubscription | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg?.pushManager) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function reconcileDevicePushOnLogin(role: PushRole): Promise<void> {
  if (typeof window === 'undefined' || !isWebPushSupported()) return;
  try {
    const browserSub = await getCurrentDevicePushSubscription();
    if (!browserSub?.endpoint) return;
    await fetch(
      `/api/push-subscriptions?role=${role}&endpoint=${encodeURIComponent(browserSub.endpoint)}`,
      { cache: 'no-store', credentials: 'same-origin' }
    ).catch(() => {});
  } catch {
    // Non-blocking isolation sync
  }
}

async function resolvePublicVapidKey(role: PushRole): Promise<{ publicKey: string; error?: string }> {
  const inlineKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || '';
  if (inlineKey) {
    return { publicKey: inlineKey };
  }
  try {
    const res = await fetch(`/api/push-subscriptions?role=${role}`, {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (typeof data?.publicKey === 'string' && data.publicKey.trim()) {
      return { publicKey: data.publicKey.trim() };
    }
    return {
      publicKey: '',
      error: 'Push notifications are not configured on the server yet (missing VAPID public key).',
    };
  } catch {
    return {
      publicKey: '',
      error: 'Unable to check push notification configuration.',
    };
  }
}

/**
 * Subscribe to real Web Push notifications via the browser Push API + VAPID keys.
 * Saves the encrypted browser PushSubscription in Supabase public.push_subscriptions.
 */
export async function subscribeToPush(
  pinCode?: string,
  productIds: string[] = [],
  role: PushRole = 'customer',
): Promise<{ subscribed: boolean; error: string | null }> {
  const prefs = getNotificationPrefs();

  if (!isWebPushSupported()) {
    return {
      subscribed: false,
      error:
        'Web push notifications require a supported modern browser (or install this app to your Home Screen on iOS Safari).',
    };
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return {
        subscribed: false,
        error: 'Notification permission denied. Please allow notifications in your browser settings.',
      };
    }

    const { publicKey, error: keyError } = await resolvePublicVapidKey(role);
    if (!publicKey) {
      return {
        subscribed: false,
        error: keyError || 'VAPID public key is missing.',
      };
    }

    const reg = await ensureServiceWorkerRegistration();
    const expectedKey = urlBase64ToUint8Array(publicKey);
    let sub = await reg.pushManager.getSubscription();

    // Re-subscribe if existing subscription was created with a different VAPID key
    if (sub && sub.options?.applicationServerKey) {
      const existingBytes = new Uint8Array(sub.options.applicationServerKey);
      const mismatch =
        existingBytes.length !== expectedKey.length ||
        existingBytes.some((b, idx) => b !== expectedKey[idx]);
      if (mismatch) {
        await sub.unsubscribe().catch(() => {});
        sub = null;
      }
    }

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey as unknown as BufferSource,
      });
    }

    const res = await fetch('/api/push-subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        role,
        subscription: sub.toJSON(),
        preferences: prefs,
        pinCode: pinCode ?? null,
        productIds,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        subscribed: false,
        error: data?.error || 'Failed to save push subscription on server.',
      };
    }

    return { subscribed: true, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to enable push notifications.';
    return { subscribed: false, error: message };
  }
}

/**
 * Check whether the current device & authenticated role have an active Supabase Web Push subscription.
 */
export async function isPushSubscribed(role: PushRole = 'customer'): Promise<boolean> {
  if (!isWebPushSupported()) return false;
  if (Notification.permission !== 'granted') return false;

  try {
    const reg = await ensureServiceWorkerRegistration();
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return false;

    const res = await fetch(
      `/api/push-subscriptions?role=${role}&endpoint=${encodeURIComponent(sub.endpoint)}`,
      { cache: 'no-store', credentials: 'same-origin' }
    );
    if (!res.ok) return false;
    const data = await res.json().catch(() => ({}));
    return Boolean(data?.subscribed);
  } catch {
    return false;
  }
}

/**
 * Unsubscribe or deactivate push notifications on the current device for the given portal role.
 */
export async function unsubscribeFromPush(
  role: PushRole = 'customer',
  options?: { currentDeviceOnly?: boolean }
): Promise<{ error: string | null }> {
  const currentDeviceOnly = Boolean(options?.currentDeviceOnly);
  const browserSub = await getCurrentDevicePushSubscription();
  const endpoint = browserSub?.endpoint ?? null;

  if (currentDeviceOnly && !endpoint) {
    return { error: null };
  }

  try {
    const res = await fetch('/api/push-subscriptions', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        role,
        endpoint,
        deactivateOnly: !currentDeviceOnly,
        currentDeviceOnly,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 401) {
      return { error: data?.error || 'Failed to unsubscribe from push notifications.' };
    }

    // Only revoke browser push endpoint if the other portal role isn't actively subscribed on this device
    if (browserSub) {
      const otherRole: PushRole = role === 'customer' ? 'dealer' : 'customer';
      const checkRes = await fetch(
        `/api/push-subscriptions?role=${otherRole}&endpoint=${encodeURIComponent(browserSub.endpoint)}`,
        { cache: 'no-store', credentials: 'same-origin' }
      ).catch(() => null);
      const checkJson = checkRes ? await checkRes.json().catch(() => ({})) : {};
      if (!checkJson?.subscribed) {
        await browserSub.unsubscribe().catch(() => {});
      }
    }

    return { error: null };
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to unsubscribe.' };
  }
}

/**
 * Get the current push subscription status.
 */
export async function getPushSubscription(role: PushRole = 'customer'): Promise<PushSubscription | null> {
  const active = await isPushSubscribed(role);
  if (!active) return null;
  return {
    id: role,
    customer_id: getCustomerId(),
    endpoint: 'active',
    subscription: {},
    preferences: getNotificationPrefs(),
    pin_code: null,
    product_ids: [],
    is_active: true,
    created_at: '',
    updated_at: '',
  };
}

/**
 * Update notification preferences.
 */
export async function updatePushPreferences(
  prefs: { in_stock: boolean; price_drop: boolean; nearby: boolean },
  pinCode?: string,
  role: PushRole = 'customer',
): Promise<{ error: string | null }> {
  setNotificationPrefs(prefs);
  try {
    const res = await fetch('/api/push-subscriptions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        role,
        preferences: prefs,
        pinCode: pinCode ?? null,
      }),
    });
    if (!res.ok && res.status !== 401) {
      const data = await res.json().catch(() => ({}));
      return { error: data?.error || 'Failed to update preferences.' };
    }
    return { error: null };
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : null };
  }
}

/**
 * Add a product to the customer's watch list for notifications.
 */
export async function watchProduct(productId: string): Promise<{ error: string | null }> {
  try {
    const res = await fetch('/api/push-subscriptions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        role: 'customer',
        watchProductId: productId,
      }),
    });
    if (!res.ok && res.status !== 401) {
      const data = await res.json().catch(() => ({}));
      return { error: data?.error || 'Failed to watch product.' };
    }
    return { error: null };
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : null };
  }
}

/**
 * Remove a product from the watch list.
 */
export async function unwatchProduct(productId: string): Promise<{ error: string | null }> {
  try {
    const res = await fetch('/api/push-subscriptions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        role: 'customer',
        unwatchProductId: productId,
      }),
    });
    if (!res.ok && res.status !== 401) {
      const data = await res.json().catch(() => ({}));
      return { error: data?.error || 'Failed to unwatch product.' };
    }
    return { error: null };
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : null };
  }
}

function getReadBroadcastIds(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(READ_BROADCASTS_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function markBroadcastReadLocal(id: string) {
  if (typeof window === 'undefined') return;
  const set = getReadBroadcastIds();
  set.add(id);
  try {
    localStorage.setItem(READ_BROADCASTS_KEY, JSON.stringify(Array.from(set)));
  } catch { }
}

/**
 * Fetch notifications for the current customer (personal alerts + targeted Admin broadcasts).
 */
export async function fetchNotifications(
  limit = 50,
  customerIdentity?: { id?: string | null; email?: string | null }
): Promise<Notification[]> {
  const deviceCustomerId = getCustomerId();
  const validCustomerIds = new Set(
    [deviceCustomerId, customerIdentity?.id, customerIdentity?.email?.toLowerCase().trim()].filter(
      (v): v is string => Boolean(v)
    )
  );

  let serverPersonal: Notification[] = [];
  if (typeof window !== 'undefined' && customerIdentity?.id) {
    try {
      serverPersonal = await apiSync.fetchNotifications('customer');
    } catch {
      // fallback to local store if unauthenticated
    }
  }

  const { data } = await supabase
    .from('notifications')
    .select('*')
    .order('created_at', { ascending: false });

  const localPersonal = ((data as Notification[]) ?? []).filter((n) => {
    if (n.recipient_role && n.recipient_role !== 'customer') return false;
    return (
      (n.customer_id && validCustomerIds.has(n.customer_id)) ||
      (n.recipient_id &&
        (validCustomerIds.has(n.recipient_id) ||
          validCustomerIds.has(n.recipient_id.toLowerCase())))
    );
  });

  const existingBroadcastIds = new Set(
    [...serverPersonal, ...localPersonal]
      .map((item) => item.related_record_id)
      .filter((val): val is string => typeof val === 'string' && val.length > 0)
  );

  let broadcasts: Notification[] = [];
  try {
    const rawBroadcasts = await getDbNotifications('broadcasts');
    const readSet = getReadBroadcastIds();
    broadcasts = rawBroadcasts
      .filter((b) => {
        if (existingBroadcastIds.has(b.id)) return false;
        if (b.target_audience === 'all' || b.target_audience === 'customers') return true;
        if (b.target_audience === 'specific' && Array.isArray(b.target_user_ids)) {
          return b.target_user_ids.some(
            (id) =>
              validCustomerIds.has(id) ||
              (customerIdentity?.email && id.toLowerCase().trim() === customerIdentity.email.toLowerCase().trim())
          );
        }
        return false;
      })
      .map((b) => ({
        id: b.id,
        customer_id: customerIdentity?.id || deviceCustomerId,
        recipient_role: 'customer' as const,
        type: 'system',
        title: b.title,
        message: b.body,
        product_id: null,
        dealer_id: null,
        link_url: '/customer/notifications',
        product_name: null,
        dealer_name: b.sent_by || 'DealerConnect AI',
        old_value: null,
        new_value: null,
        pin_code: null,
        distance_km: null,
        is_read: readSet.has(b.id),
        created_at: b.sent_at,
      }));
  } catch { }

  const merged = new Map<string, Notification>();
  for (const item of [...serverPersonal, ...localPersonal, ...broadcasts]) {
    if (!merged.has(item.id)) {
      merged.set(item.id, item);
    }
  }

  return Array.from(merged.values())
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, limit);
}

/**
 * Get unread notification count.
 */
export async function fetchUnreadCount(customerIdentity?: { id?: string | null; email?: string | null }): Promise<number> {
  try {
    const all = await fetchNotifications(100, customerIdentity);
    return all.filter((n) => !n.is_read).length;
  } catch {
    return 0;
  }
}

/**
 * Mark a notification as read.
 */
export async function markNotificationRead(id: string): Promise<void> {
  markBroadcastReadLocal(id);
  if (typeof window !== 'undefined') {
    await apiSync.markNotificationRead(id, 'customer').catch(() => {});
  }
  await supabase.from('notifications').update({ is_read: true }).eq('id', id);
}

/**
 * Mark all notifications as read.
 */
export async function markAllNotificationsRead(customerIdentity?: { id?: string | null; email?: string | null }): Promise<void> {
  if (typeof window !== 'undefined' && customerIdentity?.id) {
    await apiSync.markAllNotificationsRead('customer').catch(() => {});
  }
  const all = await fetchNotifications(100, customerIdentity);
  for (const n of all) {
    markBroadcastReadLocal(n.id);
    if (!n.is_read) {
      await supabase.from('notifications').update({ is_read: true }).eq('id', n.id);
    }
  }
}

/**
 * Delete a notification.
 */
export async function deleteNotification(id: string): Promise<void> {
  if (typeof window !== 'undefined') {
    await apiSync.deleteNotification(id).catch(() => {});
  }
  await supabase.from('notifications').delete().eq('id', id);
}

/**
 * Create a notification record (used internally by moderation + stock/price watchers).
 */
export async function createNotification(params: {
  customer_id: string;
  type: 'in_stock' | 'price_drop' | 'nearby_available' | 'moderation_update';
  title: string;
  message: string;
  product_id?: string | null;
  dealer_id?: string | null;
  product_name?: string | null;
  dealer_name?: string | null;
  old_value?: string | null;
  new_value?: string | null;
  pin_code?: string | null;
  distance_km?: number | null;
}): Promise<void> {
  await supabase.from('notifications').insert({
    customer_id: params.customer_id,
    type: params.type,
    title: params.title,
    message: params.message,
    product_id: params.product_id ?? null,
    dealer_id: params.dealer_id ?? null,
    product_name: params.product_name ?? null,
    dealer_name: params.dealer_name ?? null,
    old_value: params.old_value ?? null,
    new_value: params.new_value ?? null,
    pin_code: params.pin_code ?? null,
    distance_km: params.distance_km ?? null,
  });
}

/**
 * Simulate sending a push notification to the browser (for demo — real Web Push needs a server with VAPID keys).
 * Shows a browser notification if permission is granted.
 */
export function showBrowserNotification(title: string, body: string, icon?: string): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    new Notification(title, { body, icon: icon ?? '/icon.png' });
  }
}

/**
 * Generate stock-change and price-drop notifications for watched products.
 * Called when a dealer updates stock status or price.
 */
export async function notifyProductWatchers(
  productId: string,
  productName: string,
  changeType: 'stock' | 'price',
  oldValue: string,
  newValue: string,
  dealerName?: string,
): Promise<void> {
  const { data: subs } = await supabase
    .from('push_subscriptions')
    .select('customer_id, preferences, product_ids')
    .eq('is_active', true)
    .contains('product_ids', [productId]);

  if (!subs || subs.length === 0) return;

  for (const sub of subs) {
    const prefs = sub.preferences as { in_stock: boolean; price_drop: boolean; nearby: boolean };
    const type = changeType === 'stock' ? 'in_stock' : 'price_drop';
    if (changeType === 'stock' && !prefs.in_stock) continue;
    if (changeType === 'price' && !prefs.price_drop) continue;

    const title = changeType === 'stock'
      ? `Stock Update: ${productName}`
      : `Price Drop: ${productName}`;
    const message = changeType === 'stock'
      ? `${productName} is now ${newValue} at ${dealerName ?? 'a shop near you'}.`
      : `${productName} price changed from ${oldValue} to ${newValue} at ${dealerName ?? 'a shop near you'}.`;

    await createNotification({
      customer_id: sub.customer_id,
      type,
      title,
      message,
      product_id: productId,
      product_name: productName,
      dealer_name: dealerName,
      old_value: oldValue,
      new_value: newValue,
    });
  }
}
