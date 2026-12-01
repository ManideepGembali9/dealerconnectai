'use client';

import { useEffect, useRef } from 'react';
import { useAuth } from '@/lib/auth';
import { useApp } from '@/lib/providers';
import { fetchProductById } from '@/lib/data';
import {
  clearPendingCustomerAction,
  peekPendingCustomerAction,
} from '@/lib/pending-action';
import { toast } from 'sonner';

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
            const added = addToCart(prod, pending.quantity || 1, pending.selectedVariant);
            if (added) {
              toast.success(`${prod.name.slice(0, 28)} added to Cart`);
            }
          }
        } else if (pending.type === 'wishlist') {
          if (!wishlist.includes(pending.productId)) {
            toggleWishlist(pending.productId);
            toast.success('Added to Wishlist');
          }
        } else if (pending.type === 'compare') {
          if (!compare.includes(pending.productId)) {
            toggleCompare(pending.productId);
            toast.success('Added to Compare');
          }
        } else if (pending.type === 'save_dealer') {
          if (!savedDealers.includes(pending.dealerId)) {
            toggleSavedDealer(pending.dealerId);
            toast.success('Shop saved to your account');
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
