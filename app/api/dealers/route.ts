import { NextResponse } from 'next/server';
import { getPortalAuthContext, unauthorizedResponse } from '@/lib/server-auth';
import {
  createNotificationInState,
  getServerDb,
  mutateServerDb,
  recordModerationLogInState,
} from '@/lib/server-db';
import type { Dealer } from '@/lib/types';
import { hashPassword } from '@/lib/password';
import {
  createSupabaseAdminClient,
  findSupabaseAuthUserByEmail,
  getSupabaseUserRoles,
} from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const auth = getPortalAuthContext(request);
  const { searchParams } = new URL(request.url);
  const scope = searchParams.get('scope');
  const db = getServerDb();

  if (scope === 'admin' && !auth.admin) {
    return unauthorizedResponse('Admin authorization required', 403);
  }

  const byEmail = new Map<string, Dealer>();
  for (const d of db.dealers) {
    byEmail.set(d.email.toLowerCase(), d);
  }

  const adminDb = createSupabaseAdminClient();
  if (adminDb) {
    const query =
      auth.admin && scope === 'admin'
        ? adminDb.from('dealers').select('*').order('created_at', { ascending: false }).limit(300)
        : adminDb
            .from('dealers')
            .select('*')
            .eq('status', 'approved')
            .order('created_at', { ascending: false })
            .limit(300);

    const { data: supaRows } = await query;
    if (Array.isArray(supaRows)) {
      for (const row of supaRows) {
        const r = row as Record<string, unknown>;
        const emailKey = String(r.email || '').toLowerCase();
        if (!emailKey) continue;
        const prefs =
          r.preferences && typeof r.preferences === 'object'
            ? (r.preferences as Record<string, unknown>)
            : {};
        const existing = byEmail.get(emailKey);
        byEmail.set(emailKey, {
          ...(existing || {}),
          id: String(r.id),
          shop_name: String(r.shop_name || existing?.shop_name || ''),
          description:
            typeof prefs.description === 'string'
              ? prefs.description
              : existing?.description ?? null,
          owner_name: String(r.owner_name || existing?.owner_name || ''),
          email: emailKey,
          phone: String(r.phone || existing?.phone || ''),
          whatsapp: typeof r.whatsapp === 'string' ? r.whatsapp : existing?.whatsapp ?? null,
          address: String(r.address || existing?.address || ''),
          village: typeof r.village === 'string' ? r.village : existing?.village ?? null,
          city: String(r.city || existing?.city || ''),
          district: typeof r.district === 'string' ? r.district : existing?.district || 'Konaseema',
          state: typeof r.state === 'string' ? r.state : existing?.state || 'Andhra Pradesh',
          pin_code: String(r.pin_code || existing?.pin_code || ''),
          gst_number:
            typeof r.gst_number === 'string' ? r.gst_number : existing?.gst_number ?? null,
          logo_url: typeof r.logo_url === 'string' ? r.logo_url : existing?.logo_url ?? null,
          banner_url: typeof r.banner_url === 'string' ? r.banner_url : existing?.banner_url ?? null,
          map_lat: typeof r.map_lat === 'number' ? r.map_lat : existing?.map_lat ?? 16.5787,
          map_lng: typeof r.map_lng === 'number' ? r.map_lng : existing?.map_lng ?? 82.0061,
          working_hours: (r.working_hours as Dealer['working_hours']) ||
            existing?.working_hours || { mon_sat: '09:00 AM - 09:00 PM', sun: '10:00 AM - 02:00 PM' },
          rating: Number(r.rating) || existing?.rating || 0,
          rating_count: Number(r.rating_count) || existing?.rating_count || 0,
          status: (r.status as Dealer['status']) || existing?.status || 'pending',
          auth_user_id:
            typeof r.user_id === 'string'
              ? r.user_id
              : existing?.auth_user_id || `user-${String(r.id)}`,
          business_category_id:
            typeof r.business_category_id === 'string'
              ? r.business_category_id
              : existing?.business_category_id ?? null,
          delivery_available: r.delivery_available !== false,
          pickup_available: r.pickup_available !== false,
          home_delivery_radius_km: Number(r.home_delivery_radius_km) || 10,
          product_count: Number(r.product_count) || existing?.product_count || 0,
          view_count: Number(r.view_count) || existing?.view_count || 0,
          preferences: prefs,
          created_at: String(r.created_at || existing?.created_at || new Date().toISOString()),
          updated_at: String(r.approved_at || r.created_at || new Date().toISOString()),
          approved_at:
            typeof r.approved_at === 'string' ? r.approved_at : existing?.approved_at ?? null,
        });
      }
    }
  }

  const allDealers = Array.from(byEmail.values());
  if (scope === 'admin' || auth.admin) {
    return NextResponse.json({ dealers: allDealers });
  }

  return NextResponse.json({
    dealers: allDealers.filter(
      (d) => d.status === 'approved' || (auth.dealer && d.id === auth.dealer.dealerId)
    ),
  });
}

export async function POST(request: Request) {
  try {
    const auth = getPortalAuthContext(request);
    if (!auth.admin) {
      return unauthorizedResponse('Only Admins can directly register or upsert dealer profiles.', 403);
    }

    const body = await request.json();
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const shopName = typeof body?.shop_name === 'string' ? body.shop_name.trim() : '';
    if (!email || !shopName) {
      return NextResponse.json({ error: 'Shop name and email are required.' }, { status: 400 });
    }

    const result = mutateServerDb((state, emit) => {
      const nowIso = new Date().toISOString();
      const id =
        (typeof body?.id === 'string' && body.id.trim()) ||
        `dealer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const idx = state.dealers.findIndex((d) => d.id === id);

      const dealer: Dealer = {
        ...(idx >= 0 ? state.dealers[idx] : {}),
        id,
        shop_name: shopName,
        description: body?.description ?? null,
        owner_name: body?.owner_name || 'Shop Owner',
        email,
        phone: body?.phone || '+91 98480 00000',
        whatsapp: body?.whatsapp ?? null,
        address: body?.address || 'Main Road',
        village: body?.village ?? null,
        city: body?.city || 'Amalapuram',
        district: body?.district || 'Konaseema',
        state: body?.state || 'Andhra Pradesh',
        pin_code: body?.pin_code || '533201',
        gst_number: body?.gst_number ?? null,
        logo_url: body?.logo_url ?? null,
        banner_url: body?.banner_url ?? null,
        map_lat: typeof body?.map_lat === 'number' ? body.map_lat : 16.5787,
        map_lng: typeof body?.map_lng === 'number' ? body.map_lng : 82.0061,
        working_hours: body?.working_hours || { mon_sat: '09:00 AM - 09:00 PM', sun: '10:00 AM - 02:00 PM' },
        rating: idx >= 0 ? state.dealers[idx].rating : 0,
        rating_count: idx >= 0 ? state.dealers[idx].rating_count : 0,
        status: body?.status || 'approved',
        auth_user_id: body?.auth_user_id || `user-${id}`,
        business_category_id: body?.business_category_id ?? null,
        delivery_available: body?.delivery_available !== false,
        pickup_available: body?.pickup_available !== false,
        home_delivery_radius_km: Number(body?.home_delivery_radius_km) || 10,
        product_count: idx >= 0 ? state.dealers[idx].product_count : 0,
        view_count: idx >= 0 ? state.dealers[idx].view_count : 0,
        created_at: idx >= 0 ? state.dealers[idx].created_at : nowIso,
        updated_at: nowIso,
        approved_at: body?.status === 'approved' ? nowIso : (idx >= 0 ? state.dealers[idx].approved_at : null),
      };

      if (idx >= 0) {
        state.dealers[idx] = dealer;
      } else {
        state.dealers = [dealer, ...state.dealers];
      }

      if (body?.password && typeof body.password === 'string') {
        state.dealerCredentials[email] = {
          dealerId: dealer.id,
          email,
          password: hashPassword(body.password.trim()),
          status: dealer.status,
        };
      } else if (state.dealerCredentials[email]) {
        state.dealerCredentials[email].status = dealer.status;
      }

      recordModerationLogInState(state, {
        action: idx >= 0 ? 'dealer_updated' : 'dealer_created',
        entityType: 'dealer',
        entityId: dealer.id,
        entityName: dealer.shop_name,
        performedBy: auth.admin!.email,
      });

      emit({ topic: 'dealers', action: idx >= 0 ? 'updated' : 'created', recordId: dealer.id, dealerId: dealer.id });
      emit({ topic: 'moderation_logs', action: 'created', recordId: dealer.id });
      return { dealer };
    });

    return NextResponse.json({ dealer: result.dealer }, { status: 201 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to save dealer';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = getPortalAuthContext(request);
    if (!auth.admin && !auth.dealer) {
      return unauthorizedResponse('Admin or Dealer authentication required', 401);
    }

    const body = await request.json();
    const targetId = typeof body?.id === 'string' && body.id.trim()
      ? body.id.trim()
      : auth.dealer?.dealerId || '';

    if (!targetId) {
      return NextResponse.json({ error: 'Dealer ID is required.' }, { status: 400 });
    }

    if (!auth.admin && (!auth.dealer || targetId !== auth.dealer.dealerId)) {
      return unauthorizedResponse('Dealers can only update their own showroom settings.', 403);
    }

    const result = mutateServerDb((state, emit) => {
      const idx = state.dealers.findIndex((d) => d.id === targetId);
      if (idx === -1) {
        return { error: 'Dealer not found', status: 404 as const };
      }

      const existing = state.dealers[idx];
      const nowIso = new Date().toISOString();

      const updated: Dealer = auth.admin
        ? {
            ...existing,
            ...body,
            id: existing.id,
            rating: existing.rating,
            rating_count: existing.rating_count,
            updated_at: nowIso,
          }
        : {
            ...existing,
            shop_name: typeof body?.shop_name === 'string' && body.shop_name.trim() ? body.shop_name.trim() : existing.shop_name,
            description: body?.description !== undefined ? body.description : existing.description,
            owner_name: typeof body?.owner_name === 'string' && body.owner_name.trim() ? body.owner_name.trim() : existing.owner_name,
            phone: typeof body?.phone === 'string' && body.phone.trim() ? body.phone.trim() : existing.phone,
            whatsapp: body?.whatsapp !== undefined ? body.whatsapp : existing.whatsapp,
            address: typeof body?.address === 'string' && body.address.trim() ? body.address.trim() : existing.address,
            city: typeof body?.city === 'string' && body.city.trim() ? body.city.trim() : existing.city,
            district: typeof body?.district === 'string' && body.district.trim() ? body.district.trim() : existing.district,
            state: typeof body?.state === 'string' && body.state.trim() ? body.state.trim() : existing.state,
            pin_code: typeof body?.pin_code === 'string' && body.pin_code.trim() ? body.pin_code.trim() : existing.pin_code,
            working_hours: body?.working_hours || existing.working_hours,
            delivery_available: typeof body?.delivery_available === 'boolean' ? body.delivery_available : existing.delivery_available,
            pickup_available: typeof body?.pickup_available === 'boolean' ? body.pickup_available : existing.pickup_available,
            home_delivery_radius_km: typeof body?.home_delivery_radius_km === 'number' ? body.home_delivery_radius_km : existing.home_delivery_radius_km,
            low_stock_threshold: typeof body?.low_stock_threshold === 'number' ? Math.max(1, Math.floor(body.low_stock_threshold)) : existing.low_stock_threshold,
            logo_url: body?.logo_url !== undefined ? body.logo_url : existing.logo_url,
            banner_url: body?.banner_url !== undefined ? body.banner_url : existing.banner_url,
            preferences:
              body?.preferences && typeof body.preferences === 'object'
                ? { ...(existing.preferences || {}), ...body.preferences }
                : existing.preferences,
            updated_at: nowIso,
          };

      state.dealers[idx] = updated;

      if (auth.admin && body?.status && body.status !== existing.status) {
        const emailKey = updated.email.toLowerCase();
        if (state.dealerCredentials[emailKey]) {
          state.dealerCredentials[emailKey].status = updated.status;
        }
        recordModerationLogInState(state, {
          action: `dealer_${updated.status}`,
          entityType: 'dealer',
          entityId: updated.id,
          entityName: updated.shop_name,
          performedBy: auth.admin.email,
        });
        createNotificationInState(state, {
          recipientId: updated.id,
          recipientRole: 'dealer',
          type: 'moderation_update',
          title: `Shop Status Changed to ${updated.status}`,
          message: `Administrator updated your showroom status to ${updated.status}.`,
          dealerId: updated.id,
          relatedRecordId: updated.id,
          linkUrl: '/dealer',
        });
      }

      emit({ topic: 'dealers', action: 'updated', recordId: updated.id, dealerId: updated.id });
      return { dealer: updated, status: 200 as const };
    });

    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result.dealer.id)
    ) {
      const adminDb = createSupabaseAdminClient();
      if (adminDb) {
        let resolvedUserId: string | undefined;
        if (auth.admin && body?.status === 'approved') {
          const authLookup = await findSupabaseAuthUserByEmail(
            adminDb,
            result.dealer.email.toLowerCase()
          );
          if (authLookup.user) {
            const roles = await getSupabaseUserRoles(adminDb, authLookup.user.id);
            if (!roles.includes('admin')) {
              await adminDb
                .from('user_roles')
                .insert({ user_id: authLookup.user.id, role: 'dealer' });
              resolvedUserId = authLookup.user.id;
            }
          }
        }

        await adminDb
          .from('dealers')
          .update({
            shop_name: result.dealer.shop_name,
            owner_name: result.dealer.owner_name,
            phone: result.dealer.phone,
            whatsapp: result.dealer.whatsapp,
            address: result.dealer.address,
            city: result.dealer.city,
            state: result.dealer.state,
            pin_code: result.dealer.pin_code,
            logo_url: result.dealer.logo_url,
            banner_url: result.dealer.banner_url,
            map_lat: result.dealer.map_lat,
            map_lng: result.dealer.map_lng,
            working_hours: result.dealer.working_hours,
            delivery_available: result.dealer.delivery_available,
            pickup_available: result.dealer.pickup_available,
            home_delivery_radius_km: result.dealer.home_delivery_radius_km,
            preferences: result.dealer.preferences || {},
            ...(auth.admin && body?.status
              ? {
                  status: result.dealer.status,
                  ...(resolvedUserId ? { user_id: resolvedUserId } : {}),
                  ...(result.dealer.status === 'approved'
                    ? { approved_at: new Date().toISOString() }
                    : {}),
                }
              : {}),
          })
          .eq('id', result.dealer.id);
      }
    }

    return NextResponse.json({ dealer: result.dealer });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to update dealer';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = getPortalAuthContext(request);
    if (!auth.admin) {
      return unauthorizedResponse('Only Admins can remove dealer accounts.', 403);
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id')?.trim() || '';
    if (!id) {
      return NextResponse.json({ error: 'Dealer ID is required.' }, { status: 400 });
    }

    const result = mutateServerDb((state, emit) => {
      const idx = state.dealers.findIndex((d) => d.id === id);
      if (idx === -1) {
        return { error: 'Dealer not found', status: 404 as const };
      }
      const existing = state.dealers[idx];
      state.dealers.splice(idx, 1);
      // Remove only dealer listings, NEVER delete Admin master products
      state.products = state.products.filter((p) => p.dealer_id !== id || p.is_master);

      recordModerationLogInState(state, {
        action: 'dealer_deleted',
        entityType: 'dealer',
        entityId: existing.id,
        entityName: existing.shop_name,
        performedBy: auth.admin!.email,
      });

      emit({ topic: 'dealers', action: 'deleted', recordId: existing.id, dealerId: existing.id });
      emit({ topic: 'products', action: 'deleted', dealerId: existing.id });
      emit({ topic: 'moderation_logs', action: 'created', recordId: existing.id });
      return { deleted: true, status: 200 as const };
    });

    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return NextResponse.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to delete dealer';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
