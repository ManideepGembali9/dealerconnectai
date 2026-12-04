import { NextResponse } from 'next/server';
import { getResolvedPortalAuth, unauthorizedResponse } from '@/lib/server-auth';
import {
  getServerDb,
  mutateServerDb,
  type CustomerActivityState,
  type CustomerLocationState,
  type ServerDbState,
} from '@/lib/server-db';
import type { Product } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

function resolveCustomerKey(state: ServerDbState, authCustomer: { sub: string; email: string }): string {
  const emailLower = authCustomer.email.toLowerCase();
  const matched = state.customers.find(
    (c) => c.id === authCustomer.sub || c.email.toLowerCase() === emailLower
  );
  return matched?.id || authCustomer.sub;
}

function hydrateState(state: ServerDbState, raw: CustomerActivityState | undefined) {
  const safe: CustomerActivityState = raw || {
    wishlist: [],
    cart: [],
    compare: [],
    savedDealers: [],
    location: null,
    updatedAt: new Date().toISOString(),
  };

  const approvedDealerIds = new Set(
    state.dealers.filter((d) => d.status === 'approved').map((d) => d.id)
  );

  const hydratedCart = (safe.cart || [])
    .map((entry) => {
      const liveProd = state.products.find((p) => p.id === entry.productId);
      const baseProd = liveProd || entry.product;
      if (!baseProd) return null;
      if (liveProd && liveProd.moderation_status === 'rejected') return null;
      if (liveProd?.dealer_id && !approvedDealerIds.has(liveProd.dealer_id)) return null;
      const dealerObj =
        baseProd.dealer ||
        (baseProd.dealer_id ? state.dealers.find((d) => d.id === baseProd.dealer_id) ?? null : null);
      const hydratedProduct: Product = { ...baseProd, dealer: dealerObj };
      const maxQty =
        typeof hydratedProduct.stock_qty === 'number' && hydratedProduct.stock_qty > 0
          ? hydratedProduct.stock_qty
          : 99;
      const qty =
        hydratedProduct.stock_status === 'out_of_stock'
          ? entry.quantity
          : Math.max(1, Math.min(maxQty, entry.quantity));
      return {
        product: hydratedProduct,
        quantity: qty,
        selectedVariant: entry.selectedVariant,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  return {
    wishlist: Array.from(new Set(safe.wishlist || [])),
    cart: hydratedCart,
    compare: Array.from(new Set(safe.compare || [])).slice(0, 4),
    savedDealers: Array.from(new Set(safe.savedDealers || [])),
    location: safe.location || null,
    updatedAt: safe.updatedAt,
  };
}

export async function GET(request: Request) {
  const auth = await getResolvedPortalAuth(request);
  if (!auth.customer) {
    return unauthorizedResponse('Customer login required', 401);
  }
  const db = getServerDb();
  const key = resolveCustomerKey(db, auth.customer);
  const hydrated = hydrateState(db, db.customerStates[key]);
  return NextResponse.json({ state: hydrated }, { headers: NO_STORE_HEADERS });
}

export async function POST(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    if (!auth.customer) {
      return unauthorizedResponse('Customer login required', 401);
    }

    const body = await request.json();
    const action = typeof body?.action === 'string' ? body.action.trim() : '';
    const nowIso = new Date().toISOString();

    const resData = mutateServerDb((state, emit) => {
      const key = resolveCustomerKey(state, auth.customer!);
      const cur: CustomerActivityState = state.customerStates[key] || {
        wishlist: [],
        cart: [],
        compare: [],
        savedDealers: [],
        location: null,
        updatedAt: nowIso,
      };

      const next: CustomerActivityState = {
        wishlist: [...(cur.wishlist || [])],
        cart: [...(cur.cart || [])],
        compare: [...(cur.compare || [])],
        savedDealers: [...(cur.savedDealers || [])],
        location: cur.location || null,
        updatedAt: nowIso,
      };

      if (action === 'toggle_wishlist' && typeof body?.productId === 'string') {
        const pid = body.productId.trim();
        if (next.wishlist.includes(pid)) {
          next.wishlist = next.wishlist.filter((id) => id !== pid);
        } else {
          next.wishlist = Array.from(new Set([...next.wishlist, pid]));
        }
      } else if (action === 'toggle_compare' && typeof body?.productId === 'string') {
        const pid = body.productId.trim();
        if (next.compare.includes(pid)) {
          next.compare = next.compare.filter((id) => id !== pid);
        } else if (next.compare.length >= 4) {
          next.compare = [...next.compare.slice(1), pid];
        } else {
          next.compare = [...next.compare, pid];
        }
      } else if (action === 'clear_compare') {
        next.compare = [];
      } else if (action === 'toggle_saved_dealer' && typeof body?.dealerId === 'string') {
        const did = body.dealerId.trim();
        if (next.savedDealers.includes(did)) {
          next.savedDealers = next.savedDealers.filter((id) => id !== did);
        } else {
          next.savedDealers = Array.from(new Set([...next.savedDealers, did]));
        }
      } else if (action === 'add_to_cart' && typeof body?.productId === 'string') {
        const pid = body.productId.trim();
        const variant = typeof body?.selectedVariant === 'string' ? body.selectedVariant : undefined;
        const qty = Math.max(1, Number(body?.quantity || 1));
        const liveProd = state.products.find((p) => p.id === pid);
        if (!liveProd) {
          return { error: 'Product not found in store inventory', status: 404 as const };
        }
        if (
          liveProd.stock_status === 'out_of_stock' ||
          (typeof liveProd.stock_qty === 'number' && liveProd.stock_qty <= 0)
        ) {
          return { error: 'This product is currently out of stock', status: 400 as const };
        }
        const maxQty =
          typeof liveProd.stock_qty === 'number' && liveProd.stock_qty > 0 ? liveProd.stock_qty : 99;
        const idx = next.cart.findIndex(
          (item) => item.productId === pid && item.selectedVariant === variant
        );
        if (idx >= 0) {
          next.cart[idx] = {
            ...next.cart[idx],
            quantity: Math.min(maxQty, next.cart[idx].quantity + qty),
            product: liveProd,
          };
        } else {
          next.cart.push({
            productId: pid,
            quantity: Math.min(maxQty, qty),
            selectedVariant: variant,
            product: liveProd,
          });
        }
      } else if (action === 'update_cart_qty' && typeof body?.productId === 'string') {
        const pid = body.productId.trim();
        const variant = typeof body?.selectedVariant === 'string' ? body.selectedVariant : undefined;
        const qty = Number(body?.quantity ?? 0);
        if (qty <= 0) {
          next.cart = next.cart.filter((item) =>
            variant !== undefined
              ? !(item.productId === pid && item.selectedVariant === variant)
              : item.productId !== pid
          );
        } else {
          next.cart = next.cart.map((item) => {
            const matches =
              variant !== undefined
                ? item.productId === pid && item.selectedVariant === variant
                : item.productId === pid;
            if (!matches) return item;
            const liveProd = state.products.find((p) => p.id === pid);
            const maxQty =
              typeof liveProd?.stock_qty === 'number' && liveProd.stock_qty > 0
                ? liveProd.stock_qty
                : 99;
            return { ...item, quantity: Math.max(1, Math.min(maxQty, qty)) };
          });
        }
      } else if (action === 'remove_from_cart' && typeof body?.productId === 'string') {
        const pid = body.productId.trim();
        const variant = typeof body?.selectedVariant === 'string' ? body.selectedVariant : undefined;
        next.cart = next.cart.filter((item) =>
          variant !== undefined
            ? !(item.productId === pid && item.selectedVariant === variant)
            : item.productId !== pid
        );
      } else if (action === 'clear_cart') {
        next.cart = [];
      } else if (action === 'set_location' && body?.location) {
        const loc = body.location as CustomerLocationState;
        next.location = {
          pinCode: loc.pinCode || null,
          label: loc.label || null,
          lat: typeof loc.lat === 'number' ? loc.lat : null,
          lng: typeof loc.lng === 'number' ? loc.lng : null,
        };
        const cIdx = state.customers.findIndex((c) => c.id === key);
        if (cIdx >= 0) {
          state.customers[cIdx] = {
            ...state.customers[cIdx],
            pin_code: next.location.pinCode || state.customers[cIdx].pin_code,
            preferred_city: next.location.label || state.customers[cIdx].preferred_city,
            preferred_location: {
              ...(state.customers[cIdx].preferred_location || {}),
              pin_code: next.location.pinCode,
              city: next.location.label,
              lat: next.location.lat,
              lng: next.location.lng,
            },
            updated_at: nowIso,
          };
        }
      } else if (action === 'replace_all') {
        if (Array.isArray(body?.wishlist)) {
          next.wishlist = Array.from(
            new Set<string>(body.wishlist.filter((x: unknown): x is string => typeof x === 'string'))
          );
        }
        if (Array.isArray(body?.compare)) {
          next.compare = Array.from(
            new Set<string>(body.compare.filter((x: unknown): x is string => typeof x === 'string'))
          ).slice(0, 4);
        }
        if (Array.isArray(body?.savedDealers)) {
          next.savedDealers = Array.from(
            new Set<string>(body.savedDealers.filter((x: unknown): x is string => typeof x === 'string'))
          );
        }
        if (Array.isArray(body?.cart)) {
          next.cart = body.cart
            .filter((item: any) => item?.productId || item?.product?.id)
            .map((item: any) => ({
              productId: String(item.productId || item.product.id),
              quantity: Math.max(1, Number(item.quantity || 1)),
              selectedVariant: typeof item.selectedVariant === 'string' ? item.selectedVariant : undefined,
              product: item.product,
            }));
        }
        if (body?.location) {
          next.location = body.location;
        }
      } else {
        return { error: 'Unsupported customer state action', status: 400 as const };
      }

      state.customerStates[key] = next;
      emit({
        topic: 'customer_state',
        action: 'updated',
        recordId: key,
        customerId: key,
        customerEmail: auth.customer!.email,
        recipientRole: 'customer',
      });
      return { state: hydrateState(state, next), status: 200 as const };
    });

    if ('error' in resData) {
      return NextResponse.json({ error: resData.error }, { status: resData.status, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ state: resData.state }, { headers: NO_STORE_HEADERS });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to update customer state';
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
