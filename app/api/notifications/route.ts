import { NextResponse } from 'next/server';
import { getResolvedPortalAuth, unauthorizedResponse } from '@/lib/server-auth';
import {
  createNotificationInState,
  getServerDb,
  mutateServerDb,
} from '@/lib/server-db';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  dispatchWebPushNotifications,
  type PushDeliverySummary,
} from '@/lib/web-push-server';
import type { Notification, PushNotification } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mergeNotificationLists(
  primary: Notification[],
  secondary: Notification[]
): Notification[] {
  const byId = new Map<string, Notification>();
  const byRelatedKey = new Map<string, Notification>();

  for (const item of [...primary, ...secondary]) {
    if (byId.has(item.id)) continue;
    const relKey = item.related_record_id
      ? `${item.recipient_role || 'customer'}::${item.recipient_id || item.customer_id}::${item.related_record_id}`
      : null;
    if (relKey && byRelatedKey.has(relKey)) {
      const existing = byRelatedKey.get(relKey)!;
      if (item.is_read && !existing.is_read) {
        existing.is_read = true;
      }
      continue;
    }
    const normalized = { ...item };
    byId.set(normalized.id, normalized);
    if (relKey) byRelatedKey.set(relKey, normalized);
  }

  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
}

async function fetchSupabaseNotificationsForScope(params: {
  role: 'customer' | 'dealer' | 'admin';
  userId?: string;
  email?: string | null;
}): Promise<Notification[]> {
  const adminDb = createSupabaseAdminClient();
  if (!adminDb) return [];

  try {
    let query = adminDb
      .from('notifications')
      .select('*')
      .eq('recipient_role', params.role)
      .order('created_at', { ascending: false })
      .limit(150);

    if (params.role === 'customer' && params.userId) {
      const cleanEmail = params.email?.trim().toLowerCase();
      const orClauses = [`recipient_id.eq.${params.userId}`];
      if (UUID_RE.test(params.userId)) {
        orClauses.push(`customer_id.eq.${params.userId}`);
      }
      if (cleanEmail) {
        orClauses.push(`recipient_id.ilike.${cleanEmail}`);
      }
      query = query.or(orClauses.join(','));
    } else if (params.role === 'dealer' && params.userId) {
      const cleanEmail = params.email?.trim().toLowerCase();
      const orClauses = [`recipient_id.eq.${params.userId}`];
      if (UUID_RE.test(params.userId)) {
        orClauses.push(`dealer_id.eq.${params.userId}`);
      }
      if (cleanEmail) {
        orClauses.push(`recipient_id.ilike.${cleanEmail}`);
      }
      query = query.or(orClauses.join(','));
    }

    const { data, error } = await query;
    if (error || !data) return [];
    return data as Notification[];
  } catch {
    return [];
  }
}

async function persistAdminNotificationsToSupabase(params: {
  push: PushNotification;
  serverDbDealers: Array<{ id: string; email: string; status: string }>;
  serverDbCustomers: Array<{ id: string; email: string }>;
}): Promise<void> {
  const adminDb = createSupabaseAdminClient();
  if (!adminDb) return;

  try {
    const audience = params.push.target_audience;
    const rawTargets = Array.isArray(params.push.target_user_ids)
      ? params.push.target_user_ids
          .flatMap((entry) => String(entry).split(','))
          .map((v) => v.trim())
          .filter(Boolean)
      : [];
    const targetLowerSet = new Set(rawTargets.map((t) => t.toLowerCase()));

    const supabaseDealerIds = new Set<string>();
    const dealerRecipients = new Map<string, { id: string; email: string }>();
    const customerRecipients = new Map<string, { id: string; email: string }>();

    if (audience === 'all' || audience === 'dealers' || audience === 'specific') {
      const { data: dbDealers } = await adminDb
        .from('dealers')
        .select('id, email, status')
        .eq('status', 'approved');

      for (const d of dbDealers || []) {
        if (!d?.id) continue;
        supabaseDealerIds.add(String(d.id));
        const dId = String(d.id);
        const dEmail = String(d.email || '').trim().toLowerCase();
        if (
          audience === 'all' ||
          audience === 'dealers' ||
          targetLowerSet.has(dId.toLowerCase()) ||
          (dEmail && targetLowerSet.has(dEmail))
        ) {
          dealerRecipients.set(dId, { id: dId, email: dEmail });
        }
      }

      for (const d of params.serverDbDealers) {
        if (d.status !== 'approved') continue;
        const dEmail = (d.email || '').trim().toLowerCase();
        if (
          audience === 'all' ||
          audience === 'dealers' ||
          targetLowerSet.has(d.id.toLowerCase()) ||
          (dEmail && targetLowerSet.has(dEmail))
        ) {
          if (!dealerRecipients.has(d.id)) {
            dealerRecipients.set(d.id, { id: d.id, email: dEmail });
          }
        }
      }
    }

    if (audience === 'all' || audience === 'customers' || audience === 'specific') {
      const { data: dbCustomers } = await adminDb
        .from('customer_profiles')
        .select('id, email');

      for (const c of dbCustomers || []) {
        if (!c?.id) continue;
        const cId = String(c.id);
        const cEmail = String(c.email || '').trim().toLowerCase();
        if (
          audience === 'all' ||
          audience === 'customers' ||
          targetLowerSet.has(cId.toLowerCase()) ||
          (cEmail && targetLowerSet.has(cEmail))
        ) {
          customerRecipients.set(cId, { id: cId, email: cEmail });
        }
      }

      for (const c of params.serverDbCustomers) {
        const cEmail = (c.email || '').trim().toLowerCase();
        if (
          audience === 'all' ||
          audience === 'customers' ||
          targetLowerSet.has(c.id.toLowerCase()) ||
          (cEmail && targetLowerSet.has(cEmail))
        ) {
          if (!customerRecipients.has(c.id)) {
            customerRecipients.set(c.id, { id: c.id, email: cEmail });
          }
        }
      }
    }

    const rowsToInsert: Array<Record<string, unknown>> = [];
    const seenKeys = new Set<string>();

    for (const d of dealerRecipients.values()) {
      const key = `dealer::${d.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      rowsToInsert.push({
        customer_id: null,
        recipient_role: 'dealer',
        recipient_id: d.id,
        dealer_id: UUID_RE.test(d.id) && supabaseDealerIds.has(d.id) ? d.id : null,
        type: 'admin_announcement',
        title: params.push.title,
        message: params.push.body,
        dealer_name: params.push.sent_by || 'DealerConnect AI Admin',
        link_url: '/dealer?tab=06-notifications',
        related_record_id: params.push.id,
        is_read: false,
        created_at: params.push.sent_at,
      });
    }

    for (const c of customerRecipients.values()) {
      const key = `customer::${c.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      rowsToInsert.push({
        customer_id: UUID_RE.test(c.id) ? c.id : null,
        recipient_role: 'customer',
        recipient_id: c.id,
        dealer_id: null,
        type: 'admin_announcement',
        title: params.push.title,
        message: params.push.body,
        dealer_name: params.push.sent_by || 'DealerConnect AI Admin',
        link_url: '/customer/notifications',
        related_record_id: params.push.id,
        is_read: false,
        created_at: params.push.sent_at,
      });
    }

    // Preserve explicit email/ID targets that weren't matched to a directory row yet
    if (audience === 'specific') {
      for (const raw of rawTargets) {
        const lower = raw.toLowerCase();
        const alreadyDealer = Array.from(dealerRecipients.values()).some(
          (d) => d.id.toLowerCase() === lower || d.email === lower
        );
        const alreadyCustomer = Array.from(customerRecipients.values()).some(
          (c) => c.id.toLowerCase() === lower || c.email === lower
        );
        if (!alreadyDealer && !alreadyCustomer) {
          rowsToInsert.push({
            customer_id: UUID_RE.test(raw) ? raw : null,
            recipient_role: 'customer',
            recipient_id: raw,
            dealer_id: null,
            type: 'admin_announcement',
            title: params.push.title,
            message: params.push.body,
            dealer_name: params.push.sent_by || 'DealerConnect AI Admin',
            link_url: '/customer/notifications',
            related_record_id: params.push.id,
            is_read: false,
            created_at: params.push.sent_at,
          });
        }
      }
    }

    const CHUNK = 100;
    for (let i = 0; i < rowsToInsert.length; i += CHUNK) {
      const { error } = await adminDb
        .from('notifications')
        .insert(rowsToInsert.slice(i, i + CHUNK));
      if (error) {
        console.error('[Notifications] Supabase insert warning:', error.message);
      }
    }
  } catch (err: unknown) {
    console.error(
      '[Notifications] Supabase notification persistence failed:',
      err instanceof Error ? err.message : 'Unknown error'
    );
  }
}

export async function GET(request: Request) {
  const auth = await getResolvedPortalAuth(request);
  const { searchParams } = new URL(request.url);
  const scope = searchParams.get('scope');
  const db = getServerDb();

  if (scope === 'admin_push') {
    if (!auth.admin) return unauthorizedResponse('Admin authorization required', 403);
    return NextResponse.json({ pushNotifications: db.pushNotifications });
  }

  if (scope === 'broadcasts') {
    if (auth.admin) {
      return NextResponse.json({ pushNotifications: db.pushNotifications });
    }
    const filtered = db.pushNotifications.filter((b) => {
      if (b.target_audience === 'all') return Boolean(auth.customer || auth.dealer);
      if (b.target_audience === 'customers') return Boolean(auth.customer);
      if (b.target_audience === 'dealers') return Boolean(auth.dealer);
      if (b.target_audience === 'specific' && Array.isArray(b.target_user_ids)) {
        const targets = b.target_user_ids
          .flatMap((id) => String(id).split(','))
          .map((id) => id.trim().toLowerCase())
          .filter(Boolean);
        if (auth.customer) {
          if (
            targets.includes(auth.customer.sub.toLowerCase()) ||
            targets.includes(auth.customer.email.toLowerCase())
          ) {
            return true;
          }
        }
        if (auth.dealer) {
          const dEmail = (auth.dealerRecord?.email || auth.dealer.email || '').toLowerCase();
          if (
            targets.includes(auth.dealer.dealerId!.toLowerCase()) ||
            (dEmail && targets.includes(dEmail))
          ) {
            return true;
          }
        }
      }
      return false;
    });
    return NextResponse.json({ pushNotifications: filtered });
  }

  if (scope === 'admin') {
    if (!auth.admin) return unauthorizedResponse('Admin authorization required', 403);
    return NextResponse.json({
      notifications: db.notifications.filter((n) => n.recipient_role === 'admin'),
    });
  }

  if (scope === 'dealer') {
    if (!auth.dealer) return unauthorizedResponse('Dealer authorization required', 401);
    const dealerId = auth.dealer.dealerId!;
    const dealerEmail = auth.dealerRecord?.email || auth.dealer.email || null;
    const localDealer = db.notifications.filter(
      (n) =>
        n.recipient_role === 'dealer' &&
        (n.recipient_id === dealerId ||
          (dealerEmail && n.recipient_id?.toLowerCase() === dealerEmail.toLowerCase()))
    );
    const remoteDealer = await fetchSupabaseNotificationsForScope({
      role: 'dealer',
      userId: dealerId,
      email: dealerEmail,
    });
    return NextResponse.json({
      notifications: mergeNotificationLists(remoteDealer, localDealer),
    });
  }

  if (scope === 'customer') {
    if (!auth.customer) return unauthorizedResponse('Customer login required', 401);
    const custId = auth.customer.sub;
    const custEmail = auth.customer.email.toLowerCase();
    const localCustomer = db.notifications.filter(
      (n) =>
        n.recipient_role === 'customer' &&
        (n.recipient_id === custId || n.recipient_id?.toLowerCase() === custEmail)
    );
    const remoteCustomer = await fetchSupabaseNotificationsForScope({
      role: 'customer',
      userId: custId,
      email: custEmail,
    });
    return NextResponse.json({
      notifications: mergeNotificationLists(remoteCustomer, localCustomer),
    });
  }

  if (!auth.admin && !auth.dealer && !auth.customer) {
    return NextResponse.json({ notifications: [] });
  }

  const localCombined = db.notifications.filter((n) => {
    if (n.recipient_role === 'admin' && auth.admin) return true;
    if (n.recipient_role === 'dealer' && auth.dealer && n.recipient_id === auth.dealer.dealerId) return true;
    if (
      n.recipient_role === 'customer' &&
      auth.customer &&
      (n.recipient_id === auth.customer.sub ||
        n.recipient_id?.toLowerCase() === auth.customer.email.toLowerCase())
    ) {
      return true;
    }
    return false;
  });

  const remoteParts: Notification[] = [];
  if (auth.customer) {
    remoteParts.push(
      ...(await fetchSupabaseNotificationsForScope({
        role: 'customer',
        userId: auth.customer.sub,
        email: auth.customer.email,
      }))
    );
  }
  if (auth.dealer?.dealerId) {
    remoteParts.push(
      ...(await fetchSupabaseNotificationsForScope({
        role: 'dealer',
        userId: auth.dealer.dealerId,
        email: auth.dealerRecord?.email || auth.dealer.email,
      }))
    );
  }

  return NextResponse.json({
    notifications: mergeNotificationLists(remoteParts, localCombined),
  });
}

export async function POST(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    if (!auth.admin) {
      return unauthorizedResponse('Only Admins can broadcast system push notifications.', 403);
    }

    const body = await request.json();
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const messageBody = typeof body?.body === 'string' ? body.body.trim() : '';
    const audience = (body?.target_audience || 'all') as PushNotification['target_audience'];

    if (!title || !messageBody) {
      return NextResponse.json({ error: 'Title and message body are required.' }, { status: 400 });
    }

    const targetUserIds = Array.isArray(body?.target_user_ids)
      ? body.target_user_ids.map(String).map((v: string) => v.trim()).filter(Boolean)
      : null;

    const result = mutateServerDb((state, emit) => {
      const push: PushNotification = {
        id: `push-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title,
        body: messageBody,
        target_audience: audience,
        target_user_ids: targetUserIds && targetUserIds.length > 0 ? targetUserIds : null,
        sent_by: auth.admin!.email,
        sent_at: new Date().toISOString(),
        delivery_status: 'sent',
      };

      state.pushNotifications = [push, ...state.pushNotifications];

      if (audience === 'all' || audience === 'dealers') {
        for (const d of state.dealers.filter((dl) => dl.status === 'approved')) {
          createNotificationInState(state, {
            recipientId: d.id,
            recipientRole: 'dealer',
            type: 'system',
            title,
            message: messageBody,
            dealerId: d.id,
            relatedRecordId: push.id,
            linkUrl: '/dealer?tab=06-notifications',
          });
        }
      }

      if (audience === 'all' || audience === 'customers') {
        for (const c of state.customers) {
          createNotificationInState(state, {
            recipientId: c.id,
            recipientRole: 'customer',
            type: 'system',
            title,
            message: messageBody,
            relatedRecordId: push.id,
            linkUrl: '/customer/notifications',
          });
        }
      }

      if (audience === 'specific' && push.target_user_ids) {
        const normalizedTargets = push.target_user_ids
          .flatMap((entry) => String(entry).split(','))
          .map((v) => v.trim())
          .filter(Boolean);

        for (const rawTarget of normalizedTargets) {
          const lower = rawTarget.toLowerCase();
          const matchedDealer = state.dealers.find(
            (dl) => dl.id.toLowerCase() === lower || dl.email.toLowerCase() === lower
          );
          if (matchedDealer) {
            createNotificationInState(state, {
              recipientId: matchedDealer.id,
              recipientRole: 'dealer',
              type: 'system',
              title,
              message: messageBody,
              dealerId: matchedDealer.id,
              relatedRecordId: push.id,
              linkUrl: '/dealer?tab=06-notifications',
            });
          } else {
            createNotificationInState(state, {
              recipientId: rawTarget,
              recipientRole: 'customer',
              type: 'system',
              title,
              message: messageBody,
              relatedRecordId: push.id,
              linkUrl: '/customer/notifications',
            });
          }
        }
      }

      emit({
        topic: 'notifications',
        action: 'created',
        recordId: push.id,
        recipientRole: audience === 'dealers' ? 'dealer' : audience === 'customers' ? 'customer' : 'all',
      });

      return {
        pushNotification: push,
        dealersSnapshot: state.dealers.map((d) => ({ id: d.id, email: d.email, status: d.status })),
        customersSnapshot: state.customers.map((c) => ({ id: c.id, email: c.email })),
      };
    });

    await persistAdminNotificationsToSupabase({
      push: result.pushNotification,
      serverDbDealers: result.dealersSnapshot,
      serverDbCustomers: result.customersSnapshot,
    });

    const delivery: PushDeliverySummary = await dispatchWebPushNotifications({
      title,
      body: messageBody,
      targetAudience: audience,
      targetUserIds: result.pushNotification.target_user_ids,
      pushId: result.pushNotification.id,
    });

    const deliveryStatus: PushNotification['delivery_status'] =
      delivery.totalTargets > 0 && delivery.sentCount === 0 && delivery.failedCount > 0
        ? 'failed'
        : 'sent';

    mutateServerDb((state) => {
      state.pushNotifications = state.pushNotifications.map((item) =>
        item.id === result.pushNotification.id
          ? {
              ...item,
              delivery_status: deliveryStatus,
              sent_count: delivery.sentCount,
              failed_count: delivery.failedCount,
              removed_count: delivery.removedCount,
            }
          : item
      );
    });

    const updatedPush: PushNotification = {
      ...result.pushNotification,
      delivery_status: deliveryStatus,
      sent_count: delivery.sentCount,
      failed_count: delivery.failedCount,
      removed_count: delivery.removedCount,
    };

    return NextResponse.json(
      { pushNotification: updatedPush, delivery },
      { status: 201 }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to send broadcast';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    if (!auth.admin && !auth.dealer && !auth.customer) {
      return unauthorizedResponse('Authentication required', 401);
    }

    const body = await request.json();
    const id = typeof body?.id === 'string' ? body.id.trim() : null;
    const markAll = Boolean(body?.markAll);
    const scope = typeof body?.scope === 'string' ? body.scope : null;

    const result = mutateServerDb((state, emit) => {
      const canTouch = (n: { recipient_role?: string; recipient_id?: string; customer_id: string }) => {
        if (scope && n.recipient_role && n.recipient_role !== scope) return false;
        if (n.recipient_role === 'admin') return Boolean(auth.admin);
        if (n.recipient_role === 'dealer') return Boolean(auth.dealer && n.recipient_id === auth.dealer.dealerId);
        if (n.recipient_role === 'customer') {
          return Boolean(
            auth.customer &&
              (n.recipient_id === auth.customer.sub ||
                n.recipient_id?.toLowerCase() === auth.customer.email.toLowerCase())
          );
        }
        return false;
      };

      state.notifications = state.notifications.map((n) => {
        if (!canTouch(n)) return n;
        if (markAll || (id && n.id === id)) {
          return { ...n, is_read: true };
        }
        return n;
      });

      emit({
        topic: 'notifications',
        action: 'updated',
        recordId: id || undefined,
        recipientRole: (scope as 'customer' | 'dealer' | 'admin') || 'all',
      });
      return { updated: true };
    });

    const adminDb = createSupabaseAdminClient();
    if (adminDb && (id || markAll)) {
      if (auth.customer && (!scope || scope === 'customer')) {
        const custEmail = auth.customer.email.toLowerCase();
        const orClauses = [`recipient_id.eq.${auth.customer.sub}`, `recipient_id.ilike.${custEmail}`];
        if (UUID_RE.test(auth.customer.sub)) orClauses.push(`customer_id.eq.${auth.customer.sub}`);
        let q = adminDb
          .from('notifications')
          .update({ is_read: true })
          .eq('recipient_role', 'customer')
          .or(orClauses.join(','));
        if (!markAll && id && UUID_RE.test(id)) q = q.eq('id', id);
        await q;
      }
      if (auth.dealer?.dealerId && (!scope || scope === 'dealer')) {
        const dealerEmail = (auth.dealerRecord?.email || auth.dealer.email || '').toLowerCase();
        const orClauses = [`recipient_id.eq.${auth.dealer.dealerId}`];
        if (UUID_RE.test(auth.dealer.dealerId)) orClauses.push(`dealer_id.eq.${auth.dealer.dealerId}`);
        if (dealerEmail) orClauses.push(`recipient_id.ilike.${dealerEmail}`);
        let q = adminDb
          .from('notifications')
          .update({ is_read: true })
          .eq('recipient_role', 'dealer')
          .or(orClauses.join(','));
        if (!markAll && id && UUID_RE.test(id)) q = q.eq('id', id);
        await q;
      }
    }

    return NextResponse.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to update notifications';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    if (!auth.admin && !auth.dealer && !auth.customer) {
      return unauthorizedResponse('Authentication required', 401);
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id')?.trim() || '';
    if (!id) {
      return NextResponse.json({ error: 'Notification ID is required' }, { status: 400 });
    }

    const result = mutateServerDb((state, emit) => {
      state.notifications = state.notifications.filter((n) => {
        if (n.id !== id) return true;
        if (n.recipient_role === 'admin' && auth.admin) return false;
        if (n.recipient_role === 'dealer' && auth.dealer && n.recipient_id === auth.dealer.dealerId) return false;
        if (
          n.recipient_role === 'customer' &&
          auth.customer &&
          (n.recipient_id === auth.customer.sub ||
            n.recipient_id?.toLowerCase() === auth.customer.email.toLowerCase())
        ) {
          return false;
        }
        return true;
      });
      emit({ topic: 'notifications', action: 'deleted', recordId: id });
      return { deleted: true };
    });

    const adminDb = createSupabaseAdminClient();
    if (adminDb && UUID_RE.test(id)) {
      if (auth.admin) {
        await adminDb.from('notifications').delete().eq('id', id);
      } else {
        if (auth.customer) {
          const custEmail = auth.customer.email.toLowerCase();
          const orClauses = [`recipient_id.eq.${auth.customer.sub}`, `recipient_id.ilike.${custEmail}`];
          if (UUID_RE.test(auth.customer.sub)) orClauses.push(`customer_id.eq.${auth.customer.sub}`);
          await adminDb
            .from('notifications')
            .delete()
            .eq('id', id)
            .eq('recipient_role', 'customer')
            .or(orClauses.join(','));
        }
        if (auth.dealer?.dealerId) {
          const orClauses = [`recipient_id.eq.${auth.dealer.dealerId}`];
          if (UUID_RE.test(auth.dealer.dealerId)) orClauses.push(`dealer_id.eq.${auth.dealer.dealerId}`);
          await adminDb
            .from('notifications')
            .delete()
            .eq('id', id)
            .eq('recipient_role', 'dealer')
            .or(orClauses.join(','));
        }
      }
    }

    return NextResponse.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to delete notification';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
