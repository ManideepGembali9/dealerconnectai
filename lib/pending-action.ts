'use client';

export type PendingCustomerAction =
  | {
      type: 'cart';
      productId: string;
      quantity?: number;
      selectedVariant?: string;
      redirect: string;
      createdAt: number;
    }
  | {
      type: 'wishlist';
      productId: string;
      redirect: string;
      createdAt: number;
    }
  | {
      type: 'compare';
      productId: string;
      redirect: string;
      createdAt: number;
    }
  | {
      type: 'save_dealer';
      dealerId: string;
      redirect: string;
      createdAt: number;
    }
  | {
      type: 'enquiry';
      dealerId: string;
      productId?: string;
      redirect: string;
      createdAt: number;
    };

const STORAGE_KEY = 'dc_pending_customer_action';
const MAX_AGE_MS = 30 * 60 * 1000;

export function savePendingCustomerAction(
  action:
    | { type: 'cart'; productId: string; quantity?: number; selectedVariant?: string; redirect: string }
    | { type: 'wishlist'; productId: string; redirect: string }
    | { type: 'compare'; productId: string; redirect: string }
    | { type: 'save_dealer'; dealerId: string; redirect: string }
    | { type: 'enquiry'; dealerId: string; productId?: string; redirect: string }
): void {
  if (typeof window === 'undefined') return;
  try {
    const payload = { ...action, createdAt: Date.now() };
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {}
}

export function peekPendingCustomerAction(): PendingCustomerAction | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingCustomerAction;
    if (!parsed?.createdAt || Date.now() - parsed.createdAt > MAX_AGE_MS) {
      sessionStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearPendingCustomerAction(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {}
}

export function buildCustomerLoginUrl(redirectPath: string): string {
  const safe =
    redirectPath &&
    redirectPath.startsWith('/') &&
    !redirectPath.startsWith('//') &&
    !redirectPath.startsWith('/admin') &&
    !redirectPath.startsWith('/dealer') &&
    !redirectPath.startsWith('/api')
      ? redirectPath
      : '/';
  return `/customer/login?redirect=${encodeURIComponent(safe)}`;
}
