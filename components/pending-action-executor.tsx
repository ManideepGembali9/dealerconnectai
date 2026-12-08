'use client';

import { useEffect, useRef } from 'react';
import { useAuth } from '@/lib/auth';
import { useApp } from '@/lib/providers';
import { fetchProductById } from '@/lib/data';
import {
  clearPendingCustomerAction,
  peekPendingCustomerAction,
} from '@/lib/pending-action';

/**
 * Automatically executes a customer's queued protected action (Cart, Wishlist,
 * Compare, Save Shop) once right after authentication succeeds.
 */
export function PendingActionExecutor() {
  const { customer, customerAuthenticated, loading: authLoading } = useAuth();
  const { addToCart, toggleWishlist, wishlist, toggleCompare, compare, toggleSavedDealer, savedDealers } =
    useApp();
  const executingRef = useRef(false);

  useEffect(() => {
    if (authLoading || !customerAuthenticated || !customer || executingRef.current) return;
    const pending = peekPendingCustomerAction();
    if (!pending || pending.type === 'enquiry') return;

    executingRef.current = true;
    (async () => {
      try {
        if (pending.type === 'cart') {
          const prod = await fetchProductById(pending.productId);
          if (prod) {
            addToCart(prod, pending.quantity || 1, pending.selectedVariant);
          }
        } else if (pending.type === 'wishlist') {
          if (!wishlist.includes(pending.productId)) {
            toggleWishlist(pending.productId);
          }
        } else if (pending.type === 'compare') {
          if (!compare.includes(pending.productId)) {
            toggleCompare(pending.productId);
          }
        } else if (pending.type === 'save_dealer') {
          if (!savedDealers.includes(pending.dealerId)) {
            toggleSavedDealer(pending.dealerId);
          }
        }
      } finally {
        clearPendingCustomerAction();
        executingRef.current = false;
      }
    })();
  }, [
    authLoading,
    customerAuthenticated,
    customer,
    addToCart,
    toggleWishlist,
    wishlist,
    toggleCompare,
    compare,
    toggleSavedDealer,
    savedDealers,
  ]);

  return null;
}
