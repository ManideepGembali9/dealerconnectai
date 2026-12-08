import { NextResponse } from 'next/server';
import { getPinCentroid } from '@/lib/geo';
import { getResolvedPortalAuth } from '@/lib/server-auth';
import { getServerDb } from '@/lib/server-db';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import type { Dealer, Product } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

type ResolvedLocationPayload = {
  pinCode: string | null;
  city: string | null;
  label: string | null;
  lat: number | null;
  lng: number | null;
  source: 'supabase_profile' | 'customer_state' | 'none';
};

type SupabaseDealerRow = {
  id: string;
  shop_name: string;
  owner_name?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  address?: string | null;
  village?: string | null;
  city?: string | null;
  district?: string | null;
  state?: string | null;
  pin_code?: string | null;
  gst_number?: string | null;
  logo_url?: string | null;
  banner_url?: string | null;
  map_lat?: number | null;
  map_lng?: number | null;
  working_hours?: Record<string, string> | null;
  rating?: number | null;
  rating_count?: number | null;
  status?: Dealer['status'] | null;
  business_category_id?: string | null;
  delivery_available?: boolean | null;
  pickup_available?: boolean | null;
  home_delivery_radius_km?: number | null;
  product_count?: number | null;
  view_count?: number | null;
  created_at?: string | null;
  approved_at?: string | null;
};

type SupabaseProductRow = {
  id: string;
  dealer_id?: string | null;
  name: string;
  slug?: string | null;
  brand_id?: string | null;
  category_id?: string | null;
  subcategory_id?: string | null;
  model?: string | null;
  sku?: string | null;
  barcode?: string | null;
  description?: string | null;
  specifications?: Record<string, string> | null;
  features?: string[] | null;
  price: number;
  discount_price?: number | null;
  color?: string | null;
  size?: string | null;
  weight?: string | null;
  material?: string | null;
  warranty?: string | null;
  delivery_available?: boolean | null;
  pickup_available?: boolean | null;
  return_policy?: string | null;
  tags?: string[] | null;
  images?: string[] | null;
  video_url?: string | null;
  stock_qty?: number | null;
  stock_status?: Product['stock_status'] | null;
  is_featured?: boolean | null;
  is_trending?: boolean | null;
  is_master?: boolean | null;
  is_active?: boolean | null;
  variants?: Product['variants'] | null;
  view_count?: number | null;
  search_count?: number | null;
  ai_verified?: boolean | null;
  ai_description?: string | null;
  ai_tags?: string[] | null;
  moderation_status?: Product['moderation_status'] | null;
  rating?: number | null;
  rating_count?: number | null;
  created_at?: string | null;
};

type SupabaseInventoryRow = {
  id: string;
  dealer_id: string;
  product_id: string;
  price: number;
  discount_price?: number | null;
  stock_qty?: number | null;
  stock_status?: Product['stock_status'] | null;
  warranty?: string | null;
  images?: string[] | null;
  moderation_status?: Product['moderation_status'] | null;
  is_active?: boolean | null;
};

type SupabaseReviewRow = {
  dealer_id?: string | null;
  rating?: number | null;
};

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeProductName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * GET /api/compare?ids=id1,id2...&catalog=1
 * Returns real product, shop, shop rating, and customer saved location data
 * aggregated from Supabase (when populated) and verified server store records.
 * Never fabricates prices, ratings, or distances.
 */
export async function GET(request: Request) {
  try {
    const auth = await getResolvedPortalAuth(request);
    const { searchParams } = new URL(request.url);
    const rawIds = searchParams.get('ids') || '';
    const includeCatalog = searchParams.get('catalog') === '1';

    const requestedIds = Array.from(
      new Set(
        rawIds
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    ).slice(0, 4);

    const supabaseClient =
      createSupabaseAdminClient() || (await createSupabaseServerClient());
    const db = getServerDb();

    // 1. Resolve Customer Selected Location strictly from real Supabase profile or customer_state
    let customerLocation: ResolvedLocationPayload = {
      pinCode: null,
      city: null,
      label: null,
      lat: null,
      lng: null,
      source: 'none',
    };

    if (auth.customer && supabaseClient) {
      try {
        const { data: profileRow } = await supabaseClient
          .from('customer_profiles')
          .select('pin_code, preferred_city, preferred_location')
          .eq('id', auth.customer.sub)
          .maybeSingle();

        if (profileRow) {
          const prefLoc =
            profileRow.preferred_location && typeof profileRow.preferred_location === 'object'
              ? (profileRow.preferred_location as Record<string, unknown>)
              : {};
          const pin =
            (typeof prefLoc.pin_code === 'string' && prefLoc.pin_code.trim()) ||
            (typeof profileRow.pin_code === 'string' && profileRow.pin_code.trim()) ||
            null;
          const city =
            (typeof prefLoc.city === 'string' && prefLoc.city.trim()) ||
            (typeof profileRow.preferred_city === 'string' && profileRow.preferred_city.trim()) ||
            null;
          let lat = toFiniteNumber(prefLoc.lat);
          let lng = toFiniteNumber(prefLoc.lng);

          if ((lat === null || lng === null) && pin) {
            const centroid = getPinCentroid(pin);
            if (centroid) {
              lat = centroid.lat;
              lng = centroid.lng;
            }
          }

          if (pin || city || (lat !== null && lng !== null)) {
            customerLocation = {
              pinCode: pin,
              city,
              label:
                city && pin
                  ? `${city}, ${pin}`
                  : city || (pin ? `PIN ${pin}` : null),
              lat,
              lng,
              source: 'supabase_profile',
            };
          }
        }
      } catch {
        // Ignore profile lookup issues cleanly without fabricating location
      }
    }

    if (customerLocation.source === 'none' && auth.customer) {
      const custState = db.customerStates[auth.customer.sub];
      if (custState?.location) {
        let lat = toFiniteNumber(custState.location.lat);
        let lng = toFiniteNumber(custState.location.lng);
        const pin = custState.location.pinCode || null;
        if ((lat === null || lng === null) && pin) {
          const centroid = getPinCentroid(pin);
          if (centroid) {
            lat = centroid.lat;
            lng = centroid.lng;
          }
        }
        if (pin || custState.location.label || (lat !== null && lng !== null)) {
          customerLocation = {
            pinCode: pin,
            city: custState.location.label || null,
            label: custState.location.label || (pin ? `PIN ${pin}` : null),
            lat,
            lng,
            source: 'customer_state',
          };
        }
      }
    }

    if (requestedIds.length === 0 && !includeCatalog) {
      return NextResponse.json(
        {
          items: [],
          customerLocation,
          dealers: [],
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    // 2. Load real Dealers, Products, Inventory, and Reviews from Supabase (if available)
    const dealerMap = new Map<string, Dealer>();
    const productMap = new Map<string, Product>();
    const reviewTotalsByDealer = new Map<string, { sum: number; count: number }>();
    const inventoryOffers: Array<{
      productId: string;
      dealerId: string;
      price: number;
      discountPrice: number | null;
      stockQty: number;
      stockStatus: Product['stock_status'];
      warranty: string | null;
      images: string[];
    }> = [];

    if (supabaseClient) {
      try {
        const [dealersRes, productsRes, invRes, reviewsRes] = await Promise.all([
          supabaseClient.from('dealers').select('*').eq('status', 'approved').limit(300),
          supabaseClient
            .from('products')
            .select('*')
            .eq('is_active', true)
            .eq('moderation_status', 'approved')
            .limit(400),
          supabaseClient
            .from('dealer_inventory')
            .select('*')
            .eq('is_active', true)
            .eq('moderation_status', 'approved')
            .limit(400),
          supabaseClient.from('reviews').select('dealer_id, rating').limit(1000),
        ]);

        if (Array.isArray(reviewsRes.data)) {
          for (const row of reviewsRes.data as SupabaseReviewRow[]) {
            if (!row.dealer_id) continue;
            const ratingVal = toFiniteNumber(row.rating);
            if (ratingVal === null || ratingVal <= 0) continue;
            const prev = reviewTotalsByDealer.get(row.dealer_id) || { sum: 0, count: 0 };
            reviewTotalsByDealer.set(row.dealer_id, {
              sum: prev.sum + ratingVal,
              count: prev.count + 1,
            });
          }
        }

        if (Array.isArray(dealersRes.data)) {
          for (const d of dealersRes.data as SupabaseDealerRow[]) {
            const agg = reviewTotalsByDealer.get(d.id);
            const rating = agg
              ? Number((agg.sum / agg.count).toFixed(1))
              : (toFiniteNumber(d.rating) ?? 0);
            const ratingCount = agg ? agg.count : (Number(d.rating_count) || 0);

            dealerMap.set(d.id, {
              id: d.id,
              shop_name: d.shop_name,
              description: null,
              owner_name: d.owner_name || '',
              email: d.email || '',
              phone: d.phone || '',
              whatsapp: d.whatsapp ?? null,
              address: d.address || '',
              village: d.village ?? null,
              city: d.city || '',
              district: d.district || '',
              state: d.state || '',
              pin_code: d.pin_code || '',
              gst_number: d.gst_number ?? null,
              logo_url: d.logo_url ?? null,
              banner_url: d.banner_url ?? null,
              map_lat: toFiniteNumber(d.map_lat),
              map_lng: toFiniteNumber(d.map_lng),
              working_hours: d.working_hours || {},
              rating,
              rating_count: ratingCount,
              status: d.status || 'approved',
              auth_user_id: null,
              business_category_id: d.business_category_id ?? null,
              delivery_available: d.delivery_available !== false,
              pickup_available: d.pickup_available !== false,
              home_delivery_radius_km: Number(d.home_delivery_radius_km) || 10,
              product_count: Number(d.product_count) || 0,
              view_count: Number(d.view_count) || 0,
              created_at: d.created_at || new Date().toISOString(),
              updated_at: null,
              approved_at: d.approved_at ?? null,
            });
          }
        }

        if (Array.isArray(productsRes.data)) {
          for (const p of productsRes.data as SupabaseProductRow[]) {
            const price = toFiniteNumber(p.price);
            if (price === null || price <= 0) continue;
            const discountPrice = toFiniteNumber(p.discount_price);
            const dealer = p.dealer_id ? dealerMap.get(p.dealer_id) ?? null : null;

            productMap.set(p.id, {
              id: p.id,
              dealer_id: p.dealer_id ?? null,
              name: p.name,
              title: p.name,
              slug: p.slug || p.id,
              brand_id: p.brand_id ?? null,
              category_id: p.category_id ?? null,
              subcategory_id: p.subcategory_id ?? null,
              model: p.model ?? null,
              sku: p.sku ?? null,
              barcode: p.barcode ?? null,
              description: p.description ?? null,
              specifications: p.specifications || {},
              features: Array.isArray(p.features) ? p.features : [],
              price,
              discount_price: discountPrice,
              color: p.color ?? null,
              size: p.size ?? null,
              weight: p.weight ?? null,
              material: p.material ?? null,
              warranty: p.warranty ?? null,
              delivery_available: p.delivery_available !== false,
              pickup_available: p.pickup_available !== false,
              return_policy: p.return_policy ?? null,
              tags: Array.isArray(p.tags) ? p.tags : [],
              images: Array.isArray(p.images) ? p.images : [],
              video_url: p.video_url ?? null,
              stock_qty: typeof p.stock_qty === 'number' ? p.stock_qty : 1,
              stock_status: p.stock_status || 'in_stock',
              is_featured: Boolean(p.is_featured),
              is_trending: Boolean(p.is_trending),
              is_master: Boolean(p.is_master),
              is_active: p.is_active !== false,
              short_description: null,
              seo_title: null,
              seo_description: null,
              keywords: [],
              model_number: p.model ?? null,
              ai_confidence: 0,
              ai_status: 'approved',
              variants: p.variants || {},
              view_count: Number(p.view_count) || 0,
              search_count: Number(p.search_count) || 0,
              ai_verified: Boolean(p.ai_verified),
              ai_description: p.ai_description ?? null,
              ai_tags: Array.isArray(p.ai_tags) ? p.ai_tags : [],
              moderation_status: p.moderation_status || 'approved',
              rating: toFiniteNumber(p.rating) ?? 0,
              rating_count: Number(p.rating_count) || 0,
              created_at: p.created_at || new Date().toISOString(),
              dealer,
            });
          }
        }

        if (Array.isArray(invRes.data)) {
          for (const inv of invRes.data as SupabaseInventoryRow[]) {
            const price = toFiniteNumber(inv.price);
            if (price === null || price <= 0 || !inv.dealer_id || !inv.product_id) continue;
            inventoryOffers.push({
              productId: inv.product_id,
              dealerId: inv.dealer_id,
              price,
              discountPrice: toFiniteNumber(inv.discount_price),
              stockQty: typeof inv.stock_qty === 'number' ? inv.stock_qty : 1,
              stockStatus: inv.stock_status || 'in_stock',
              warranty: inv.warranty ?? null,
              images: Array.isArray(inv.images) ? inv.images : [],
            });
          }
        }
      } catch {
        // Fallback to server store below cleanly
      }
    }

    // 3. Merge live approved dealers & products from server store (when Supabase tables are empty or partially populated)
    for (const d of db.dealers) {
      if (d.status !== 'approved') continue;
      if (!dealerMap.has(d.id)) {
        const agg = reviewTotalsByDealer.get(d.id);
        dealerMap.set(
          d.id,
          agg
            ? {
                ...d,
                rating: Number((agg.sum / agg.count).toFixed(1)),
                rating_count: agg.count,
              }
            : d
        );
      }
    }

    for (const p of db.products) {
      if (!p.dealer_id) continue;
      if (p.moderation_status !== 'approved' || p.is_active === false) continue;
      if (!dealerMap.has(p.dealer_id)) continue;
      if (!productMap.has(p.id)) {
        productMap.set(p.id, {
          ...p,
          dealer: dealerMap.get(p.dealer_id) || p.dealer || null,
        });
      }
    }

    // Attach missing dealer objects onto any products
    for (const [pid, prod] of productMap.entries()) {
      if (!prod.dealer && prod.dealer_id && dealerMap.has(prod.dealer_id)) {
        productMap.set(pid, {
          ...prod,
          dealer: dealerMap.get(prod.dealer_id) || null,
        });
      }
    }

    const allProducts = Array.from(productMap.values());

    // 4. Resolve requested products + real matching multi-shop listings (ZERO fake entries)
    const primaryProducts = requestedIds
      .map((id) => productMap.get(id))
      .filter((p): p is Product => Boolean(p));

    const matchedShopProducts: Product[] = [];
    const seenKeys = new Set<string>();

    const pushUniqueEntry = (prod: Product) => {
      const key = `${prod.id}::${prod.dealer_id || 'none'}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      matchedShopProducts.push(prod);
    };

    for (const prod of primaryProducts) {
      pushUniqueEntry(prod);

      // Include genuine dealer_inventory entries for this exact product ID if another approved dealer carries it
      for (const inv of inventoryOffers) {
        if (inv.productId !== prod.id || inv.dealerId === prod.dealer_id) continue;
        const altDealer = dealerMap.get(inv.dealerId);
        if (!altDealer) continue;
        pushUniqueEntry({
          ...prod,
          id: prod.id,
          dealer_id: altDealer.id,
          dealer: altDealer,
          price: inv.price,
          discount_price: inv.discountPrice,
          stock_qty: inv.stockQty,
          stock_status: inv.stockStatus,
          warranty: inv.warranty || prod.warranty,
          images: inv.images.length > 0 ? inv.images : prod.images,
        });
      }

      // If comparing a single product and other real dealer listings match its master_product_id or exact name, surface those shops side-by-side
      if (primaryProducts.length === 1) {
        const targetNorm = normalizeProductName(prod.name || '');
        for (const candidate of allProducts) {
          if (candidate.id === prod.id) continue;
          const sameMaster =
            Boolean(prod.master_product_id) &&
            candidate.master_product_id === prod.master_product_id;
          const sameExactName =
            targetNorm.length > 3 &&
            normalizeProductName(candidate.name || '') === targetNorm;
          if ((sameMaster || sameExactName) && candidate.dealer_id !== prod.dealer_id) {
            pushUniqueEntry(candidate);
          }
        }
      }
    }

    return NextResponse.json(
      {
        items: matchedShopProducts.slice(0, 4),
        customerLocation,
        dealers: Array.from(dealerMap.values()),
        ...(includeCatalog ? { catalog: allProducts.slice(0, 150) } : {}),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to load comparison data';
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
