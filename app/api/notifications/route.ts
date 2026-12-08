import { NextResponse } from 'next/server';
import { getResolvedPortalAuth, unauthorizedResponse } from '@/lib/server-auth';
import {
  createNotificationInState,
  getServerDb,
  mutateServerDb,
} from '@/lib/server-db';
import {
  dispatchWebPushNotifications,
  type PushDeliverySummary,
} from '@/lib/web-push-server';
import type { PushNotification } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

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
    const dealerId = auth.dealer.dealerId;
    return NextResponse.json({
      notifications: db.notifications.filter(
        (n) => n.recipient_role === 'dealer' && n.recipient_id === dealerId
      ),
    });
  }

  if (scope === 'customer') {
    if (!auth.customer) return unauthorizedResponse('Customer login required', 401);
    const custId = auth.customer.sub;
    const custEmail = auth.customer.email.toLowerCase();
    return NextResponse.json({
      notifications: db.notifications.filter(
        (n) =>
          n.recipient_role === 'customer' &&
          (n.recipient_id === custId || n.recipient_id?.toLowerCase() === custEmail)
      ),
    });
  }

  if (!auth.admin && !auth.dealer && !auth.customer) {
    return NextResponse.json({ notifications: [] });
  }

  const combined = db.notifications.filter((n) => {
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

  return NextResponse.json({ notifications: combined });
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

      return { pushNotification: push };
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

    return NextResponse.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to delete notification';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
