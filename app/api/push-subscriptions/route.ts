import { NextResponse } from 'next/server';
import { getResolvedPortalAuth, unauthorizedResponse } from '@/lib/server-auth';
import {
  getActivePushSubscriptionStatus,
  getVapidPublicKey,
  isValidPushSubscriptionPayload,
  isWebPushConfigured,
  reconcileEndpointForAuthenticatedUser,
  removePushSubscription,
  updatePushSubscriptionSettings,
  upsertPushSubscription,
  type PushRecipientRole,
} from '@/lib/web-push-server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function resolveIdentityForRole(
  auth: Awaited<ReturnType<typeof getResolvedPortalAuth>>,
  requestedRole?: string | null
): {
  role: PushRecipientRole | null;
  userId: string | null;
  dealerId?: string | null;
  email?: string | null;
  unauthorizedReason?: string;
} {
  if (requestedRole === 'dealer') {
    if (!auth.dealer?.dealerId) {
      return {
        role: 'dealer',
        userId: null,
        unauthorizedReason: 'Dealer login required for push notifications.',
      };
    }
    return {
      role: 'dealer',
      userId: auth.dealer.dealerId,
      dealerId: auth.dealer.dealerId,
      email: auth.dealerRecord?.email || auth.dealer.email || null,
    };
  }

  if (requestedRole === 'customer') {
    if (!auth.customer?.sub) {
      return {
        role: 'customer',
        userId: null,
        unauthorizedReason: 'Customer login required to enable push notifications.',
      };
    }
    return {
      role: 'customer',
      userId: auth.customer.sub,
      email: auth.customer.email || null,
    };
  }

  if (auth.customer?.sub) {
    return {
      role: 'customer',
      userId: auth.customer.sub,
      email: auth.customer.email || null,
    };
  }
  if (auth.dealer?.dealerId) {
    return {
      role: 'dealer',
      userId: auth.dealer.dealerId,
      dealerId: auth.dealer.dealerId,
      email: auth.dealerRecord?.email || auth.dealer.email || null,
    };
  }

  return {
    role: null,
    userId: null,
    unauthorizedReason: 'Sign in required to manage push notifications.',
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const requestedRole = searchParams.get('role');
  const endpoint = searchParams.get('endpoint')?.trim() || null;

  const publicKey = getVapidPublicKey();
  const configured = isWebPushConfigured();
  const auth = await getResolvedPortalAuth(request);
  const identity = resolveIdentityForRole(auth, requestedRole);

  if (!identity.role || !identity.userId) {
    return NextResponse.json({
      configured,
      publicKey,
      authenticated: false,
      subscribed: false,
      activeCount: 0,
    });
  }

  if (endpoint) {
    await reconcileEndpointForAuthenticatedUser({
      recipientRole: identity.role,
      userId: identity.userId,
      endpoint,
    }).catch(() => {});
  }

  const status = await getActivePushSubscriptionStatus({
    recipientRole: identity.role,
    userId: identity.userId,
    endpoint,
  });

  return NextResponse.json({
    configured,
    publicKey,
    authenticated: true,
    role: identity.role,
    subscribed: status.subscribed,
    activeCount: status.activeCount,
  });
}

export async function POST(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    const body = await request.json();
    const requestedRole = typeof body?.role === 'string' ? body.role.trim() : null;
    const identity = resolveIdentityForRole(auth, requestedRole);

    if (!identity.role || !identity.userId) {
      return unauthorizedResponse(identity.unauthorizedReason || 'Authentication required', 401);
    }

    if (!isWebPushConfigured()) {
      return NextResponse.json(
        { error: 'Web Push VAPID keys are not configured on the server.' },
        { status: 503 }
      );
    }

    if (!isValidPushSubscriptionPayload(body?.subscription)) {
      return NextResponse.json(
        { error: 'A valid browser PushSubscription with HTTPS endpoint and encryption keys is required.' },
        { status: 400 }
      );
    }

    const prefsRaw = body?.preferences as Record<string, unknown> | undefined;
    const preferences = {
      in_stock: prefsRaw?.in_stock !== false,
      price_drop: prefsRaw?.price_drop !== false,
      nearby: prefsRaw?.nearby !== false,
    };

    const result = await upsertPushSubscription({
      recipientRole: identity.role,
      userId: identity.userId,
      dealerId: identity.dealerId,
      email: identity.email,
      subscription: body.subscription,
      preferences,
      pinCode: typeof body?.pinCode === 'string' ? body.pinCode.trim() || null : null,
      productIds: Array.isArray(body?.productIds) ? body.productIds.map(String) : [],
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error || 'Failed to save push subscription.' },
        { status: 500 }
      );
    }

    return NextResponse.json({ subscribed: true, role: identity.role }, { status: 201 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Invalid push subscription request';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    const body = await request.json();
    const requestedRole = typeof body?.role === 'string' ? body.role.trim() : null;
    const identity = resolveIdentityForRole(auth, requestedRole);

    if (!identity.role || !identity.userId) {
      return unauthorizedResponse(identity.unauthorizedReason || 'Authentication required', 401);
    }

    const prefsRaw = body?.preferences as Record<string, unknown> | undefined;
    const preferences = prefsRaw
      ? {
          in_stock: prefsRaw.in_stock !== false,
          price_drop: prefsRaw.price_drop !== false,
          nearby: prefsRaw.nearby !== false,
        }
      : undefined;

    const res = await updatePushSubscriptionSettings({
      recipientRole: identity.role,
      userId: identity.userId,
      preferences,
      pinCode:
        body?.pinCode === null
          ? null
          : typeof body?.pinCode === 'string'
          ? body.pinCode.trim() || null
          : undefined,
      watchProductId:
        typeof body?.watchProductId === 'string' ? body.watchProductId.trim() : undefined,
      unwatchProductId:
        typeof body?.unwatchProductId === 'string' ? body.unwatchProductId.trim() : undefined,
    });

    if (!res.ok) {
      return NextResponse.json({ error: res.error || 'Failed to update settings' }, { status: 500 });
    }

    return NextResponse.json({ updated: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to update push preferences';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    const { searchParams } = new URL(request.url);
    let requestedRole = searchParams.get('role');
    let endpoint = searchParams.get('endpoint')?.trim() || null;
    let deactivateOnly = searchParams.get('deactivateOnly') === 'true';
    let currentDeviceOnly = searchParams.get('currentDeviceOnly') === 'true';

    try {
      const body = await request.json();
      if (typeof body?.role === 'string') requestedRole = body.role.trim();
      if (!endpoint && typeof body?.endpoint === 'string') endpoint = body.endpoint.trim() || null;
      if (typeof body?.deactivateOnly === 'boolean') deactivateOnly = body.deactivateOnly;
      if (typeof body?.currentDeviceOnly === 'boolean') currentDeviceOnly = body.currentDeviceOnly;
    } catch {
      // Optional body on DELETE
    }

    const identity = resolveIdentityForRole(auth, requestedRole);
    if (!identity.role || !identity.userId) {
      return unauthorizedResponse(identity.unauthorizedReason || 'Authentication required', 401);
    }

    if (currentDeviceOnly && !endpoint) {
      return NextResponse.json({ subscribed: false });
    }

    const res = await removePushSubscription({
      recipientRole: identity.role,
      userId: identity.userId,
      endpoint,
      deactivateOnly,
    });

    if (!res.ok) {
      return NextResponse.json({ error: res.error || 'Failed to unsubscribe' }, { status: 500 });
    }

    return NextResponse.json({ subscribed: false });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to unsubscribe';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
