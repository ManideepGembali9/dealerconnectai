import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';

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

/**
 * Looks up a registered Supabase Auth customer account by email (server-only via Service Role).
 * Returns null if not found or if the user holds a non-customer role ('admin' / 'dealer').
 */
export async function findSupabaseCustomerByEmail(email: string): Promise<{
  configured: boolean;
  user: User | null;
}> {
  const supabaseAdmin = createSupabaseAdminClient();
  if (!supabaseAdmin) {
    return { configured: false, user: null };
  }

  const cleanEmail = email.trim().toLowerCase();
  let matchedUser: User | null = null;

  // Fast lookup via indexed customer_profiles first
  const { data: profileRow } = await supabaseAdmin
    .from('customer_profiles')
    .select('id')
    .ilike('email', cleanEmail)
    .maybeSingle();

  if (profileRow?.id) {
    const { data: userRes } = await supabaseAdmin.auth.admin.getUserById(profileRow.id);
    if (userRes?.user && userRes.user.email?.toLowerCase() === cleanEmail) {
      matchedUser = userRes.user;
    }
  }

  // Fallback scan through auth.users pages in case profile row wasn't synced yet
  if (!matchedUser) {
    let page = 1;
    const perPage = 200;
    while (page <= 10) {
      const { data: listData, error } = await supabaseAdmin.auth.admin.listUsers({
        page,
        perPage,
      });
      if (error || !listData?.users?.length) break;
      const found = listData.users.find((u) => (u.email || '').toLowerCase() === cleanEmail);
      if (found) {
        matchedUser = found;
        break;
      }
      if (listData.users.length < perPage) break;
      page += 1;
    }
  }

  if (!matchedUser) {
    return { configured: true, user: null };
  }

  // Ensure account role separation (cannot recover admin/dealer role via customer portal)
  const { data: roleRow } = await supabaseAdmin
    .from('user_roles')
    .select('role')
    .eq('user_id', matchedUser.id)
    .maybeSingle();

  if (roleRow?.role && roleRow.role !== 'customer') {
    return { configured: true, user: null };
  }

  return { configured: true, user: matchedUser };
}

export async function updateSupabaseCustomerPassword(
  userId: string,
  newPassword: string
): Promise<{ ok: boolean; error?: string }> {
  const supabaseAdmin = createSupabaseAdminClient();
  if (!supabaseAdmin) {
    return {
      ok: false,
      error:
        'Supabase Admin configuration (SUPABASE_SERVICE_ROLE_KEY) is required to update customer passwords.',
    };
  }

  const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, {
    password: newPassword,
  });

  if (error) {
    return {
      ok: false,
      error: error.message || 'Unable to update password in Supabase Auth.',
    };
  }

  return { ok: true };
}

/**
 * If a Dealer account also has a dedicated Supabase Auth login (`role = 'dealer'`),
 * keeps its Supabase Auth password synchronized without touching Customer or Admin accounts.
 */
export async function syncSupabaseDealerPasswordIfPresent(
  email: string,
  newPassword: string
): Promise<void> {
  const supabaseAdmin = createSupabaseAdminClient();
  if (!supabaseAdmin) return;

  const cleanEmail = email.trim().toLowerCase();
  let page = 1;
  const perPage = 200;
  let matchedUser: User | null = null;

  while (page <= 10) {
    const { data: listData, error } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage,
    });
    if (error || !listData?.users?.length) break;
    const found = listData.users.find((u) => (u.email || '').toLowerCase() === cleanEmail);
    if (found) {
      matchedUser = found;
      break;
    }
    if (listData.users.length < perPage) break;
    page += 1;
  }

  if (!matchedUser) return;

  const { data: roleRow } = await supabaseAdmin
    .from('user_roles')
    .select('role')
    .eq('user_id', matchedUser.id)
    .maybeSingle();

  if (roleRow?.role === 'dealer') {
    await supabaseAdmin.auth.admin
      .updateUserById(matchedUser.id, { password: newPassword })
      .catch(() => {});
  }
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

  // Check if email belongs to an existing account
  let page = 1;
  const perPage = 200;
  let existingUser: User | null = null;
  while (page <= 10) {
    const { data: listData, error } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage,
    });
    if (error || !listData?.users?.length) break;
    const found = listData.users.find((u) => (u.email || '').toLowerCase() === cleanEmail);
    if (found) {
      existingUser = found;
      break;
    }
    if (listData.users.length < perPage) break;
    page += 1;
  }

  if (existingUser) {
    const { data: roleRow } = await supabaseAdmin
      .from('user_roles')
      .select('role')
      .eq('user_id', existingUser.id)
      .maybeSingle();

    if (roleRow?.role && roleRow.role !== 'customer') {
      return {
        configured: true,
        user: null,
        error: `This email is registered under the ${roleRow.role} role and cannot create a Customer account.`,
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

export async function ensureConfirmedSupabaseDealerUser(params: {
  email: string;
  password: string;
  ownerName: string;
  shopName: string;
}): Promise<void> {
  const supabaseAdmin = createSupabaseAdminClient();
  if (!supabaseAdmin) return;

  const cleanEmail = params.email.trim().toLowerCase();
  let page = 1;
  const perPage = 200;
  let existingUser: User | null = null;
  while (page <= 10) {
    const { data: listData, error } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage,
    });
    if (error || !listData?.users?.length) break;
    const found = listData.users.find((u) => (u.email || '').toLowerCase() === cleanEmail);
    if (found) {
      existingUser = found;
      break;
    }
    if (listData.users.length < perPage) break;
    page += 1;
  }

  if (existingUser) {
    const { data: roleRow } = await supabaseAdmin
      .from('user_roles')
      .select('role')
      .eq('user_id', existingUser.id)
      .maybeSingle();

    // Never overwrite Customer or Admin credentials; update only if already a dealer
    if (roleRow?.role === 'dealer') {
      await supabaseAdmin.auth.admin
        .updateUserById(existingUser.id, {
          password: params.password,
          email_confirm: true,
          user_metadata: {
            ...(existingUser.user_metadata || {}),
            full_name: params.ownerName,
            shop_name: params.shopName,
            portal: 'dealer',
          },
        })
        .catch(() => {});
    }
    return;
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

  if (created?.user) {
    await supabaseAdmin
      .from('user_roles')
      .insert({ user_id: created.user.id, role: 'dealer' })
      .then(() => {});
  }
}
