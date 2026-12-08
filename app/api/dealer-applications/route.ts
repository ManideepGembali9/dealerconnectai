import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { getResolvedPortalAuth, unauthorizedResponse } from '@/lib/server-auth';
import {
  createNotificationInState,
  getServerDb,
  mutateServerDb,
  recordModerationLogInState,
} from '@/lib/server-db';
import { getAllowedAdminEmails } from '@/lib/session-token';
import type { Dealer, DealerApplication, DealerApplicationStatus } from '@/lib/types';
import { hashPassword } from '@/lib/password';
import {
  createSupabaseAdminClient,
  findSupabaseAuthUserByEmail,
  getSupabaseUserRoles,
} from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function escapeIlikeExact(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function cityOrFallback(city?: string | null) {
  return city?.trim() || 'Local Area';
}

function mapSupabaseDealerRowToApplication(row: Record<string, unknown>): DealerApplication | null {
  const prefs =
    row.preferences && typeof row.preferences === 'object'
      ? (row.preferences as Record<string, unknown>)
      : {};
  const statusRaw = typeof row.status === 'string' ? row.status : 'pending';
  const appId = typeof prefs.application_id === 'string' ? prefs.application_id : '';

  if (!appId && statusRaw !== 'pending' && statusRaw !== 'rejected') {
    return null;
  }

  const prefStatus = typeof prefs.application_status === 'string' ? prefs.application_status : null;
  const resolvedStatus = (
    prefStatus === 'pending' ||
    prefStatus === 'under_review' ||
    prefStatus === 'approved' ||
    prefStatus === 'rejected' ||
    prefStatus === 'more_info_required'
      ? prefStatus
      : statusRaw === 'approved'
        ? 'approved'
        : statusRaw === 'rejected'
          ? 'rejected'
          : 'pending'
  ) as DealerApplicationStatus;

  const images = Array.isArray(prefs.images)
    ? (prefs.images as string[])
    : typeof row.banner_url === 'string' && row.banner_url
      ? [row.banner_url]
      : [];

  return {
    id: appId || `APP-${String(row.id).slice(0, 8).toUpperCase()}`,
    customer_id:
      typeof prefs.customer_id === 'string'
        ? prefs.customer_id
        : typeof row.user_id === 'string'
          ? row.user_id
          : 'dealer-application',
    owner_name: String(row.owner_name || ''),
    phone: String(row.phone || ''),
    email: String(row.email || '').toLowerCase(),
    alt_phone: typeof prefs.alt_phone === 'string' ? prefs.alt_phone : null,
    shop_name: String(row.shop_name || ''),
    category_id:
      typeof prefs.category_id === 'string'
        ? prefs.category_id
        : typeof row.business_category_id === 'string'
          ? row.business_category_id
          : null,
    category_name: typeof prefs.category_name === 'string' ? prefs.category_name : null,
    description: typeof prefs.description === 'string' ? prefs.description : null,
    logo_url: typeof row.logo_url === 'string' ? row.logo_url : null,
    images,
    address: String(row.address || ''),
    village: typeof row.village === 'string' ? row.village : null,
    city: String(row.city || ''),
    district: typeof row.district === 'string' ? row.district : 'Konaseema',
    state: typeof row.state === 'string' ? row.state : 'Andhra Pradesh',
    pin_code: String(row.pin_code || ''),
    map_lat: typeof row.map_lat === 'number' ? row.map_lat : null,
    map_lng: typeof row.map_lng === 'number' ? row.map_lng : null,
    whatsapp: typeof row.whatsapp === 'string' ? row.whatsapp : null,
    opening_time: typeof prefs.opening_time === 'string' ? prefs.opening_time : '09:00 AM',
    closing_time: typeof prefs.closing_time === 'string' ? prefs.closing_time : '09:00 PM',
    delivery_available: row.delivery_available !== false,
    pickup_available: row.pickup_available !== false,
    home_delivery_radius_km: Number(row.home_delivery_radius_km) || 10,
    delivery_details: typeof prefs.delivery_details === 'string' ? prefs.delivery_details : null,
    gst_number: typeof row.gst_number === 'string' ? row.gst_number : null,
    business_reg_number:
      typeof prefs.business_reg_number === 'string' ? prefs.business_reg_number : null,
    id_proof_url: typeof prefs.id_proof_url === 'string' ? prefs.id_proof_url : null,
    shop_license_url: typeof prefs.shop_license_url === 'string' ? prefs.shop_license_url : null,
    status: resolvedStatus,
    admin_remarks: typeof prefs.admin_remarks === 'string' ? prefs.admin_remarks : null,
    rejection_reason: typeof prefs.rejection_reason === 'string' ? prefs.rejection_reason : null,
    reviewed_by: typeof prefs.reviewed_by === 'string' ? prefs.reviewed_by : null,
    reviewed_at: typeof prefs.reviewed_at === 'string' ? prefs.reviewed_at : null,
    dealer_id: String(row.id),
    dealer_password: null,
    created_at: String(row.created_at || new Date().toISOString()),
    updated_at:
      typeof prefs.updated_at === 'string'
        ? prefs.updated_at
        : String(row.approved_at || row.created_at || new Date().toISOString()),
  };
}

async function loadMergedDealerApplications(): Promise<DealerApplication[]> {
  const db = getServerDb();
  const byEmail = new Map<string, DealerApplication>();

  for (const app of db.dealerApplications) {
    byEmail.set(app.email.trim().toLowerCase(), { ...app, dealer_password: null });
  }

  const supabaseAdmin = createSupabaseAdminClient();
  if (supabaseAdmin) {
    const { data: rows } = await supabaseAdmin
      .from('dealers')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(300);

    if (Array.isArray(rows)) {
      for (const row of rows) {
        const mapped = mapSupabaseDealerRowToApplication(row as Record<string, unknown>);
        if (mapped) {
          byEmail.set(mapped.email, mapped);
        }
      }
    }
  }

  return Array.from(byEmail.values()).sort(
    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
  );
}

export async function GET(request: Request) {
  const auth = await getResolvedPortalAuth(request);
  const { searchParams } = new URL(request.url);
  const lookupEmail = searchParams.get('email')?.trim().toLowerCase() || '';

  if (lookupEmail && !auth.admin) {
    const apps = await loadMergedDealerApplications();
    const matched = apps.find((a) => a.email.toLowerCase() === lookupEmail);
    return NextResponse.json({
      applications: [],
      applicationStatus: matched
        ? {
            id: matched.id,
            shop_name: matched.shop_name,
            status: matched.status,
            rejection_reason: matched.rejection_reason ?? null,
          }
        : null,
    });
  }

  if (auth.admin) {
    const applications = await loadMergedDealerApplications();
    return NextResponse.json({ applications });
  }

  if (auth.customer) {
    const custId = auth.customer.sub;
    const custEmail = auth.customer.email.toLowerCase();
    const applications = await loadMergedDealerApplications();
    const mine = applications.filter(
      (a) =>
        (a.customer_id &&
          a.customer_id !== 'dealer-application' &&
          a.customer_id !== 'cust-default' &&
          a.customer_id === custId) ||
        a.email.toLowerCase() === custEmail
    );
    return NextResponse.json({ applications: mine });
  }

  return unauthorizedResponse('Authentication required', 401);
}

export async function POST(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    const body = await request.json();

    const shopName = typeof body?.shop_name === 'string' ? body.shop_name.trim() : '';
    const ownerName = typeof body?.owner_name === 'string' ? body.owner_name.trim() : '';
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const phone = typeof body?.phone === 'string' ? body.phone.trim() : '';
    const rawPassword = typeof body?.dealer_password === 'string' ? body.dealer_password.trim() : '';

    if (!shopName || !ownerName || !email || !phone) {
      return NextResponse.json(
        { error: 'Shop name, owner name, email, and phone are required.' },
        { status: 400 }
      );
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { error: 'Please enter a valid business email address.' },
        { status: 400 }
      );
    }

    if (getAllowedAdminEmails().includes(email)) {
      return NextResponse.json(
        { error: 'Administrator accounts cannot submit dealer applications.' },
        { status: 403 }
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();
    let existingAuthUserId: string | null = null;
    let existingRoles: string[] = [];
    let existingSupaDealer: Record<string, unknown> | null = null;

    if (supabaseAdmin) {
      const authLookup = await findSupabaseAuthUserByEmail(supabaseAdmin, email);
      if (authLookup.user) {
        existingAuthUserId = authLookup.user.id;
        existingRoles = await getSupabaseUserRoles(supabaseAdmin, authLookup.user.id);
        if (existingRoles.includes('admin')) {
          return NextResponse.json(
            { error: 'Administrator accounts cannot submit dealer applications.' },
            { status: 403 }
          );
        }
      }

      const { data: dealerRow } = await supabaseAdmin
        .from('dealers')
        .select('*')
        .ilike('email', escapeIlikeExact(email))
        .limit(1)
        .maybeSingle();

      if (dealerRow) {
        existingSupaDealer = dealerRow as Record<string, unknown>;
      }
    }

    // Existing Customer accounts reuse their existing Supabase Auth account & credentials
    // without blocking or creating a duplicate user; new non-customer applicants provide a password.
    const hasExistingAccount = Boolean(existingAuthUserId);
    if (!hasExistingAccount && (!rawPassword || rawPassword.length < 6)) {
      return NextResponse.json(
        { error: 'Please create a Dealer password of at least 6 characters.' },
        { status: 400 }
      );
    }

    // Duplicate dealer / duplicate application prevention against Supabase DB first
    if (existingSupaDealer && !auth.admin) {
      const supaStatus = String(existingSupaDealer.status || '').toLowerCase();
      const supaPrefs =
        existingSupaDealer.preferences && typeof existingSupaDealer.preferences === 'object'
          ? (existingSupaDealer.preferences as Record<string, unknown>)
          : {};
      const existingAppId =
        typeof supaPrefs.application_id === 'string' ? supaPrefs.application_id : 'existing';

      if (supaStatus === 'approved') {
        return NextResponse.json(
          {
            error:
              'An approved dealership is already registered with this email. Please sign in at the Dealer Portal.',
          },
          { status: 409 }
        );
      }
      if (supaStatus === 'pending') {
        const subStatus =
          supaPrefs.application_status === 'under_review' ? 'under review' : 'pending';
        return NextResponse.json(
          {
            error: `Application ${existingAppId} for this email is already ${subStatus} and awaiting Admin approval.`,
          },
          { status: 409 }
        );
      }
      if (supaStatus === 'suspended' || supaStatus === 'blocked') {
        return NextResponse.json(
          {
            error:
              'A dealership profile with this email is currently suspended or blocked. Contact Admin support.',
          },
          { status: 409 }
        );
      }
    }

    const nowIso = new Date().toISOString();
    const resolvedCustomerId =
      existingAuthUserId ||
      (auth.customer && auth.customer.email.toLowerCase() === email
        ? auth.customer.sub
        : 'dealer-application');
    const appId =
      (typeof body?.id === 'string' && body.id.trim()) ||
      `APP-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const serverPrecheck = mutateServerDb((state, emit) => {
      const existingApprovedDealer = state.dealers.find(
        (d) => d.email.toLowerCase() === email && d.status === 'approved'
      );
      if (existingApprovedDealer && !auth.admin) {
        return {
          error:
            'An approved dealership is already registered with this email. Please sign in at the Dealer Portal.',
          status: 409 as const,
        };
      }

      const existingIdx = state.dealerApplications.findIndex(
        (a) => a.id === appId || a.email.toLowerCase() === email
      );
      if (existingIdx >= 0 && !auth.admin) {
        const existingApp = state.dealerApplications[existingIdx];
        if (existingApp.status === 'pending' || existingApp.status === 'under_review') {
          return {
            error: `Application ${existingApp.id} for this email is already ${existingApp.status.replace('_', ' ')} and awaiting Admin approval.`,
            status: 409 as const,
          };
        }
        if (existingApp.status === 'approved') {
          return {
            error:
              'This email is already approved as a Dealer account. Please sign in at the Dealer Portal.',
            status: 409 as const,
          };
        }
      }

      const finalAppId = existingIdx >= 0 ? state.dealerApplications[existingIdx].id : appId;
      const existingDealerUuid =
        existingSupaDealer && typeof existingSupaDealer.id === 'string'
          ? existingSupaDealer.id
          : existingIdx >= 0 && state.dealerApplications[existingIdx].dealer_id
            ? state.dealerApplications[existingIdx].dealer_id!
            : crypto.randomUUID();

      const app: DealerApplication = {
        id: finalAppId,
        customer_id: resolvedCustomerId,
        owner_name: ownerName,
        phone,
        email,
        alt_phone: body?.alt_phone ?? null,
        shop_name: shopName,
        category_id: body?.category_id ?? null,
        category_name: body?.category_name ?? null,
        description: body?.description ?? null,
        logo_url: body?.logo_url ?? null,
        images: Array.isArray(body?.images) ? body.images : [],
        address: body?.address || '',
        village: body?.village ?? null,
        city: body?.city || 'Amalapuram',
        district: body?.district || 'Konaseema',
        state: body?.state || 'Andhra Pradesh',
        pin_code: body?.pin_code || '533201',
        map_lat: typeof body?.map_lat === 'number' ? body.map_lat : 16.5787,
        map_lng: typeof body?.map_lng === 'number' ? body.map_lng : 82.0061,
        whatsapp: body?.whatsapp ?? phone,
        opening_time: body?.opening_time || '09:00 AM',
        closing_time: body?.closing_time || '09:00 PM',
        delivery_available: body?.delivery_available !== false,
        pickup_available: body?.pickup_available !== false,
        home_delivery_radius_km: Number(body?.home_delivery_radius_km) || 10,
        delivery_details: body?.delivery_details ?? null,
        gst_number: body?.gst_number ?? null,
        business_reg_number: body?.business_reg_number ?? null,
        id_proof_url: body?.id_proof_url ?? null,
        shop_license_url: body?.shop_license_url ?? null,
        status: 'pending',
        admin_remarks: null,
        rejection_reason: null,
        reviewed_by: null,
        reviewed_at: null,
        dealer_id: existingDealerUuid,
        dealer_password: null,
        created_at:
          existingIdx >= 0 ? state.dealerApplications[existingIdx].created_at : nowIso,
        updated_at: nowIso,
      };

      if (existingIdx >= 0) {
        state.dealerApplications[existingIdx] = app;
      } else {
        state.dealerApplications = [app, ...state.dealerApplications];
      }

      // Only store local scrypt dealerCredentials for new non-Supabase-Auth applicants;
      // existing Customers always sign in with their existing Supabase Auth credentials.
      if (!hasExistingAccount && rawPassword.length >= 6) {
        state.dealerCredentials[email] = {
          dealerId: existingDealerUuid,
          email,
          password: hashPassword(rawPassword),
          status: 'pending',
        };
      }

      createNotificationInState(state, {
        recipientId: 'admin',
        recipientRole: 'admin',
        type: 'dealer_application',
        title: `New Shop Application: ${shopName}`,
        message: `${ownerName} (${cityOrFallback(app.city)}) applied for Dealer approval (${app.id}).`,
        relatedRecordId: app.id,
        linkUrl: '/admin?tab=02-dealers',
        dealerName: shopName,
      });

      emit({
        topic: 'dealer_applications',
        action: existingIdx >= 0 ? 'updated' : 'created',
        recordId: app.id,
        customerId: existingAuthUserId || undefined,
        customerEmail: email,
      });
      emit({
        topic: 'notifications',
        action: 'created',
        recordId: app.id,
        recipientRole: 'admin',
      });

      return { application: app, dealerUuid: existingDealerUuid };
    });

    if ('error' in serverPrecheck) {
      return NextResponse.json({ error: serverPrecheck.error }, { status: serverPrecheck.status });
    }

    const { application, dealerUuid } = serverPrecheck;

    // Persist pending application into existing `public.dealers` table WITHOUT granting `user_id` or `'dealer'` role yet
    if (supabaseAdmin) {
      const categoryUuid =
        typeof application.category_id === 'string' && UUID_PATTERN.test(application.category_id)
          ? application.category_id
          : null;

      const supaPayload = {
        id: dealerUuid,
        user_id: null,
        shop_name: application.shop_name,
        owner_name: application.owner_name,
        email: application.email,
        phone: application.phone,
        whatsapp: application.whatsapp ?? application.phone,
        address: application.address,
        village: application.village ?? null,
        city: application.city,
        district: application.district || 'Konaseema',
        state: application.state || 'Andhra Pradesh',
        pin_code: application.pin_code,
        gst_number: application.gst_number ?? null,
        logo_url: application.logo_url ?? null,
        banner_url: application.images?.[0] ?? null,
        map_lat: application.map_lat ?? 16.5787,
        map_lng: application.map_lng ?? 82.0061,
        working_hours: {
          mon_sat: `${application.opening_time || '09:00 AM'} - ${application.closing_time || '09:00 PM'}`,
          sun: '10:00 AM - 02:00 PM',
        },
        status: 'pending',
        approved_at: null,
        business_category_id: categoryUuid,
        delivery_available: application.delivery_available !== false,
        pickup_available: application.pickup_available !== false,
        home_delivery_radius_km: Number(application.home_delivery_radius_km) || 10,
        preferences: {
          application_id: application.id,
          application_status: 'pending',
          customer_id: resolvedCustomerId,
          alt_phone: application.alt_phone ?? null,
          category_id: application.category_id ?? null,
          category_name: application.category_name ?? null,
          description: application.description ?? null,
          opening_time: application.opening_time ?? '09:00 AM',
          closing_time: application.closing_time ?? '09:00 PM',
          delivery_details: application.delivery_details ?? null,
          images: application.images ?? [],
          rejection_reason: null,
          admin_remarks: null,
          reviewed_by: null,
          reviewed_at: null,
          updated_at: nowIso,
        },
      };

      const dbRes = existingSupaDealer
        ? await supabaseAdmin
            .from('dealers')
            .update(supaPayload)
            .eq('id', String(existingSupaDealer.id))
        : await supabaseAdmin.from('dealers').insert(supaPayload);

      if (dbRes.error) {
        mutateServerDb((state) => {
          state.dealerApplications = state.dealerApplications.filter((a) => a.id !== application.id);
          if (!hasExistingAccount) {
            delete state.dealerCredentials[email];
          }
        });
        return NextResponse.json(
          { error: dbRes.error.message || 'Unable to save pending dealer application.' },
          { status: dbRes.error.code === '23505' ? 409 : 500 }
        );
      }
    }

    return NextResponse.json({ application }, { status: 201 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to submit application';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    if (!auth.admin) {
      return unauthorizedResponse(
        'Only Admins can review, approve, or reject dealer applications.',
        403
      );
    }

    const body = await request.json();
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    const action = typeof body?.action === 'string' ? body.action.trim() : '';
    if (!id || !action) {
      return NextResponse.json(
        { error: 'Application ID and action are required.' },
        { status: 400 }
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();
    const mergedApps = await loadMergedDealerApplications();
    const matchedApp = mergedApps.find((a) => a.id === id || a.dealer_id === id) || null;
    if (!matchedApp) {
      return NextResponse.json({ error: 'Dealer application not found' }, { status: 404 });
    }

    const emailKey = matchedApp.email.trim().toLowerCase();
    const nowIso = new Date().toISOString();
    const dealerUuid =
      matchedApp.dealer_id && UUID_PATTERN.test(matchedApp.dealer_id)
        ? matchedApp.dealer_id
        : crypto.randomUUID();

    if (action === 'approve') {
      const remarks =
        typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim() : null;

      let existingAuthUserId: string | null = null;
      if (supabaseAdmin) {
        const authLookup = await findSupabaseAuthUserByEmail(supabaseAdmin, emailKey, [
          matchedApp.customer_id,
        ]);
        if (authLookup.error) {
          return NextResponse.json({ error: authLookup.error }, { status: 500 });
        }
        if (authLookup.user) {
          const roles = await getSupabaseUserRoles(supabaseAdmin, authLookup.user.id);
          if (roles.includes('admin')) {
            return NextResponse.json(
              { error: 'Administrator accounts cannot be granted the Dealer role.' },
              { status: 403 }
            );
          }

          // Grant 'dealer' role strictly on Admin approval while preserving 'customer' role
          const { error: roleInsertErr } = await supabaseAdmin
            .from('user_roles')
            .insert({ user_id: authLookup.user.id, role: 'dealer' });

          if (roleInsertErr && roleInsertErr.code !== '23505') {
            return NextResponse.json(
              { error: roleInsertErr.message || 'Failed to grant Dealer role in database.' },
              { status: 500 }
            );
          }
          existingAuthUserId = authLookup.user.id;
        }

        // Activate existing pending `public.dealers` profile (avoiding duplicates by email)
        const { data: existingSupaDealer } = await supabaseAdmin
          .from('dealers')
          .select('id, preferences')
          .ilike('email', escapeIlikeExact(emailKey))
          .limit(1)
          .maybeSingle();

        const targetSupaId = existingSupaDealer?.id || dealerUuid;
        const prevPrefs =
          existingSupaDealer?.preferences && typeof existingSupaDealer.preferences === 'object'
            ? (existingSupaDealer.preferences as Record<string, unknown>)
            : {};

        const nextPrefs = {
          ...prevPrefs,
          application_id: matchedApp.id,
          application_status: 'approved',
          customer_id: existingAuthUserId || matchedApp.customer_id,
          admin_remarks: remarks,
          rejection_reason: null,
          reviewed_by: auth.admin.email,
          reviewed_at: nowIso,
          updated_at: nowIso,
        };

        const activatePayload = {
          id: targetSupaId,
          user_id: existingAuthUserId,
          shop_name: matchedApp.shop_name,
          owner_name: matchedApp.owner_name,
          email: emailKey,
          phone: matchedApp.phone,
          whatsapp: matchedApp.whatsapp ?? matchedApp.phone,
          address: matchedApp.address,
          village: matchedApp.village ?? null,
          city: matchedApp.city,
          district: matchedApp.district || 'Konaseema',
          state: matchedApp.state || 'Andhra Pradesh',
          pin_code: matchedApp.pin_code,
          gst_number: matchedApp.gst_number ?? null,
          logo_url: matchedApp.logo_url ?? null,
          banner_url: matchedApp.images?.[0] ?? null,
          map_lat: matchedApp.map_lat ?? 16.5787,
          map_lng: matchedApp.map_lng ?? 82.0061,
          working_hours: {
            mon_sat: `${matchedApp.opening_time || '09:00 AM'} - ${matchedApp.closing_time || '09:00 PM'}`,
            sun: '10:00 AM - 02:00 PM',
          },
          status: 'approved',
          approved_at: nowIso,
          business_category_id:
            typeof matchedApp.category_id === 'string' && UUID_PATTERN.test(matchedApp.category_id)
              ? matchedApp.category_id
              : null,
          delivery_available: matchedApp.delivery_available !== false,
          pickup_available: matchedApp.pickup_available !== false,
          home_delivery_radius_km: Number(matchedApp.home_delivery_radius_km) || 10,
          preferences: nextPrefs,
        };

        const supaRes = existingSupaDealer
          ? await supabaseAdmin.from('dealers').update(activatePayload).eq('id', targetSupaId)
          : await supabaseAdmin.from('dealers').insert(activatePayload);

        if (supaRes.error) {
          return NextResponse.json(
            { error: supaRes.error.message || 'Unable to activate dealer profile in database.' },
            { status: 500 }
          );
        }
      }

      const result = mutateServerDb((state, emit) => {
        const finalDealerId =
          state.dealers.find((d) => d.email.toLowerCase() === emailKey)?.id || dealerUuid;

        const newDealer: Dealer = {
          id: finalDealerId,
          shop_name: matchedApp.shop_name,
          description: matchedApp.description ?? null,
          owner_name: matchedApp.owner_name,
          email: emailKey,
          phone: matchedApp.phone,
          whatsapp: matchedApp.whatsapp ?? matchedApp.phone,
          address: matchedApp.address,
          village: matchedApp.village ?? null,
          city: matchedApp.city,
          district: matchedApp.district || 'Konaseema',
          state: matchedApp.state || 'Andhra Pradesh',
          pin_code: matchedApp.pin_code,
          gst_number: matchedApp.gst_number ?? null,
          logo_url: matchedApp.logo_url ?? null,
          banner_url: matchedApp.images?.[0] ?? null,
          map_lat: matchedApp.map_lat ?? 16.5787,
          map_lng: matchedApp.map_lng ?? 82.0061,
          working_hours: {
            mon_sat: `${matchedApp.opening_time || '09:00 AM'} - ${matchedApp.closing_time || '09:00 PM'}`,
            sun: '10:00 AM - 02:00 PM',
          },
          rating: 0,
          rating_count: 0,
          status: 'approved',
          auth_user_id: existingAuthUserId || matchedApp.customer_id || `user-${finalDealerId}`,
          business_category_id: matchedApp.category_id ?? null,
          delivery_available: matchedApp.delivery_available ?? true,
          pickup_available: matchedApp.pickup_available ?? true,
          home_delivery_radius_km: matchedApp.home_delivery_radius_km ?? 10,
          product_count: 0,
          view_count: 0,
          created_at: matchedApp.created_at,
          updated_at: nowIso,
          approved_at: nowIso,
        };

        const dIdx = state.dealers.findIndex(
          (d) => d.id === finalDealerId || d.email.toLowerCase() === emailKey
        );
        if (dIdx >= 0) {
          state.dealers[dIdx] = { ...state.dealers[dIdx], ...newDealer, id: finalDealerId };
        } else {
          state.dealers = [newDealer, ...state.dealers];
        }

        const existingCred = state.dealerCredentials[emailKey];
        if (existingCred) {
          state.dealerCredentials[emailKey] = {
            ...existingCred,
            dealerId: finalDealerId,
            status: 'approved',
          };
        }

        const updatedApp: DealerApplication = {
          ...matchedApp,
          customer_id: existingAuthUserId || matchedApp.customer_id,
          status: 'approved',
          dealer_id: finalDealerId,
          admin_remarks: remarks,
          rejection_reason: null,
          reviewed_by: auth.admin!.email,
          reviewed_at: nowIso,
          updated_at: nowIso,
        };

        const idx = state.dealerApplications.findIndex(
          (a) => a.id === matchedApp.id || a.email.toLowerCase() === emailKey
        );
        if (idx >= 0) {
          state.dealerApplications[idx] = updatedApp;
        } else {
          state.dealerApplications = [updatedApp, ...state.dealerApplications];
        }

        recordModerationLogInState(state, {
          action: 'dealer_application_approved',
          entityType: 'dealer',
          entityId: newDealer.id,
          entityName: newDealer.shop_name,
          performedBy: auth.admin!.email,
          details: { applicationId: matchedApp.id },
        });

        const customerRecipient = existingAuthUserId || matchedApp.customer_id;
        const hasLinkedCustomer = Boolean(
          customerRecipient &&
            customerRecipient !== 'dealer-application' &&
            customerRecipient !== 'cust-default'
        );
        if (hasLinkedCustomer) {
          createNotificationInState(state, {
            recipientId: customerRecipient,
            recipientRole: 'customer',
            type: 'dealer_application',
            title: `Shop Approved! Welcome ${matchedApp.shop_name}`,
            message:
              'Your dealer application has been approved. Sign in to the Dealer Portal using your existing account credentials.',
            dealerId: newDealer.id,
            relatedRecordId: matchedApp.id,
            linkUrl: '/dealer/login',
            dealerName: newDealer.shop_name,
          });
        }

        createNotificationInState(state, {
          recipientId: newDealer.id,
          recipientRole: 'dealer',
          type: 'dealer_application',
          title: `Showroom Activated: ${newDealer.shop_name}`,
          message: 'You can now manage inventory, pricing, and respond to customer enquiries.',
          dealerId: newDealer.id,
          relatedRecordId: matchedApp.id,
          linkUrl: '/dealer',
        });

        emit({
          topic: 'dealer_applications',
          action: 'status_changed',
          recordId: matchedApp.id,
          customerId: hasLinkedCustomer ? customerRecipient : undefined,
          customerEmail: emailKey,
          dealerId: newDealer.id,
        });
        emit({ topic: 'dealers', action: 'created', recordId: newDealer.id, dealerId: newDealer.id });
        emit({ topic: 'moderation_logs', action: 'created', recordId: newDealer.id });
        if (hasLinkedCustomer) {
          emit({
            topic: 'notifications',
            action: 'created',
            recordId: matchedApp.id,
            customerId: customerRecipient,
            customerEmail: emailKey,
            recipientRole: 'customer',
          });
        }

        return { application: updatedApp, dealer: newDealer };
      });

      return NextResponse.json(result);
    }

    if (action === 'reject' || action === 'under_review') {
      const reason =
        typeof body?.reason === 'string' && body.reason.trim()
          ? body.reason.trim()
          : action === 'reject'
            ? 'Application does not meet dealer requirements.'
            : 'Application documents are currently under verification.';
      const nextStatus: DealerApplicationStatus =
        action === 'reject' ? 'rejected' : 'under_review';
      const nextDealerStatus: Dealer['status'] = action === 'reject' ? 'rejected' : 'pending';

      if (supabaseAdmin) {
        const { data: existingSupaDealer } = await supabaseAdmin
          .from('dealers')
          .select('id, preferences')
          .ilike('email', escapeIlikeExact(emailKey))
          .limit(1)
          .maybeSingle();

        if (existingSupaDealer) {
          const prevPrefs =
            existingSupaDealer.preferences && typeof existingSupaDealer.preferences === 'object'
              ? (existingSupaDealer.preferences as Record<string, unknown>)
              : {};

          const { error: supaUpdateErr } = await supabaseAdmin
            .from('dealers')
            .update({
              status: nextDealerStatus,
              user_id: null,
              approved_at: null,
              preferences: {
                ...prevPrefs,
                application_id: matchedApp.id,
                application_status: nextStatus,
                rejection_reason: action === 'reject' ? reason : null,
                reviewed_by: auth.admin.email,
                reviewed_at: nowIso,
                updated_at: nowIso,
              },
            })
            .eq('id', existingSupaDealer.id);

          if (supaUpdateErr) {
            return NextResponse.json(
              { error: supaUpdateErr.message || 'Unable to update application status in database.' },
              { status: 500 }
            );
          }
        }
      }

      const result = mutateServerDb((state, emit) => {
        const updatedApp: DealerApplication = {
          ...matchedApp,
          status: nextStatus,
          rejection_reason: action === 'reject' ? reason : null,
          reviewed_by: auth.admin!.email,
          reviewed_at: nowIso,
          updated_at: nowIso,
        };

        const idx = state.dealerApplications.findIndex(
          (a) => a.id === matchedApp.id || a.email.toLowerCase() === emailKey
        );
        if (idx >= 0) {
          state.dealerApplications[idx] = updatedApp;
        } else {
          state.dealerApplications = [updatedApp, ...state.dealerApplications];
        }

        // Remove any unapproved dealer entry if rejected; preserve existing non-customer credential status as rejected
        if (action === 'reject') {
          state.dealers = state.dealers.filter((d) => d.email.toLowerCase() !== emailKey);
        }
        if (state.dealerCredentials[emailKey]) {
          state.dealerCredentials[emailKey].status =
            nextStatus === 'rejected' ? 'rejected' : 'pending';
        }

        recordModerationLogInState(state, {
          action: `dealer_application_${nextStatus}`,
          entityType: 'dealer',
          entityId: matchedApp.id,
          entityName: matchedApp.shop_name,
          performedBy: auth.admin!.email,
          reason,
        });

        const hasLinkedCustomer = Boolean(
          matchedApp.customer_id &&
            matchedApp.customer_id !== 'dealer-application' &&
            matchedApp.customer_id !== 'cust-default'
        );
        if (hasLinkedCustomer) {
          createNotificationInState(state, {
            recipientId: matchedApp.customer_id,
            recipientRole: 'customer',
            type: 'dealer_application',
            title:
              nextStatus === 'rejected'
                ? `Application Not Approved (${matchedApp.id})`
                : `Application Under Review (${matchedApp.id})`,
            message:
              reason || `Admin updated application status to ${nextStatus.replace('_', ' ')}.`,
            relatedRecordId: matchedApp.id,
            linkUrl: '/dealer/register',
            dealerName: matchedApp.shop_name,
          });
          emit({
            topic: 'notifications',
            action: 'created',
            recordId: matchedApp.id,
            customerId: matchedApp.customer_id,
            customerEmail: emailKey,
            recipientRole: 'customer',
          });
        }

        emit({
          topic: 'dealer_applications',
          action: 'status_changed',
          recordId: matchedApp.id,
          customerId: hasLinkedCustomer ? matchedApp.customer_id : undefined,
          customerEmail: emailKey,
        });
        emit({ topic: 'moderation_logs', action: 'created', recordId: matchedApp.id });
        return { application: updatedApp };
      });

      return NextResponse.json(result);
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to process dealer application';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
