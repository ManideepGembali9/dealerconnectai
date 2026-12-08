import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { hashPassword } from '@/lib/password';
import { getAllowedAdminEmails } from '@/lib/session-token';
import { getServerDb, mutateServerDb } from '@/lib/server-db';

export type RecoveryPortalRole = 'customer' | 'dealer';

export type VerifiedRecoveryAccount =
  | {
      configured: true;
      eligible: true;
      portal: 'customer';
      email: string;
      userId: string;
      authUserId: string;
    }
  | {
      configured: true;
      eligible: true;
      portal: 'dealer';
      email: string;
      userId: string;
      authUserId: string | null;
      dealerId: string | null;
      ownerName: string;
      shopName: string;
      dealerStatus: string;
    }
  | {
      configured: boolean;
      eligible: false;
      reason: 'admin_not_configured' | 'admin_blocked' | 'role_mismatch' | 'not_found' | 'db_error';
      error?: string;
    };

function escapeIlikeExact(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSupabaseAdminConfigured(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return Boolean(url && serviceKey);
}

export function createSupabaseAdminClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) {
    return null;
  }

  return createClient(url, serviceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

export async function getSupabaseUserRoles(
  supabaseAdmin: SupabaseClient,
  userId: string
): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from('user_roles')
    .select('role')
    .eq('user_id', userId);
  if (error || !data) return [];
  return Array.from(new Set(data.map((r) => String(r.role).toLowerCase())));
}

export async function verifySupabaseUserPasswordStateless(
  email: string,
  password: string
): Promise<{ ok: boolean; user: User | null; error?: string }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY?.trim();
  if (!url || !anonKey) {
    return { ok: false, user: null, error: 'Supabase Auth is not configured.' };
  }

  const statelessClient = createClient(url, anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  const { data, error } = await statelessClient.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });

  if (error || !data?.user) {
    return { ok: false, user: null, error: error?.message || 'Invalid account credentials.' };
  }

  return { ok: true, user: data.user };
}

export async function findSupabaseAuthUserByEmail(
  supabaseAdmin: SupabaseClient,
  email: string,
  hintedUserIds: Array<string | null | undefined> = []
): Promise<{ user: User | null; error?: string }> {
  const cleanEmail = email.trim().toLowerCase();

  for (const candidateId of hintedUserIds) {
    if (!candidateId || !UUID_PATTERN.test(candidateId)) continue;
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(candidateId);
    if (!error && data?.user && (data.user.email || '').trim().toLowerCase() === cleanEmail) {
      return { user: data.user };
    }
  }

  let page = 1;
  const perPage = 200;
  while (page <= 25) {
    const { data: listData, error } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage,
    });
    if (error) {
      return { user: null, error: error.message || 'Unable to query authentication directory.' };
    }
    const users = listData?.users || [];
    const matched = users.find((u) => (u.email || '').trim().toLowerCase() === cleanEmail);
    if (matched) {
      return { user: matched };
    }
    if (users.length < perPage) break;
    page += 1;
  }

  return { user: null };
}

/**
 * Resolves and strictly validates a recovery account against the database role system.
 * - Admin emails are always blocked from Customer and Dealer recovery.
 * - Customer accounts cannot be recovered on the Dealer portal, and Dealer accounts
 *   cannot be recovered on the Customer portal.
 */
export async function resolvePortalRecoveryAccount(params: {
  email: string;
  requestedPortal: RecoveryPortalRole;
}): Promise<VerifiedRecoveryAccount> {
  const cleanEmail = params.email.trim().toLowerCase();
  if (!cleanEmail) {
    return { configured: true, eligible: false, reason: 'not_found' };
  }

  if (getAllowedAdminEmails().includes(cleanEmail)) {
    return { configured: true, eligible: false, reason: 'admin_blocked' };
  }

  const supabaseAdmin = createSupabaseAdminClient();
  if (!supabaseAdmin) {
    return {
      configured: false,
      eligible: false,
      reason: 'admin_not_configured',
      error: 'Password recovery requires SUPABASE_SERVICE_ROLE_KEY to be configured on the server.',
    };
  }

  const escapedEmail = escapeIlikeExact(cleanEmail);

  const [customerRes, dealerRes] = await Promise.all([
    supabaseAdmin
      .from('customer_profiles')
      .select('id, email')
      .ilike('email', escapedEmail)
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from('dealers')
      .select('id, user_id, email, shop_name, owner_name, status')
      .ilike('email', escapedEmail)
      .limit(1)
      .maybeSingle(),
  ]);

  if (customerRes.error || dealerRes.error) {
    return {
      configured: true,
      eligible: false,
      reason: 'db_error',
      error: 'Unable to verify account role in database.',
    };
  }

  const customerProfile = customerRes.data;
  const supabaseDealer = dealerRes.data;

  const authLookup = await findSupabaseAuthUserByEmail(supabaseAdmin, cleanEmail, [
    customerProfile?.id,
    supabaseDealer?.user_id,
  ]);
  if (authLookup.error) {
    return {
      configured: true,
      eligible: false,
      reason: 'db_error',
      error: authLookup.error,
    };
  }

  const authUser = authLookup.user;
  let dbRoles: string[] = [];
  if (authUser) {
    const { data: roleRows, error: roleErr } = await supabaseAdmin
      .from('user_roles')
      .select('role')
      .eq('user_id', authUser.id);

    if (roleErr) {
      return {
        configured: true,
        eligible: false,
        reason: 'db_error',
        error: 'Unable to verify account portal permissions.',
      };
    }
    dbRoles = (roleRows || []).map((r) => String(r.role).toLowerCase());
  }

  if (dbRoles.includes('admin')) {
    return { configured: true, eligible: false, reason: 'admin_blocked' };
  }

  const serverDb = getServerDb();
  const serverDealer = serverDb.dealers.find((d) => d.email.trim().toLowerCase() === cleanEmail) || null;
  const serverCred = serverDb.dealerCredentials[cleanEmail] || null;
  const isApprovedDealer = Boolean(
    dbRoles.includes('dealer') ||
      (supabaseDealer && (supabaseDealer.status === 'approved' || supabaseDealer.status === 'suspended')) ||
      (serverDealer && (serverDealer.status === 'approved' || serverDealer.status === 'suspended')) ||
      (serverCred && serverCred.status === 'approved')
  );

  if (params.requestedPortal === 'customer') {
    if (!authUser) {
      return { configured: true, eligible: false, reason: 'not_found' };
    }
    if (!customerProfile && !dbRoles.includes('customer')) {
      return { configured: true, eligible: false, reason: 'role_mismatch' };
    }

    return {
      configured: true,
      eligible: true,
      portal: 'customer',
      email: cleanEmail,
      userId: authUser.id,
      authUserId: authUser.id,
    };
  }

  // Dealer portal verification (requires granted 'dealer' role or approved dealer profile)
  if (!isApprovedDealer) {
    if (customerProfile || dbRoles.includes('customer')) {
      return { configured: true, eligible: false, reason: 'role_mismatch' };
    }
    return { configured: true, eligible: false, reason: 'not_found' };
  }

  const authUserId = authUser?.id || supabaseDealer?.user_id || null;
  const dealerId = supabaseDealer?.id || serverDealer?.id || serverCred?.dealerId || null;
  const userId = authUserId || dealerId;
  if (!userId) {
    return { configured: true, eligible: false, reason: 'not_found' };
  }

  return {
    configured: true,
    eligible: true,
    portal: 'dealer',
    email: cleanEmail,
    userId,
    authUserId,
    dealerId,
    ownerName:
      supabaseDealer?.owner_name ||
      serverDealer?.owner_name ||
      (typeof authUser?.user_metadata?.full_name === 'string' ? authUser.user_metadata.full_name : '') ||
      'Shop Owner',
    shopName:
      supabaseDealer?.shop_name ||
      serverDealer?.shop_name ||
      (typeof authUser?.user_metadata?.shop_name === 'string' ? authUser.user_metadata.shop_name : '') ||
      'Local Showroom',
    dealerStatus:
      serverCred?.status || serverDealer?.status || supabaseDealer?.status || 'pending',
  };
}

/**
 * Updates a verified Customer or Dealer password via Supabase Auth Admin API
 * (`auth.admin.updateUserById`) and keeps Dealer portal login credentials synced.
 */
export async function updateVerifiedAccountPassword(params: {
  email: string;
  portal: RecoveryPortalRole;
  newPassword: string;
}): Promise<{ ok: boolean; status?: number; error?: string }> {
  const supabaseAdmin = createSupabaseAdminClient();
  if (!supabaseAdmin) {
    return {
      ok: false,
      status: 503,
      error: 'Supabase Admin configuration (SUPABASE_SERVICE_ROLE_KEY) is required to update passwords.',
    };
  }

  const verified = await resolvePortalRecoveryAccount({
    email: params.email,
    requestedPortal: params.portal,
  });

  if (!verified.configured) {
    return { ok: false, status: 503, error: verified.error || 'Supabase Admin is not configured.' };
  }

  if (!verified.eligible) {
    return {
      ok: false,
      status: 403,
      error: 'Account could not be verified for password reset in this portal.',
    };
  }

  if (verified.portal === 'customer') {
    const { error: updateErr } = await supabaseAdmin.auth.admin.updateUserById(verified.authUserId, {
      password: params.newPassword,
      email_confirm: true,
    });

    if (updateErr) {
      return {
        ok: false,
        status: 500,
        error: updateErr.message || 'Unable to update customer password in Supabase Auth.',
      };
    }

    const { error: roleInsertErr } = await supabaseAdmin
      .from('user_roles')
      .insert({ user_id: verified.authUserId, role: 'customer' });
    if (roleInsertErr && roleInsertErr.code !== '23505') {
      return {
        ok: false,
        status: 500,
        error: 'Password updated, but failed to verify customer role record.',
      };
    }

    return { ok: true };
  }

  // Verified Dealer account
  let targetAuthUserId = verified.authUserId;
  if (targetAuthUserId) {
    const { data: existingAuthData } = await supabaseAdmin.auth.admin.getUserById(targetAuthUserId);
    const prevMeta = (existingAuthData?.user?.user_metadata || {}) as Record<string, unknown>;
    const { error: updateErr } = await supabaseAdmin.auth.admin.updateUserById(targetAuthUserId, {
      password: params.newPassword,
      email_confirm: true,
      user_metadata: {
        ...prevMeta,
        full_name: typeof prevMeta.full_name === 'string' && prevMeta.full_name.trim() ? prevMeta.full_name : verified.ownerName,
        shop_name: verified.shopName,
        dealer_portal_enabled: true,
      },
    });
    if (updateErr) {
      return {
        ok: false,
        status: 500,
        error: updateErr.message || 'Unable to update dealer password in Supabase Auth.',
      };
    }
  } else {
    const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
      email: verified.email,
      password: params.newPassword,
      email_confirm: true,
      user_metadata: {
        full_name: verified.ownerName,
        shop_name: verified.shopName,
        portal: 'dealer',
      },
    });
    if (createErr || !created?.user) {
      return {
        ok: false,
        status: 500,
        error: createErr?.message || 'Unable to synchronize dealer account in Supabase Auth.',
      };
    }
    targetAuthUserId = created.user.id;
  }

  const { error: dealerRoleErr } = await supabaseAdmin
    .from('user_roles')
    .insert({ user_id: targetAuthUserId, role: 'dealer' });
  if (dealerRoleErr && dealerRoleErr.code !== '23505') {
    return {
      ok: false,
      status: 500,
      error: 'Unable to verify dealer role permissions in Supabase.',
    };
  }

  if (verified.dealerId && UUID_PATTERN.test(verified.dealerId)) {
    await supabaseAdmin
      .from('dealers')
      .update({ user_id: targetAuthUserId })
      .eq('id', verified.dealerId)
      .is('user_id', null);
  }

  // Synchronize server-db dealerCredentials only when a credential entry already exists or no Supabase Auth user existed prior
  mutateServerDb((state) => {
    const matchedDealer = state.dealers.find((d) => d.email.trim().toLowerCase() === verified.email);
    const existingCred = state.dealerCredentials[verified.email];
    if (existingCred || !verified.authUserId) {
      const resolvedDealerId =
        matchedDealer?.id || existingCred?.dealerId || verified.dealerId || `dealer-${targetAuthUserId}`;
      state.dealerCredentials[verified.email] = {
        dealerId: resolvedDealerId,
        email: verified.email,
        password: hashPassword(params.newPassword),
        status: existingCred?.status || matchedDealer?.status || verified.dealerStatus || 'approved',
      };
    }
  });

  return { ok: true };
}

export async function createConfirmedSupabaseCustomer(params: {
  email: string;
  password: string;
  userMetadata: Record<string, unknown>;
}): Promise<{
  configured: boolean;
  user: User | null;
  error?: string;
  status?: number;
}> {
  const supabaseAdmin = createSupabaseAdminClient();
  if (!supabaseAdmin) {
    return { configured: false, user: null };
  }

  const cleanEmail = params.email.trim().toLowerCase();
  const { user: existingUser } = await findSupabaseAuthUserByEmail(supabaseAdmin, cleanEmail);

  if (existingUser) {
    const roles = await getSupabaseUserRoles(supabaseAdmin, existingUser.id);
    if (roles.includes('admin') || (roles.length > 0 && !roles.includes('customer'))) {
      return {
        configured: true,
        user: null,
        error: `This email is registered under the ${roles.join(', ')} role and cannot create a Customer account.`,
        status: 403,
      };
    }

    return {
      configured: true,
      user: null,
      error: 'An account with this email already exists. Please sign in instead.',
      status: 409,
    };
  }

  const { data: createdData, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email: cleanEmail,
    password: params.password,
    email_confirm: true,
    user_metadata: params.userMetadata,
  });

  if (createError || !createdData?.user) {
    const msg = createError?.message || 'Unable to create customer account.';
    const isDuplicate = msg.toLowerCase().includes('already');
    return {
      configured: true,
      user: null,
      error: isDuplicate
        ? 'An account with this email already exists. Please sign in instead.'
        : msg,
      status: isDuplicate ? 409 : 400,
    };
  }

  await supabaseAdmin
    .from('user_roles')
    .insert({ user_id: createdData.user.id, role: 'customer' })
    .then(() => {});

  return { configured: true, user: createdData.user };
}

/**
 * Lazily links or creates a Supabase Auth dealer account AFTER a verified login of an
 * already-approved dealer that had no linked Supabase Auth user (e.g., seeded/non-customer applicant).
 * Never called before Admin approval and never modifies existing Customer/Admin passwords.
 */
export async function syncApprovedDealerAuthOnLogin(params: {
  email: string;
  password: string;
  dealerId: string;
  ownerName: string;
  shopName: string;
}): Promise<string | null> {
  const supabaseAdmin = createSupabaseAdminClient();
  if (!supabaseAdmin) return null;

  const cleanEmail = params.email.trim().toLowerCase();
  const { user: existingUser } = await findSupabaseAuthUserByEmail(supabaseAdmin, cleanEmail);
  if (existingUser) {
    const roles = await getSupabaseUserRoles(supabaseAdmin, existingUser.id);
    if (roles.includes('admin')) return null;
    await supabaseAdmin
      .from('user_roles')
      .insert({ user_id: existingUser.id, role: 'dealer' });
    if (UUID_PATTERN.test(params.dealerId)) {
      await supabaseAdmin
        .from('dealers')
        .update({ user_id: existingUser.id })
        .eq('id', params.dealerId)
        .is('user_id', null);
    }
    return existingUser.id;
  }

  const { data: created } = await supabaseAdmin.auth.admin.createUser({
    email: cleanEmail,
    password: params.password,
    email_confirm: true,
    user_metadata: {
      full_name: params.ownerName,
      shop_name: params.shopName,
      portal: 'dealer',
    },
  });

  if (!created?.user) return null;

  await supabaseAdmin
    .from('user_roles')
    .insert({ user_id: created.user.id, role: 'dealer' });

  if (UUID_PATTERN.test(params.dealerId)) {
    await supabaseAdmin
      .from('dealers')
      .update({ user_id: created.user.id })
      .eq('id', params.dealerId)
      .is('user_id', null);
  }

  return created.user.id;
}
