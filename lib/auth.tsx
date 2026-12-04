'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  ReactNode,
  useCallback,
} from 'react';
import type { Dealer, CustomerProfile } from './types';
import { apiSync } from './api-sync';
import { getDbDealers, saveDbDealer } from './firebase-db';
import { supabase } from './supabase';

export type GoogleAccountInput = {
  email: string;
  full_name?: string;
  avatar_url?: string | null;
  google_sub?: string;
};

export type UserRole = 'customer' | 'dealer' | 'admin';

export type AdminSession = {
  email: string;
  authenticatedAt: string;
  expiresAt?: number;
};

// Isolated per-portal storage keys so Customer, Dealer, and Admin NEVER overwrite each other
export const STORAGE_KEYS = {
  customerSession: 'dc_session_customer',
  legacyCustomer: 'dc-auth-customer',
  dealerSession: 'dc_session_dealer',
  legacyDealerId: 'dc-auth-dealer-id',
  adminSession: 'dc_session_admin',
  legacyAdmin: 'dc-auth-admin',
  legacyRole: 'dc-auth-role',
} as const;

const SESSION_TTL_MS = {
  customer: 14 * 24 * 60 * 60 * 1000,
  dealer: 7 * 24 * 60 * 60 * 1000,
  admin: 7 * 24 * 60 * 60 * 1000,
} as const;

function safeJsonParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

type StoredCustomerWrapper = {
  profile: CustomerProfile;
  expiresAt: number;
};

type StoredDealerWrapper = {
  dealerId: string;
  email: string;
  expiresAt: number;
};

type AuthContextType = {
  // Independent per-portal auth states
  customer: CustomerProfile | null;
  customerAuthenticated: boolean;
  dealer: Dealer | null;
  dealerAuthenticated: boolean;
  admin: AdminSession | null;
  adminAuthenticated: boolean;
  loading: boolean;

  signIn: (
    email: string,
    password: string,
    portal: UserRole,
    opts?: { otp?: string }
  ) => Promise<{
    error: string | null;
    otpRequired?: boolean;
    maskedDestination?: string;
    deliveredVia?: string;
  }>;
  resendAdminOtp: (
    email: string
  ) => Promise<{ error: string | null; maskedDestination?: string; deliveredVia?: string }>;
  signOut: (portal: UserRole) => Promise<void>;
  signUpCustomer: (
    email: string,
    password: string,
    fullName: string,
    phone: string,
    pinCode: string
  ) => Promise<{ error: string | null }>;
  signInWithGoogle: (
    account?: GoogleAccountInput
  ) => Promise<{
    error: string | null;
    isNewCustomer?: boolean;
    profile?: CustomerProfile;
  }>;
  sendOtp: (
    identifier: string,
    channel?: 'email' | 'sms' | 'whatsapp',
    portal?: 'customer' | 'dealer',
    purpose?: 'recovery' | 'email_verification'
  ) => Promise<{ otp: string; error: string | null; message?: string; masked?: string }>;
  resetPasswordWithOtp: (
    identifier: string,
    enteredOtp: string,
    newPassword: string,
    portal?: 'customer' | 'dealer',
    verifiedResetToken?: string
  ) => Promise<{ error: string | null }>;
  refreshCustomer: () => Promise<void>;
  updateCustomerProfile: (
    data: Partial<CustomerProfile>
  ) => Promise<{ error: string | null }>;
  updateDealerProfile: (data: Partial<Dealer>) => Promise<{ error: string | null }>;
  changePassword: (
    newPassword: string,
    targetRole: UserRole
  ) => Promise<{ error: string | null }>;
};

const AuthContext = createContext<AuthContextType | null>(null);

async function syncServerSessionCookie(
  portal: UserRole,
  payload: Record<string, any>
): Promise<{ ok: boolean; error?: string; data?: any }> {
  try {
    const res = await fetch('/api/auth/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ portal, ...payload }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error, data };
    }
    return { ok: true, data };
  } catch {
    return { ok: true };
  }
}

async function clearServerSessionCookie(portal: UserRole): Promise<void> {
  try {
    await fetch(`/api/auth/session?portal=${encodeURIComponent(portal)}`, {
      method: 'DELETE',
    });
  } catch { }
}

function readStoredCustomer(): CustomerProfile | null {
  const wrapped = safeJsonParse<StoredCustomerWrapper>(
    localStorage.getItem(STORAGE_KEYS.customerSession)
  );
  if (wrapped?.profile) {
    if (wrapped.expiresAt && Date.now() > wrapped.expiresAt) {
      localStorage.removeItem(STORAGE_KEYS.customerSession);
      localStorage.removeItem(STORAGE_KEYS.legacyCustomer);
      return null;
    }
    return wrapped.profile;
  }
  const legacy = safeJsonParse<CustomerProfile>(
    localStorage.getItem(STORAGE_KEYS.legacyCustomer)
  );
  if (legacy?.id) {
    return legacy;
  }
  return null;
}

function persistCustomerSession(profile: CustomerProfile): void {
  const wrapper: StoredCustomerWrapper = {
    profile,
    expiresAt: Date.now() + SESSION_TTL_MS.customer,
  };
  localStorage.setItem(STORAGE_KEYS.customerSession, JSON.stringify(wrapper));
  localStorage.setItem(STORAGE_KEYS.legacyCustomer, JSON.stringify(profile));
}

function notifyCustomerAuthChanged(profile: CustomerProfile | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent('dc-customer-session-changed', {
        detail: { customer: profile },
      })
    );
  } catch { }
}

function deriveCustomerNameFromEmail(email: string): string {
  return (
    email
      .split('@')[0]
      .replace(/[._-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Customer'
  );
}

export function buildGoogleAvatarDataUri(displayName: string, email: string): string {
  const words = (displayName || deriveCustomerNameFromEmail(email))
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const initials =
    words.length >= 2
      ? `${words[0][0]}${words[1][0]}`.toUpperCase()
      : (words[0]?.slice(0, 2) || 'G').toUpperCase();
  const palette = ['#1a73e8', '#0f9d58', '#d93025', '#f29900', '#7b1fa2', '#111827'];
  let hash = 0;
  for (let i = 0; i < email.length; i++) {
    hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
  }
  const bg = palette[hash % palette.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="64" fill="${bg}"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-size="48" font-weight="700">${initials}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function loadCustomerRegistry(): CustomerProfile[] {
  const parsed = safeJsonParse<CustomerProfile[]>(
    localStorage.getItem('dc-customers-registry')
  );
  return Array.isArray(parsed) ? parsed : [];
}

async function saveDeduplicatedCustomerRecord(profile: CustomerProfile): Promise<void> {
  const lowerEmail = profile.email.toLowerCase().trim();
  const normalized: CustomerProfile = {
    ...profile,
    email: lowerEmail,
  };

  try {
    const registry = loadCustomerRegistry();
    const filtered = registry.filter(
      (u) =>
        u.id !== normalized.id &&
        (typeof u.email !== 'string' || u.email.toLowerCase().trim() !== lowerEmail)
    );
    filtered.push(normalized);
    localStorage.setItem('dc-customers-registry', JSON.stringify(filtered));
  } catch { }

  try {
    await supabase.from('customers').upsert(normalized);
  } catch { }
}

function readStoredDealerId(): string | null {
  const wrapped = safeJsonParse<StoredDealerWrapper>(
    localStorage.getItem(STORAGE_KEYS.dealerSession)
  );
  if (wrapped?.dealerId) {
    if (wrapped.expiresAt && Date.now() > wrapped.expiresAt) {
      localStorage.removeItem(STORAGE_KEYS.dealerSession);
      localStorage.removeItem(STORAGE_KEYS.legacyDealerId);
      return null;
    }
    return wrapped.dealerId;
  }
  const legacyId = localStorage.getItem(STORAGE_KEYS.legacyDealerId);
  if (legacyId && legacyId !== 'admin') {
    return legacyId;
  }
  return null;
}

function persistDealerSession(dealerId: string, email: string): void {
  const wrapper: StoredDealerWrapper = {
    dealerId,
    email,
    expiresAt: Date.now() + SESSION_TTL_MS.dealer,
  };
  localStorage.setItem(STORAGE_KEYS.dealerSession, JSON.stringify(wrapper));
  localStorage.setItem(STORAGE_KEYS.legacyDealerId, dealerId);
}

function readStoredAdmin(): AdminSession | null {
  const session = safeJsonParse<AdminSession>(
    localStorage.getItem(STORAGE_KEYS.adminSession)
  );
  if (session?.email) {
    if (session.expiresAt && Date.now() > session.expiresAt) {
      localStorage.removeItem(STORAGE_KEYS.adminSession);
      localStorage.removeItem(STORAGE_KEYS.legacyAdmin);
      return null;
    }
    return session;
  }
  if (localStorage.getItem(STORAGE_KEYS.legacyAdmin) === 'true') {
    return {
      email: 'admin@dealerconnect.ai',
      authenticatedAt: new Date().toISOString(),
    };
  }
  return null;
}

function persistAdminSession(email: string): AdminSession {
  const session: AdminSession = {
    email,
    authenticatedAt: new Date().toISOString(),
    expiresAt: Date.now() + SESSION_TTL_MS.admin,
  };
  localStorage.setItem(STORAGE_KEYS.adminSession, JSON.stringify(session));
  localStorage.setItem(STORAGE_KEYS.legacyAdmin, 'true');
  return session;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [customer, setCustomer] = useState<CustomerProfile | null>(null);
  const [dealer, setDealer] = useState<Dealer | null>(null);
  const [admin, setAdmin] = useState<AdminSession | null>(null);
  const [loading, setLoading] = useState(true);

  const restoreCustomerSlice = useCallback(async () => {
    const localCust = readStoredCustomer();
    setCustomer(localCust);
    try {
      const { customer: remoteCust } = await apiSync.fetchCurrentCustomer();
      if (remoteCust) {
        if ((remoteCust.preferences as any)?.account_status === 'suspended') {
          localStorage.removeItem(STORAGE_KEYS.customerSession);
          localStorage.removeItem(STORAGE_KEYS.legacyCustomer);
          setCustomer(null);
          notifyCustomerAuthChanged(null);
          return;
        }
        persistCustomerSession(remoteCust);
        setCustomer(remoteCust);
        notifyCustomerAuthChanged(remoteCust);
      }
    } catch {
      // keep local snapshot when unauthenticated or offline
    }
  }, []);

  const restoreDealerSlice = useCallback(async () => {
    const savedDealerId = readStoredDealerId();
    if (!savedDealerId) {
      setDealer(null);
      return;
    }
    try {
      const dealers = await getDbDealers();
      const found = dealers.find((d) => d.id === savedDealerId) || null;
      if (found && found.status === 'approved') {
        setDealer(found);
      } else if (found && found.status === 'pending') {
        // Pending dealer can view pending verification status, not active dashboard
        setDealer(found);
      } else {
        setDealer(null);
        localStorage.removeItem(STORAGE_KEYS.dealerSession);
        localStorage.removeItem(STORAGE_KEYS.legacyDealerId);
      }
    } catch {
      setDealer(null);
    }
  }, []);

  const restoreAdminSlice = useCallback(async () => {
    const localAdmin = readStoredAdmin();
    try {
      const res = await fetch('/api/auth/session?portal=admin', {
        credentials: 'include',
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        const serverEmail = data?.session?.email || localAdmin?.email;
        if (serverEmail) {
          const synced = persistAdminSession(serverEmail);
          setAdmin(synced);
          return;
        }
      }
      localStorage.removeItem(STORAGE_KEYS.adminSession);
      localStorage.removeItem(STORAGE_KEYS.legacyAdmin);
      setAdmin(null);
    } catch {
      setAdmin(localAdmin);
    }
  }, []);

  // Restore all three portals independently without overwriting each other
  const restoreSessions = useCallback(async () => {
    try {
      // Clear deprecated single-role key that previously caused portal conflicts
      localStorage.removeItem(STORAGE_KEYS.legacyRole);

      await Promise.all([restoreCustomerSlice(), restoreDealerSlice(), restoreAdminSlice()]);
    } catch {
      // ignore storage access issues
    } finally {
      setLoading(false);
    }
  }, [restoreCustomerSlice, restoreAdminSlice, restoreDealerSlice]);

  useEffect(() => {
    restoreSessions();

    // Sync independent portal changes across tabs without affecting sibling portals
    const handleStorageChange = (e: StorageEvent) => {
      if (!e.key) {
        restoreSessions();
        return;
      }
      if (e.key === STORAGE_KEYS.customerSession || e.key === STORAGE_KEYS.legacyCustomer) {
        restoreCustomerSlice();
      } else if (e.key === STORAGE_KEYS.dealerSession || e.key === STORAGE_KEYS.legacyDealerId) {
        restoreDealerSlice();
      } else if (e.key === STORAGE_KEYS.adminSession || e.key === STORAGE_KEYS.legacyAdmin) {
        restoreAdminSlice();
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, [restoreSessions, restoreCustomerSlice, restoreDealerSlice, restoreAdminSlice]);

  const signIn = useCallback(
    async (
      email: string,
      password: string,
      requestedRole: UserRole,
      opts?: { otp?: string }
    ): Promise<{
      error: string | null;
      otpRequired?: boolean;
      maskedDestination?: string;
      deliveredVia?: string;
    }> => {
      try {
        const lowerEmail = email.toLowerCase().trim();

        // 1. ADMIN PORTAL 3-STEP LOGIN (Email + Password + Non-Expiring OTP validated server-side)
        if (requestedRole === 'admin') {
          const srv = await syncServerSessionCookie('admin', {
            email: lowerEmail,
            password,
            step: opts?.otp ? 'verify_otp' : 'request_otp',
            ...(opts?.otp ? { otp: opts.otp.trim() } : {}),
          });
          if (!srv.ok) {
            return { error: srv.error || 'Admin verification failed.' };
          }
          if (srv.data?.otpRequired) {
            return {
              error: null,
              otpRequired: true,
              maskedDestination: srv.data.maskedDestination,
              deliveredVia: srv.data.deliveredVia,
            };
          }

          const nextAdmin = persistAdminSession(lowerEmail);
          setAdmin(nextAdmin);
          return { error: null };
        }

        // 2. DEALER PORTAL LOGIN (approved dealers only; isolated to dealer state + dc_dealer_session)
        if (requestedRole === 'dealer') {
          const srv = await syncServerSessionCookie('dealer', {
            email: lowerEmail,
            password,
          });
          if (!srv.ok) {
            return { error: srv.error || 'Dealer verification failed.' };
          }
          const verifiedDealer = srv.data?.dealer as Dealer | undefined;
          if (!verifiedDealer) {
            return { error: 'Approved dealer record not found.' };
          }

          persistDealerSession(verifiedDealer.id, lowerEmail);
          setDealer(verifiedDealer);
          return { error: null };
        }

        // 3. CUSTOMER PORTAL LOGIN (server-verified & isolated to customer state)
        if (requestedRole === 'customer') {
          const { customer: remoteProfile } = await apiSync.customerLogin(lowerEmail, password);
          await saveDeduplicatedCustomerRecord(remoteProfile);
          persistCustomerSession(remoteProfile);
          setCustomer(remoteProfile);
          notifyCustomerAuthChanged(remoteProfile);
          return { error: null };
        }

        return { error: 'Invalid user role.' };
      } catch (e: any) {
        return { error: e?.message ?? 'Sign in failed. Please try again.' };
      }
    },
    []
  );

  const signUpCustomer = useCallback(
    async (
      email: string,
      password: string,
      fullName: string,
      phone: string,
      pinCode: string
    ): Promise<{ error: string | null }> => {
      try {
        const lowerEmail = email.toLowerCase().trim();
        const { customer: newProfile } = await apiSync.customerSignup({
          email: lowerEmail,
          password,
          full_name: fullName.trim(),
          phone: phone.trim(),
          pin_code: pinCode.trim(),
        });

        localStorage.setItem(`dc-customer-pw-${lowerEmail}`, password);
        await saveDeduplicatedCustomerRecord(newProfile);
        persistCustomerSession(newProfile);

        setCustomer(newProfile);
        notifyCustomerAuthChanged(newProfile);
        return { error: null };
      } catch (e: any) {
        return { error: e?.message ?? 'Sign up failed.' };
      }
    },
    []
  );

  const updateCustomerProfile = useCallback(
    async (data: Partial<CustomerProfile>): Promise<{ error: string | null }> => {
      if (!customer) return { error: 'No active customer profile' };
      const previousEmail = customer.email.toLowerCase().trim();
      const nextEmail = (data.email ?? customer.email).toLowerCase().trim();

      let updated: CustomerProfile = {
        ...customer,
        ...data,
        email: nextEmail,
        preferred_location: data.preferred_location
          ? { ...customer.preferred_location, ...data.preferred_location }
          : customer.preferred_location,
        preferences: data.preferences
          ? { ...customer.preferences, ...data.preferences }
          : customer.preferences,
        updated_at: new Date().toISOString(),
      };

      try {
        const srv = await apiSync.updateCustomerProfileApi(data);
        if (srv?.customer) {
          updated = srv.customer;
        }
      } catch (e: any) {
        if (e?.message && String(e.message).includes('already registered')) {
          return { error: e.message };
        }
      }

      setCustomer(updated);
      persistCustomerSession(updated);
      notifyCustomerAuthChanged(updated);

      if (nextEmail !== previousEmail) {
        const existingPw = localStorage.getItem(`dc-customer-pw-${previousEmail}`);
        if (existingPw) {
          localStorage.setItem(`dc-customer-pw-${nextEmail}`, existingPw);
        }
      }

      await saveDeduplicatedCustomerRecord(updated);
      try {
        await supabase.from('customers').upsert(updated);
      } catch { }

      return { error: null };
    },
    [customer]
  );

  const updateDealerProfile = useCallback(
    async (data: Partial<Dealer>): Promise<{ error: string | null }> => {
      if (!dealer) return { error: 'No active dealer profile' };
      const updated: Dealer = {
        ...dealer,
        ...data,
        updated_at: new Date().toISOString(),
      };
      await saveDbDealer(updated);
      setDealer(updated);
      return { error: null };
    },
    [dealer]
  );

  const changePassword = useCallback(
    async (newPassword: string, targetRole: UserRole): Promise<{ error: string | null }> => {
      try {
        if (targetRole === 'admin') {
          if (!admin) return { error: 'Admin is not signed in.' };
          localStorage.setItem('dc-admin-custom-password', newPassword);
          return { error: null };
        }
        if (targetRole === 'dealer') {
          if (!dealer) return { error: 'Dealer is not signed in.' };
          localStorage.setItem(`dc-dealer-pw-${dealer.id}`, newPassword);
          if (dealer.email) {
            localStorage.setItem(`dc-dealer-pw-${dealer.email.toLowerCase().trim()}`, newPassword);
          }
          return { error: null };
        }
        if (targetRole === 'customer') {
          if (!customer) return { error: 'Customer is not signed in.' };
          await apiSync.updateCustomerProfileApi({ new_password: newPassword }).catch(() => {});
          localStorage.setItem(
            `dc-customer-pw-${customer.email.toLowerCase()}`,
            newPassword
          );
          return { error: null };
        }
        return { error: 'Invalid portal role.' };
      } catch (e: any) {
        return { error: e?.message || 'Failed to update password.' };
      }
    },
    [admin, dealer, customer]
  );

  const signInWithGoogle = useCallback(
    async (
      account?: GoogleAccountInput
    ): Promise<{
      error: string | null;
      isNewCustomer?: boolean;
      profile?: CustomerProfile;
    }> => {
      try {
        const lowerEmail =
          typeof account?.email === 'string' && account.email.trim()
            ? account.email.trim().toLowerCase()
            : 'google.customer@gmail.com';
        if (!lowerEmail.includes('@')) {
          return { error: 'Please provide a valid Google email address.' };
        }

        const srvRes = await apiSync.customerGoogleAuth({
          email: lowerEmail,
          full_name: account?.full_name?.trim(),
          avatar_url: account?.avatar_url || null,
          google_sub: account?.google_sub,
        });
        const googleProfile = srvRes.customer;

        await saveDeduplicatedCustomerRecord(googleProfile);
        persistCustomerSession(googleProfile);
        setCustomer(googleProfile);
        notifyCustomerAuthChanged(googleProfile);

        return {
          error: null,
          isNewCustomer: srvRes.isNewCustomer,
          profile: googleProfile,
        };
      } catch (err: any) {
        return { error: err?.message || 'Google Sign-in failed' };
      }
    },
    []
  );

  const resendAdminOtp = useCallback(
    async (
      email: string
    ): Promise<{ error: string | null; maskedDestination?: string; deliveredVia?: string }> => {
      try {
        const srv = await syncServerSessionCookie('admin', {
          email: email.trim().toLowerCase(),
          step: 'resend_otp',
        });
        if (!srv.ok) {
          return { error: srv.error || 'Failed to resend Admin OTP.' };
        }
        return {
          error: null,
          maskedDestination: srv.data?.maskedDestination,
          deliveredVia: srv.data?.deliveredVia,
        };
      } catch (err: unknown) {
        return { error: err instanceof Error ? err.message : 'Failed to resend Admin OTP.' };
      }
    },
    []
  );

  const sendOtp = useCallback(
    async (
      identifier: string,
      channel: 'email' | 'sms' | 'whatsapp' = 'email',
      portal: 'customer' | 'dealer' = 'customer',
      purpose: 'recovery' | 'email_verification' = 'recovery'
    ): Promise<{ otp: string; error: string | null; message?: string; masked?: string }> => {
      try {
        const cleanId = identifier.trim().toLowerCase();
        if (!cleanId) return { otp: '', error: 'Please enter a valid registered email address.' };

        const res = await fetch('/api/auth/send-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: cleanId, channel, portal, type: purpose }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          return { otp: '', error: data?.error || 'Failed to send verification code.' };
        }
        return {
          otp: '',
          error: null,
          message: data.message,
        };
      } catch (err: unknown) {
        return { otp: '', error: err instanceof Error ? err.message : 'Failed to send OTP' };
      }
    },
    []
  );

  const resetPasswordWithOtp = useCallback(
    async (
      identifier: string,
      enteredOtp: string,
      newPassword: string,
      portal: 'customer' | 'dealer' = 'customer',
      verifiedResetToken?: string
    ): Promise<{ error: string | null }> => {
      try {
        const cleanId = identifier.trim().toLowerCase();
        let resetToken = verifiedResetToken || '';

        if (!resetToken) {
          const verifyRes = await fetch('/api/auth/verify-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              identifier: cleanId,
              otp: enteredOtp,
              portal,
              type: 'recovery',
            }),
          });
          const verifyData = await verifyRes.json().catch(() => ({}));
          if (!verifyRes.ok || !verifyData.success || !verifyData.resetToken) {
            return { error: verifyData?.error || 'Invalid or expired verification code.' };
          }
          resetToken = verifyData.resetToken;
        }

        const resetRes = await fetch('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifier: cleanId,
            resetToken,
            newPassword,
            portal,
          }),
        });
        const resetData = await resetRes.json().catch(() => ({}));
        if (!resetRes.ok || !resetData.success) {
          return { error: resetData?.error || 'Failed to reset password.' };
        }
        return { error: null };
      } catch (err: unknown) {
        return { error: err instanceof Error ? err.message : 'Failed to reset password' };
      }
    },
    []
  );

  const refreshCustomer = useCallback(async () => {
    const next = readStoredCustomer();
    setCustomer(next);
    notifyCustomerAuthChanged(next);
  }, []);

  /**
   * Independent logout: clears ONLY the specified portal's storage & server cookie.
   * Sibling portals always remain signed in.
   */
  const signOut = useCallback(async (portal: UserRole) => {
    if (portal === 'customer') {
      localStorage.removeItem(STORAGE_KEYS.customerSession);
      localStorage.removeItem(STORAGE_KEYS.legacyCustomer);
      setCustomer(null);
      notifyCustomerAuthChanged(null);
      await clearServerSessionCookie('customer');
      return;
    }

    if (portal === 'dealer') {
      localStorage.removeItem(STORAGE_KEYS.dealerSession);
      localStorage.removeItem(STORAGE_KEYS.legacyDealerId);
      setDealer(null);
      await clearServerSessionCookie('dealer');
      return;
    }

    if (portal === 'admin') {
      localStorage.removeItem(STORAGE_KEYS.adminSession);
      localStorage.removeItem(STORAGE_KEYS.legacyAdmin);
      setAdmin(null);
      await clearServerSessionCookie('admin');
      return;
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        customer,
        customerAuthenticated: Boolean(customer),
        dealer,
        dealerAuthenticated: Boolean(dealer),
        admin,
        adminAuthenticated: Boolean(admin),
        loading,
        signIn,
        resendAdminOtp,
        signOut,
        signUpCustomer,
        signInWithGoogle,
        sendOtp,
        resetPasswordWithOtp,
        refreshCustomer,
        updateCustomerProfile,
        updateDealerProfile,
        changePassword,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
