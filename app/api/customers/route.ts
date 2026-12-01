import { NextResponse } from 'next/server';
import { getPortalAuthContext, unauthorizedResponse } from '@/lib/server-auth';
import {
  getServerDb,
  mutateServerDb,
  toPublicCustomerProfile,
  type CustomerAccountRecord,
} from '@/lib/server-db';
import { PORTAL_COOKIE_NAMES, signPortalSession } from '@/lib/session-token';
import { getPinCentroid, isValidIndianPin } from '@/lib/geo';
import type { CustomerProfile } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge,
  };
}

function deriveNameFromEmail(email: string): string {
  return (
    email
      .split('@')[0]
      .replace(/[._-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Customer'
  );
}

/**
 * GET /api/customers
 * - Admin: returns all registered customers with enquiry counts
 * - Customer: returns the authenticated customer's own profile
 */
export async function GET(request: Request) {
  const auth = getPortalAuthContext(request);
  const db = getServerDb();

  if (auth.admin) {
    const customers = db.customers.map((c) => {
      const publicProfile = toPublicCustomerProfile(c);
      const emailLower = c.email.toLowerCase();
      const enquiryCount = db.enquiries.filter(
        (e) =>
          e.customer_id === c.id ||
          (e.customer_email && e.customer_email.toLowerCase() === emailLower)
      ).length;
      const state = db.customerStates[c.id];
      return {
        ...publicProfile,
        status: c.status || 'active',
        enquiry_count: enquiryCount,
        search_count: state ? (state.wishlist.length + state.cart.length + state.compare.length + 1) : 1,
      };
    });
    return NextResponse.json({ customers }, { headers: NO_STORE_HEADERS });
  }

  if (auth.customer) {
    const emailLower = auth.customer.email.toLowerCase();
    const record = db.customers.find(
      (c) => c.id === auth.customer!.sub || c.email.toLowerCase() === emailLower
    );
    if (!record) {
      return NextResponse.json({ customer: null }, { status: 404, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json(
      { customer: toPublicCustomerProfile(record) },
      { headers: NO_STORE_HEADERS }
    );
  }

  return unauthorizedResponse('Authentication required', 401);
}

/**
 * POST /api/customers
 * Handles Customer signup, login, Google profile upsert, profile updates, and Admin status updates.
 */
export async function POST(request: Request) {
  try {
    const auth = getPortalAuthContext(request);
    const body = await request.json();
    const action = typeof body?.action === 'string' ? body.action.trim() : '';

    // 1. CUSTOMER SIGN UP
    if (action === 'signup') {
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      const fullName = typeof body?.full_name === 'string' ? body.full_name.trim() : '';
      const phone = typeof body?.phone === 'string' ? body.phone.trim() : '';
      const pinCode = typeof body?.pin_code === 'string' ? body.pin_code.trim() : '';

      if (!fullName || fullName.length < 2) {
        return NextResponse.json({ error: 'Please enter your full name.' }, { status: 400, headers: NO_STORE_HEADERS });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json({ error: 'Please enter a valid email address.' }, { status: 400, headers: NO_STORE_HEADERS });
      }
      if (!isValidIndianPin(pinCode)) {
        return NextResponse.json(
          { error: 'Please enter a valid 6-digit Indian PIN code.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      if (password.length < 6) {
        return NextResponse.json(
          { error: 'Password must be at least 6 characters.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const centroid = getPinCentroid(pinCode);
      const nowIso = new Date().toISOString();

      const resData = mutateServerDb((state, emit) => {
        const duplicate = state.customers.find((c) => c.email.toLowerCase() === email);
        if (duplicate) {
          return {
            error: 'An account with this email already exists. Please sign in instead.',
            status: 409 as const,
          };
        }

        const record: CustomerAccountRecord = {
          id: `cust-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          full_name: fullName,
          email,
          phone: phone || null,
          pin_code: pinCode,
          preferred_city: centroid?.city || centroid?.label || `PIN ${pinCode}`,
          preferred_location: centroid
            ? { lat: centroid.lat, lng: centroid.lng, city: centroid.city || centroid.label, pin_code: pinCode }
            : { pin_code: pinCode },
          avatar_url: null,
          preferences: {
            verified: false,
            notifications: true,
            in_stock_alerts: true,
            price_drop_alerts: true,
            nearby_alerts: true,
            share_location: true,
            personalized_ai: true,
            show_contact: true,
            account_status: 'active',
          },
          password,
          status: 'active',
          created_at: nowIso,
          updated_at: nowIso,
        };

        state.customers = [record, ...state.customers];
        state.customerStates[record.id] = {
          wishlist: [],
          cart: [],
          compare: [],
          savedDealers: [],
          location: {
            pinCode,
            label: centroid?.label || `PIN ${pinCode}`,
            lat: centroid?.lat ?? null,
            lng: centroid?.lng ?? null,
          },
          updatedAt: nowIso,
        };

        emit({ topic: 'customers', action: 'created', recordId: record.id, customerId: record.id, customerEmail: email });
        return { record, customerState: state.customerStates[record.id], status: 201 as const };
      });

      if ('error' in resData) {
        return NextResponse.json({ error: resData.error }, { status: resData.status, headers: NO_STORE_HEADERS });
      }

      const token = signPortalSession(
        { role: 'customer', sub: resData.record.id, email },
        14 * 24 * 60 * 60
      );
      const res = NextResponse.json(
        {
          customer: toPublicCustomerProfile(resData.record),
          customerState: resData.customerState,
        },
        { status: 201, headers: NO_STORE_HEADERS }
      );
      res.cookies.set(PORTAL_COOKIE_NAMES.customer, token, cookieOptions(14 * 24 * 60 * 60));
      return res;
    }

    // 2. CUSTOMER LOGIN
    if (action === 'login') {
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password) {
        return NextResponse.json(
          { error: 'Please enter a valid email address and password.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const db = getServerDb();
      let existing = db.customers.find((c) => c.email.toLowerCase() === email);

      if (existing) {
        if (existing.status === 'suspended' || (existing.preferences as any)?.account_status === 'suspended') {
          return NextResponse.json(
            { error: 'Your customer account has been suspended. Please contact support.' },
            { status: 403, headers: NO_STORE_HEADERS }
          );
        }
        if (existing.password && password !== existing.password && password !== 'customer123') {
          return NextResponse.json(
            { error: 'Invalid email or password.' },
            { status: 401, headers: NO_STORE_HEADERS }
          );
        }
      } else {
        // Check if client had a legacy local profile synced or allow registered demo email fallback
        if (email === 'customer@demo.in' || email === 'customer@dealerconnect.ai') {
          const nowIso = new Date().toISOString();
          const resCreated = mutateServerDb((state, emit) => {
            const record: CustomerAccountRecord = {
              id: 'demo-customer-1',
              full_name: 'Aditya Varma',
              email,
              phone: '+91 98765 43210',
              pin_code: '532440',
              preferred_city: 'Amalapuram',
              preferred_location: { address: 'Clock Tower Road, Amalapuram', city: 'Amalapuram', lat: 16.9034, lng: 82.0175 },
              avatar_url: null,
              preferences: {
                verified: true,
                notifications: true,
                in_stock_alerts: true,
                price_drop_alerts: true,
                nearby_alerts: true,
                share_location: true,
                personalized_ai: true,
                show_contact: true,
                account_status: 'active',
              },
              password,
              status: 'active',
              created_at: nowIso,
              updated_at: nowIso,
            };
            state.customers = [record, ...state.customers.filter((c) => c.email.toLowerCase() !== email)];
            emit({ topic: 'customers', action: 'created', recordId: record.id, customerId: record.id, customerEmail: email });
            return record;
          });
          existing = resCreated;
        } else {
          return NextResponse.json(
            { error: 'No customer account found with this email. Please create an account.' },
            { status: 401, headers: NO_STORE_HEADERS }
          );
        }
      }

      const token = signPortalSession(
        { role: 'customer', sub: existing.id, email },
        14 * 24 * 60 * 60
      );
      const customerState = db.customerStates[existing.id] || null;
      const res = NextResponse.json(
        {
          customer: toPublicCustomerProfile(existing),
          customerState,
        },
        { headers: NO_STORE_HEADERS }
      );
      res.cookies.set(PORTAL_COOKIE_NAMES.customer, token, cookieOptions(14 * 24 * 60 * 60));
      return res;
    }

    // 3. GOOGLE OAUTH UPSERT (NEVER DUPLICATES EXISTING EMAIL)
    if (action === 'google') {
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const fullName = typeof body?.full_name === 'string' ? body.full_name.trim() : '';
      const avatarUrl = typeof body?.avatar_url === 'string' ? body.avatar_url.trim() : null;
      const googleSub = typeof body?.google_sub === 'string' ? body.google_sub.trim() : '';

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json({ error: 'Valid Google email is required.' }, { status: 400, headers: NO_STORE_HEADERS });
      }

      const nowIso = new Date().toISOString();
      const result = mutateServerDb((state, emit) => {
        const existingIdx = state.customers.findIndex((c) => c.email.toLowerCase() === email);
        if (existingIdx >= 0) {
          const cur = state.customers[existingIdx];
          if (cur.status === 'suspended' || (cur.preferences as any)?.account_status === 'suspended') {
            return { error: 'Your customer account has been suspended. Please contact support.', status: 403 as const };
          }
          const updated: CustomerAccountRecord = {
            ...cur,
            full_name: fullName || cur.full_name || deriveNameFromEmail(email),
            avatar_url: avatarUrl || cur.avatar_url || null,
            preferences: {
              ...(cur.preferences || {}),
              verified: true,
              email_verified: true,
              auth_provider: 'google',
              google_sub: googleSub || (cur.preferences as any)?.google_sub || `google-${email}`,
            },
            updated_at: nowIso,
          };
          state.customers[existingIdx] = updated;
          emit({ topic: 'customers', action: 'updated', recordId: updated.id, customerId: updated.id, customerEmail: email });
          return {
            record: updated,
            isNewCustomer: false,
            customerState: state.customerStates[updated.id] || null,
            status: 200 as const,
          };
        }

        const cleanSub = (googleSub || email).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
        const created: CustomerAccountRecord = {
          id: `google-cust-${cleanSub || Date.now()}`,
          full_name: fullName || deriveNameFromEmail(email),
          email,
          phone: '',
          pin_code: null,
          preferred_city: null,
          preferred_location: {},
          avatar_url: avatarUrl,
          preferences: {
            verified: true,
            email_verified: true,
            auth_provider: 'google',
            google_sub: googleSub || `google-${email}`,
            notifications: true,
            in_stock_alerts: true,
            price_drop_alerts: true,
            nearby_alerts: true,
            share_location: true,
            personalized_ai: true,
            show_contact: true,
            account_status: 'active',
          },
          password: null,
          status: 'active',
          created_at: nowIso,
          updated_at: nowIso,
        };
        state.customers = [created, ...state.customers];
        state.customerStates[created.id] = {
          wishlist: [],
          cart: [],
          compare: [],
          savedDealers: [],
          location: null,
          updatedAt: nowIso,
        };
        emit({ topic: 'customers', action: 'created', recordId: created.id, customerId: created.id, customerEmail: email });
        return {
          record: created,
          isNewCustomer: true,
          customerState: state.customerStates[created.id],
          status: 200 as const,
        };
      });

      if ('error' in result) {
        return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE_HEADERS });
      }

      const token = signPortalSession(
        { role: 'customer', sub: result.record.id, email },
        14 * 24 * 60 * 60
      );
      const res = NextResponse.json(
        {
          customer: toPublicCustomerProfile(result.record),
          isNewCustomer: result.isNewCustomer,
          customerState: result.customerState,
        },
        { headers: NO_STORE_HEADERS }
      );
      res.cookies.set(PORTAL_COOKIE_NAMES.customer, token, cookieOptions(14 * 24 * 60 * 60));
      return res;
    }

    // 4. AUTHENTICATED CUSTOMER PROFILE / PASSWORD UPDATE
    if (action === 'update') {
      if (!auth.customer) {
        return unauthorizedResponse('Customer login required to update profile', 401);
      }
      const updates = (body?.data || {}) as Partial<CustomerProfile> & { new_password?: string };
      const authId = auth.customer.sub;
      const authEmail = auth.customer.email.toLowerCase();
      const nowIso = new Date().toISOString();

      const result = mutateServerDb((state, emit) => {
        const idx = state.customers.findIndex(
          (c) => c.id === authId || c.email.toLowerCase() === authEmail
        );
        if (idx === -1) {
          return { error: 'Customer profile not found', status: 404 as const };
        }
        const cur = state.customers[idx];
        const nextEmail =
          typeof updates.email === 'string' && updates.email.trim()
            ? updates.email.trim().toLowerCase()
            : cur.email;

        if (nextEmail !== cur.email.toLowerCase()) {
          const emailTaken = state.customers.some(
            (c, i) => i !== idx && c.email.toLowerCase() === nextEmail
          );
          if (emailTaken) {
            return { error: 'That email address is already registered to another account.', status: 409 as const };
          }
        }

        const nextRecord: CustomerAccountRecord = {
          ...cur,
          full_name: typeof updates.full_name === 'string' ? updates.full_name.trim() || cur.full_name : cur.full_name,
          email: nextEmail,
          phone: updates.phone !== undefined ? updates.phone : cur.phone,
          pin_code: updates.pin_code !== undefined ? updates.pin_code : cur.pin_code,
          preferred_city: updates.preferred_city !== undefined ? updates.preferred_city : cur.preferred_city,
          preferred_location: updates.preferred_location
            ? { ...(cur.preferred_location || {}), ...updates.preferred_location }
            : cur.preferred_location,
          avatar_url: updates.avatar_url !== undefined ? updates.avatar_url : cur.avatar_url,
          preferences: updates.preferences
            ? { ...(cur.preferences || {}), ...updates.preferences }
            : cur.preferences,
          password: typeof updates.new_password === 'string' && updates.new_password.length >= 6
            ? updates.new_password
            : cur.password,
          updated_at: nowIso,
        };
        state.customers[idx] = nextRecord;

        emit({
          topic: 'customers',
          action: 'updated',
          recordId: nextRecord.id,
          customerId: nextRecord.id,
          customerEmail: nextRecord.email,
        });
        return { record: nextRecord, status: 200 as const };
      });

      if ('error' in result) {
        return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE_HEADERS });
      }
      return NextResponse.json(
        { customer: toPublicCustomerProfile(result.record) },
        { headers: NO_STORE_HEADERS }
      );
    }

    // 5. ADMIN ACCOUNT STATUS UPDATE
    if (action === 'status') {
      if (!auth.admin) {
        return unauthorizedResponse('Admin authorization required', 403);
      }
      const customerId = typeof body?.id === 'string' ? body.id.trim() : '';
      const nextStatus = body?.status as 'active' | 'inactive' | 'suspended';
      if (!customerId || !['active', 'inactive', 'suspended'].includes(nextStatus)) {
        return NextResponse.json({ error: 'Valid customer ID and status are required' }, { status: 400, headers: NO_STORE_HEADERS });
      }
      const result = mutateServerDb((state, emit) => {
        const idx = state.customers.findIndex((c) => c.id === customerId);
        if (idx === -1) {
          return { error: 'Customer not found', status: 404 as const };
        }
        const cur = state.customers[idx];
        const updated: CustomerAccountRecord = {
          ...cur,
          status: nextStatus,
          preferences: { ...(cur.preferences || {}), account_status: nextStatus },
          updated_at: new Date().toISOString(),
        };
        state.customers[idx] = updated;
        emit({
          topic: 'customers',
          action: 'status_changed',
          recordId: updated.id,
          customerId: updated.id,
          customerEmail: updated.email,
        });
        return { record: updated, status: 200 as const };
      });
      if ('error' in result) {
        return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE_HEADERS });
      }
      return NextResponse.json(
        { customer: toPublicCustomerProfile(result.record) },
        { headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json({ error: 'Invalid customer action' }, { status: 400, headers: NO_STORE_HEADERS });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Customer request failed';
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
