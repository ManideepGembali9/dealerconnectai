'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  GitCompare,
  LocateFixed,
  MapPin,
  PackageOpen,
  Plus,
  Search,
  Star,
  Store,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { formatINR as formatPrice, getDiscountPercent as discountPercent } from '@/lib/format';
import { formatDistance, getPinCentroid, haversineKm, isValidIndianPin } from '@/lib/geo';
import { useAuth } from '@/lib/auth';
import { useApp } from '@/lib/providers';
import { useRealtimeSync } from '@/lib/realtime-client';
import type { Dealer, Product } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

type ApiCompareResponse = {
  items: Product[];
  dealers: Dealer[];
  catalog?: Product[];
  customerLocation?: {
    pinCode: string | null;
    city: string | null;
    label: string | null;
    lat: number | null;
    lng: number | null;
    source: string;
  };
};

type CompareEntry = {
  key: string;
  product: Product;
  dealer: Dealer | null;
  effectivePrice: number;
  discountPct: number;
  distanceKm: number | null;
  shopRating: number | null;
  shopRatingCount: number;
};

function effectivePrice(p: Product): number {
  return p.discount_price && p.discount_price > 0 && p.discount_price < p.price
    ? p.discount_price
    : p.price;
}

export function CompareClient() {
  const { compare, toggleCompare, clearCompare, location, setLocation } = useApp();
  const { customer, customerAuthenticated, updateCustomerProfile } = useAuth();

  const [urlIds, setUrlIds] = useState<string[]>([]);
  const [urlReady, setUrlReady] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [dealerMap, setDealerMap] = useState<Record<string, Dealer>>({});
  const [serverLocation, setServerLocation] = useState<{
    pinCode: string | null;
    label: string | null;
    lat: number | null;
    lng: number | null;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [showSpecs, setShowSpecs] = useState(false);
  const loadSeqRef = useRef(0);

  // Inline compact location editor state
  const [locEditorOpen, setLocEditorOpen] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [savingLoc, setSavingLoc] = useState(false);
  const [locError, setLocError] = useState<string | null>(null);

  // Add Product Picker Dialog State
  const [pickerOpen, setPickerOpen] = useState(false);
  const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');

  // Optional ?ids=id1,id2 query parameter
  useEffect(() => {
    if (typeof window === 'undefined') {
      setUrlReady(true);
      return;
    }
    const raw = new URLSearchParams(window.location.search).get('ids');
    if (raw) {
      const parsed = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4);
      setUrlIds(parsed);
    }
    setUrlReady(true);
  }, []);

  const activeIds = useMemo(() => {
    const merged: string[] = [];
    for (const id of [...compare, ...urlIds]) {
      if (id && !merged.includes(id) && merged.length < 4) {
        merged.push(id);
      }
    }
    return merged;
  }, [compare, urlIds]);

  const loadCompared = useCallback(async () => {
    if (!urlReady) return;
    const reqId = ++loadSeqRef.current;
    try {
      const params = new URLSearchParams();
      if (activeIds.length > 0) {
        params.set('ids', activeIds.join(','));
      }
      const res = await fetch(`/api/compare?${params.toString()}`, {
        credentials: 'include',
        cache: 'no-store',
      });
      if (reqId !== loadSeqRef.current) return;
      if (!res.ok) {
        setProducts([]);
        return;
      }
      const data = (await res.json()) as ApiCompareResponse;
      if (reqId !== loadSeqRef.current) return;
      const dMap: Record<string, Dealer> = {};
      for (const d of data.dealers || []) {
        dMap[d.id] = d;
      }
      setDealerMap(dMap);
      setProducts(Array.isArray(data.items) ? data.items : []);
      if (data.customerLocation && data.customerLocation.source !== 'none') {
        setServerLocation({
          pinCode: data.customerLocation.pinCode,
          label: data.customerLocation.label,
          lat: data.customerLocation.lat,
          lng: data.customerLocation.lng,
        });
      }
    } catch {
      if (reqId === loadSeqRef.current) {
        setProducts([]);
      }
    } finally {
      if (reqId === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [activeIds, urlReady]);

  useRealtimeSync(['products', 'dealers', 'reviews', 'customer_state'], () => loadCompared(), {
    onReconnect: () => loadCompared(),
  });

  useEffect(() => {
    setLoading(true);
    loadCompared();
  }, [loadCompared]);

  // Resolve customer selected location ONLY from real selected location / Supabase customer profile (never fake defaults)
  const resolvedLocation = useMemo(() => {
    if (location.lat != null && location.lng != null) {
      return {
        pinCode: location.pinCode,
        label: location.label || (location.pinCode ? `PIN ${location.pinCode}` : 'Current Location'),
        lat: location.lat,
        lng: location.lng,
      };
    }

    if (location.pinCode) {
      const c = getPinCentroid(location.pinCode);
      if (c) {
        return {
          pinCode: location.pinCode,
          label: location.label || c.label || `PIN ${location.pinCode}`,
          lat: c.lat,
          lng: c.lng,
        };
      }
    }

    if (serverLocation && serverLocation.lat != null && serverLocation.lng != null) {
      return serverLocation;
    }

    if (customer) {
      const pref = (customer.preferred_location || {}) as Record<string, unknown>;
      const lat = typeof pref.lat === 'number' && Number.isFinite(pref.lat) ? pref.lat : null;
      const lng = typeof pref.lng === 'number' && Number.isFinite(pref.lng) ? pref.lng : null;
      const pin =
        (typeof pref.pin_code === 'string' && pref.pin_code.trim()) ||
        customer.pin_code ||
        null;
      if (lat != null && lng != null) {
        return {
          pinCode: pin,
          label: customer.preferred_city || (pin ? `PIN ${pin}` : 'Saved Location'),
          lat,
          lng,
        };
      }
      if (pin) {
        const c = getPinCentroid(pin);
        if (c) {
          return {
            pinCode: pin,
            label: customer.preferred_city || c.label || `PIN ${pin}`,
            lat: c.lat,
            lng: c.lng,
          };
        }
      }
    }

    return {
      pinCode: location.pinCode || serverLocation?.pinCode || customer?.pin_code || null,
      label: location.label || serverLocation?.label || customer?.preferred_city || null,
      lat: null as number | null,
      lng: null as number | null,
    };
  }, [location, serverLocation, customer]);

  // If location has a PIN code without cached coordinates, resolve real coordinates once via /api/pincode
  useEffect(() => {
    const pin = resolvedLocation.pinCode;
    if (!pin || !isValidIndianPin(pin) || (resolvedLocation.lat != null && resolvedLocation.lng != null)) {
      return;
    }
    let active = true;
    fetch(`/api/pincode?pin=${encodeURIComponent(pin)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data?.found) return;
        if (typeof data.lat === 'number' && typeof data.lng === 'number') {
          setLocation({
            pinCode: pin,
            label: data.label || data.city || `PIN ${pin}`,
            lat: data.lat,
            lng: data.lng,
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [resolvedLocation.pinCode, resolvedLocation.lat, resolvedLocation.lng, setLocation]);

  const persistSelectedLocation = async (next: {
    pinCode: string | null;
    label: string;
    city?: string;
    lat: number | null;
    lng: number | null;
  }) => {
    setLocation({
      pinCode: next.pinCode,
      label: next.label,
      lat: next.lat,
      lng: next.lng,
    });
    if (customerAuthenticated && customer) {
      await updateCustomerProfile({
        pin_code: next.pinCode || customer.pin_code,
        preferred_city: next.city || next.label,
        preferred_location: {
          ...(customer.preferred_location || {}),
          pin_code: next.pinCode,
          city: next.city || next.label,
          lat: next.lat,
          lng: next.lng,
        },
      }).catch(() => {});
    }
    setLocError(null);
    setLocEditorOpen(false);
  };

  const handleApplyPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocError(null);
    const cleanPin = pinInput.replace(/\D/g, '').slice(0, 6);
    if (!isValidIndianPin(cleanPin)) {
      setLocError('Please enter a valid 6-digit Indian PIN code.');
      return;
    }
    setSavingLoc(true);
    try {
      const res = await fetch(`/api/pincode?pin=${encodeURIComponent(cleanPin)}`, {
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      const centroid = getPinCentroid(cleanPin);
      const lat =
        typeof data?.lat === 'number' ? data.lat : (centroid?.lat ?? null);
      const lng =
        typeof data?.lng === 'number' ? data.lng : (centroid?.lng ?? null);
      const label = data?.label || data?.city || centroid?.label || `PIN ${cleanPin}`;
      await persistSelectedLocation({
        pinCode: cleanPin,
        label,
        city: data?.city || centroid?.city || label,
        lat,
        lng,
      });
    } catch {
      const centroid = getPinCentroid(cleanPin);
      await persistSelectedLocation({
        pinCode: cleanPin,
        label: centroid?.label || `PIN ${cleanPin}`,
        city: centroid?.city || `PIN ${cleanPin}`,
        lat: centroid?.lat ?? null,
        lng: centroid?.lng ?? null,
      });
    } finally {
      setSavingLoc(false);
    }
  };

  const handleUseGps = () => {
    setLocError(null);
    if (!navigator.geolocation) {
      setLocError('Geolocation is not supported by your browser.');
      return;
    }
    setSavingLoc(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        try {
          const res = await fetch(
            `/api/pincode?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
            { cache: 'no-store' }
          );
          const data = await res.json().catch(() => ({}));
          await persistSelectedLocation({
            pinCode: typeof data?.pinCode === 'string' ? data.pinCode : resolvedLocation.pinCode,
            label: data?.label || `GPS (${lat.toFixed(3)}, ${lng.toFixed(3)})`,
            city: data?.city || 'Live GPS Location',
            lat,
            lng,
          });
        } catch {
          await persistSelectedLocation({
            pinCode: resolvedLocation.pinCode,
            label: `GPS (${lat.toFixed(3)}, ${lng.toFixed(3)})`,
            city: 'Live GPS Location',
            lat,
            lng,
          });
        } finally {
          setSavingLoc(false);
        }
      },
      () => {
        setSavingLoc(false);
        setLocError('Location permission denied. Enter your PIN code instead.');
      },
      { timeout: 8000, enableHighAccuracy: true }
    );
  };

  const computeDistanceToDealer = useCallback(
    (d: Dealer | null): number | null => {
      if (
        !d ||
        resolvedLocation.lat == null ||
        resolvedLocation.lng == null ||
        d.map_lat == null ||
        d.map_lng == null
      ) {
        return null;
      }
      return haversineKm(resolvedLocation.lat, resolvedLocation.lng, d.map_lat, d.map_lng);
    },
    [resolvedLocation.lat, resolvedLocation.lng]
  );

  // Build normalized entries with real price, real distance, and real shop rating
  const entries = useMemo<CompareEntry[]>(() => {
    return products.map((p) => {
      const dealer =
        p.dealer || (p.dealer_id ? dealerMap[p.dealer_id] ?? null : null);
      const price = effectivePrice(p);
      const pct = discountPercent(p.price, p.discount_price);
      const distanceKm = computeDistanceToDealer(dealer);
      const rawRating = dealer?.rating != null ? Number(dealer.rating) : 0;
      const ratingCount = dealer?.rating_count != null ? Number(dealer.rating_count) : 0;
      const shopRating = Number.isFinite(rawRating) && rawRating > 0 ? rawRating : null;

      return {
        key: `${p.id}::${dealer?.id || 'none'}`,
        product: p,
        dealer,
        effectivePrice: price,
        discountPct: pct,
        distanceKm,
        shopRating,
        shopRatingCount: ratingCount,
      };
    });
  }, [products, dealerMap, computeDistanceToDealer]);

  // Highlight winners strictly when 2+ compared entries exist and real data is available
  const highlights = useMemo(() => {
    if (entries.length < 2) {
      return {
        minPrice: null as number | null,
        minDistance: null as number | null,
        maxRating: null as number | null,
      };
    }

    const validPrices = entries.map((e) => e.effectivePrice).filter((p) => p > 0);
    const minPrice = validPrices.length > 0 ? Math.min(...validPrices) : null;

    const validDistances = entries
      .map((e) => e.distanceKm)
      .filter((d): d is number => d !== null && Number.isFinite(d));
    const minDistance = validDistances.length >= 2 ? Math.min(...validDistances) : null;

    const validRatings = entries
      .map((e) => e.shopRating)
      .filter((r): r is number => r !== null && r > 0);
    const maxRating = validRatings.length > 0 ? Math.max(...validRatings) : null;

    return { minPrice, minDistance, maxRating };
  }, [entries]);

  const specKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const e of entries) {
      if (e.product.specifications && typeof e.product.specifications === 'object') {
        Object.keys(e.product.specifications).forEach((k) => {
          if (k.trim()) keys.add(k);
        });
      }
    }
    return Array.from(keys);
  }, [entries]);

  const openPicker = async () => {
    setPickerOpen(true);
    if (catalogProducts.length > 0) return;
    setCatalogLoading(true);
    try {
      const res = await fetch('/api/compare?catalog=1', {
        credentials: 'include',
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as ApiCompareResponse;
        setCatalogProducts(Array.isArray(data.catalog) ? data.catalog : []);
        if (Array.isArray(data.dealers) && data.dealers.length > 0) {
          setDealerMap((prev) => {
            const next = { ...prev };
            for (const d of data.dealers) next[d.id] = d;
            return next;
          });
        }
      }
    } catch {
      setCatalogProducts([]);
    } finally {
      setCatalogLoading(false);
    }
  };

  const handleSelectProduct = (id: string) => {
    if (activeIds.includes(id)) {
      if (compare.includes(id)) toggleCompare(id);
      setUrlIds((prev) => prev.filter((x) => x !== id));
      return;
    }
    if (activeIds.length >= 4) return;
    if (!compare.includes(id)) {
      toggleCompare(id);
    }
  };

  const handleRemoveProduct = (id: string) => {
    const baseId = id.includes('--') ? id.split('--')[0] : id;
    if (compare.includes(baseId)) {
      toggleCompare(baseId);
    }
    if (compare.includes(id)) {
      toggleCompare(id);
    }
    setUrlIds((prev) => prev.filter((x) => x !== id && x !== baseId));
  };

  const handleClearAll = () => {
    clearCompare();
    setUrlIds([]);
  };

  const filteredCatalog = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const matched = q
      ? catalogProducts.filter((p) => {
          const name = (p.name || p.title || '').toLowerCase();
          const shop = (p.dealer?.shop_name || '').toLowerCase();
          const brand = (p.brand?.name || '').toLowerCase();
          const model = (p.model || '').toLowerCase();
          return name.includes(q) || shop.includes(q) || brand.includes(q) || model.includes(q);
        })
      : catalogProducts;
    return matched.slice(0, 40);
  }, [catalogProducts, pickerQuery]);

  const twoOrFewer = entries.length > 0 && entries.length <= 2;

  return (
    <div className="w-full overflow-x-hidden bg-background text-foreground pb-20 md:pb-8">
      <div className="mx-auto max-w-5xl px-3 pt-2.5 sm:px-5 sm:pt-4 space-y-2.5">
        {/* Compact Header Bar */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Link
              href="/"
              aria-label="Back to Home"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground hover:bg-muted transition-colors"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="text-base sm:text-lg font-black tracking-tight text-foreground truncate">
                  Compare Products
                </h1>
                <Badge variant="outline" className="text-[10px] font-bold px-1.5 py-0 h-5 shrink-0">
                  {entries.length}/4
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground truncate">
                Side-by-side price, distance &amp; shop rating
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {activeIds.length < 4 && (
              <Button
                type="button"
                size="sm"
                onClick={openPicker}
                className="h-8 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 font-bold text-xs gap-1 px-2.5"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add</span>
              </Button>
            )}
            {entries.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleClearAll}
                className="h-8 rounded-lg text-xs font-semibold px-2.5"
                aria-label="Clear all compared products"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline ml-1">Clear</span>
              </Button>
            )}
          </div>
        </div>

        {/* Compact Active Selected Location Bar */}
        <div className="rounded-xl border border-border bg-muted/35 px-2.5 py-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5 min-w-0">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-foreground" />
              <span className="text-muted-foreground shrink-0">Location:</span>
              <span className="font-bold text-foreground truncate">
                {resolvedLocation.label ||
                  (resolvedLocation.pinCode
                    ? `PIN ${resolvedLocation.pinCode}`
                    : 'Not selected (set for distance)')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setPinInput(resolvedLocation.pinCode || '');
                setLocEditorOpen((v) => !v);
              }}
              className="font-bold text-foreground hover:underline shrink-0"
            >
              {locEditorOpen ? 'Close' : resolvedLocation.lat != null ? 'Change' : 'Set PIN / GPS'}
            </button>
          </div>

          {locEditorOpen && (
            <form onSubmit={handleApplyPin} className="mt-2 flex flex-wrap items-center gap-1.5 pt-2 border-t border-border/60">
              <Input
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="6-digit PIN"
                inputMode="numeric"
                maxLength={6}
                className="h-8 w-28 text-xs rounded-lg bg-background"
              />
              <Button type="submit" size="sm" disabled={savingLoc} className="h-8 px-2.5 text-xs rounded-lg font-bold">
                Apply PIN
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={savingLoc}
                onClick={handleUseGps}
                className="h-8 px-2.5 text-xs rounded-lg font-semibold gap-1"
              >
                <LocateFixed className="h-3.5 w-3.5" /> GPS
              </Button>
              {locError && (
                <p className="w-full text-[11px] font-medium text-destructive">{locError}</p>
              )}
            </form>
          )}
        </div>

        {/* Loading State */}
        {loading ? (
          <div className="h-56 rounded-xl border border-border bg-card animate-pulse" />
        ) : entries.length === 0 ? (
          /* Compact Empty State */
          <div className="rounded-xl border border-border bg-card p-6 sm:p-8 text-center space-y-3">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-muted border border-border">
              <GitCompare className="h-5 w-5 text-foreground" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm sm:text-base font-bold text-foreground">
                No Products Selected to Compare
              </h2>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Add products to compare nearby shop prices, distances from your location, and verified shop ratings side-by-side.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                onClick={openPicker}
                className="h-9 rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 font-bold text-xs gap-1.5 px-4"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Product to Compare</span>
              </Button>
              <Button asChild variant="outline" size="sm" className="h-9 rounded-xl text-xs font-semibold px-3.5">
                <Link href="/categories">Browse Categories</Link>
              </Button>
            </div>
          </div>
        ) : (
          /* Compact Side-by-Side Comparison Matrix */
          <div className="rounded-xl border border-border bg-card overflow-hidden shadow-xs">
            <div className={twoOrFewer ? 'w-full' : 'overflow-x-auto'}>
              <table
                className={cn(
                  'w-full border-collapse text-left',
                  twoOrFewer ? 'table-fixed' : 'min-w-[560px]'
                )}
              >
                <thead>
                  <tr className="border-b border-border bg-muted/20">
                    <th
                      className={cn(
                        'sticky left-0 z-10 bg-card px-2 py-2 sm:px-3 sm:py-2.5 text-[10px] sm:text-xs font-bold uppercase tracking-wider text-muted-foreground align-top border-r border-border',
                        twoOrFewer ? 'w-[24%] sm:w-[22%]' : 'w-24 sm:w-36'
                      )}
                    >
                      Product
                    </th>
                    {entries.map((entry) => {
                      const p = entry.product;
                      const imgSrc = p.images?.[0] || '/placeholder.png';
                      return (
                        <th
                          key={entry.key}
                          className="relative px-2 py-2 sm:px-3 sm:py-2.5 align-top border-r last:border-r-0 border-border"
                        >
                          <button
                            type="button"
                            onClick={() => handleRemoveProduct(p.id)}
                            aria-label={`Remove ${p.name}`}
                            className="absolute right-1.5 top-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-full border border-border bg-background text-muted-foreground hover:text-destructive transition-colors"
                          >
                            <X className="h-3 w-3" />
                          </button>

                          <div className="flex flex-col gap-1.5 pr-5">
                            <Link
                              href={`/product/${p.id}`}
                              className="relative block h-14 w-14 sm:h-16 sm:w-16 shrink-0 overflow-hidden rounded-lg border border-border bg-muted"
                            >
                              <Image
                                src={imgSrc}
                                alt={p.name || 'Product'}
                                fill
                                unoptimized
                                className="object-cover"
                              />
                            </Link>
                            <Link
                              href={`/product/${p.id}`}
                              className="block text-[11px] sm:text-xs font-bold text-foreground hover:underline line-clamp-2 leading-tight"
                            >
                              {p.name || p.title}
                            </Link>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>

                <tbody className="divide-y divide-border text-[11px] sm:text-xs">
                  {/* 1. Product Price */}
                  <tr>
                    <td className="sticky left-0 z-10 bg-card px-2 py-2 sm:px-3 sm:py-2.5 font-semibold text-muted-foreground border-r border-border">
                      Price
                    </td>
                    {entries.map((entry) => {
                      const isLowestPrice =
                        highlights.minPrice !== null && entry.effectivePrice === highlights.minPrice;
                      const diff =
                        highlights.minPrice !== null
                          ? entry.effectivePrice - highlights.minPrice
                          : 0;
                      return (
                        <td
                          key={`${entry.key}-price`}
                          className={cn(
                            'px-2 py-2 sm:px-3 sm:py-2.5 border-r last:border-r-0 border-border align-top',
                            isLowestPrice && 'bg-muted/45'
                          )}
                        >
                          <div className="flex flex-wrap items-baseline gap-1">
                            <span className="text-xs sm:text-sm font-black text-foreground">
                              {formatPrice(entry.effectivePrice)}
                            </span>
                            {entry.discountPct > 0 && (
                              <span className="text-[10px] text-muted-foreground line-through">
                                {formatPrice(entry.product.price)}
                              </span>
                            )}
                          </div>
                          <div className="mt-1">
                            {isLowestPrice ? (
                              <Badge className="text-[9px] sm:text-[10px] px-1.5 py-0 h-4 font-bold bg-black text-white dark:bg-white dark:text-black">
                                Lowest Price
                              </Badge>
                            ) : highlights.minPrice !== null && diff > 0 ? (
                              <span className="text-[10px] text-muted-foreground font-medium">
                                +{formatPrice(diff)}
                              </span>
                            ) : entry.discountPct > 0 ? (
                              <span className="text-[10px] font-semibold text-muted-foreground">
                                {entry.discountPct}% off
                              </span>
                            ) : null}
                          </div>
                        </td>
                      );
                    })}
                  </tr>

                  {/* 2. Distance from Selected Location */}
                  <tr>
                    <td className="sticky left-0 z-10 bg-card px-2 py-2 sm:px-3 sm:py-2.5 font-semibold text-muted-foreground border-r border-border">
                      Distance
                    </td>
                    {entries.map((entry) => {
                      const isNearest =
                        highlights.minDistance !== null &&
                        entry.distanceKm !== null &&
                        Math.abs(entry.distanceKm - highlights.minDistance) < 0.05;
                      return (
                        <td
                          key={`${entry.key}-dist`}
                          className={cn(
                            'px-2 py-2 sm:px-3 sm:py-2.5 border-r last:border-r-0 border-border align-top',
                            isNearest && 'bg-muted/45'
                          )}
                        >
                          {entry.distanceKm !== null ? (
                            <div className="space-y-1">
                              <span className="inline-flex items-center gap-1 font-bold text-foreground">
                                <MapPin className="h-3 w-3 shrink-0" />
                                {formatDistance(entry.distanceKm)}
                              </span>
                              {isNearest && (
                                <div>
                                  <Badge className="text-[9px] sm:text-[10px] px-1.5 py-0 h-4 font-bold bg-black text-white dark:bg-white dark:text-black">
                                    Nearest Shop
                                  </Badge>
                                </div>
                              )}
                            </div>
                          ) : resolvedLocation.lat == null ? (
                            <button
                              type="button"
                              onClick={() => setLocEditorOpen(true)}
                              className="text-[10px] sm:text-[11px] font-semibold text-muted-foreground hover:text-foreground underline text-left"
                            >
                              Set location
                            </button>
                          ) : (
                            <span className="text-[10px] sm:text-[11px] text-muted-foreground">
                              Unavailable
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>

                  {/* 3. Shop Rating */}
                  <tr>
                    <td className="sticky left-0 z-10 bg-card px-2 py-2 sm:px-3 sm:py-2.5 font-semibold text-muted-foreground border-r border-border">
                      Shop Rating
                    </td>
                    {entries.map((entry) => {
                      const isHighestRated =
                        highlights.maxRating !== null &&
                        entry.shopRating !== null &&
                        entry.shopRating > 0 &&
                        Math.abs(entry.shopRating - highlights.maxRating) < 0.05;
                      return (
                        <td
                          key={`${entry.key}-rating`}
                          className={cn(
                            'px-2 py-2 sm:px-3 sm:py-2.5 border-r last:border-r-0 border-border align-top',
                            isHighestRated && 'bg-muted/45'
                          )}
                        >
                          {entry.shopRating !== null ? (
                            <div className="space-y-1">
                              <div className="inline-flex items-center gap-1 font-bold text-foreground">
                                <Star className="h-3 w-3 fill-foreground text-foreground shrink-0" />
                                <span>{entry.shopRating.toFixed(1)}</span>
                                {entry.shopRatingCount > 0 && (
                                  <span className="text-[10px] font-normal text-muted-foreground">
                                    ({entry.shopRatingCount})
                                  </span>
                                )}
                              </div>
                              {isHighestRated && (
                                <div>
                                  <Badge className="text-[9px] sm:text-[10px] px-1.5 py-0 h-4 font-bold bg-black text-white dark:bg-white dark:text-black">
                                    Highest Rated
                                  </Badge>
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-[10px] sm:text-[11px] text-muted-foreground">
                              No ratings yet
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>

                  {/* 4. Local Shop */}
                  <tr>
                    <td className="sticky left-0 z-10 bg-card px-2 py-2 sm:px-3 sm:py-2.5 font-semibold text-muted-foreground border-r border-border">
                      Shop
                    </td>
                    {entries.map((entry) => {
                      const d = entry.dealer;
                      return (
                        <td
                          key={`${entry.key}-shop`}
                          className="px-2 py-2 sm:px-3 sm:py-2.5 border-r last:border-r-0 border-border align-top"
                        >
                          {d ? (
                            <div className="space-y-0.5 min-w-0">
                              <Link
                                href={`/dealer/${d.id}`}
                                className="inline-flex items-center gap-1 font-semibold text-foreground hover:underline max-w-full"
                              >
                                <Store className="h-3 w-3 shrink-0" />
                                <span className="truncate">{d.shop_name}</span>
                              </Link>
                              <p className="text-[10px] text-muted-foreground truncate">
                                {[d.city, d.pin_code].filter(Boolean).join(' • ') || '—'}
                              </p>
                            </div>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>

                  {/* 5. Availability & Delivery */}
                  <tr>
                    <td className="sticky left-0 z-10 bg-card px-2 py-2 sm:px-3 sm:py-2.5 font-semibold text-muted-foreground border-r border-border">
                      Availability
                    </td>
                    {entries.map((entry) => {
                      const p = entry.product;
                      const inStock = p.stock_status !== 'out_of_stock' && (p.stock_qty ?? 1) > 0;
                      return (
                        <td
                          key={`${entry.key}-stock`}
                          className="px-2 py-2 sm:px-3 sm:py-2.5 border-r last:border-r-0 border-border align-top space-y-1"
                        >
                          <span
                            className={cn(
                              'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold',
                              inStock
                                ? 'bg-muted text-foreground'
                                : 'bg-destructive/15 text-destructive'
                            )}
                          >
                            {p.stock_status === 'out_of_stock'
                              ? 'Out of Stock'
                              : p.stock_status === 'limited'
                                ? `Limited (${p.stock_qty ?? 1})`
                                : 'In Stock'}
                          </span>
                          <div className="flex flex-wrap gap-1 text-[10px] text-muted-foreground">
                            {p.delivery_available && (
                              <span className="inline-flex items-center gap-0.5">
                                <Truck className="h-2.5 w-2.5" /> Delivery
                              </span>
                            )}
                            {p.pickup_available && <span>Pickup</span>}
                          </div>
                        </td>
                      );
                    })}
                  </tr>

                  {/* Expanded Product Specs (collapsed by default to keep screen compact) */}
                  {showSpecs && (
                    <>
                      <tr>
                        <td className="sticky left-0 z-10 bg-card px-2 py-2 sm:px-3 font-semibold text-muted-foreground border-r border-border">
                          Warranty
                        </td>
                        {entries.map((entry) => (
                          <td
                            key={`${entry.key}-warranty`}
                            className="px-2 py-2 sm:px-3 border-r last:border-r-0 border-border text-foreground"
                          >
                            {entry.product.warranty || entry.product.warranty_info || 'Standard store warranty'}
                          </td>
                        ))}
                      </tr>

                      <tr>
                        <td className="sticky left-0 z-10 bg-card px-2 py-2 sm:px-3 font-semibold text-muted-foreground border-r border-border">
                          Brand / Model
                        </td>
                        {entries.map((entry) => (
                          <td
                            key={`${entry.key}-model`}
                            className="px-2 py-2 sm:px-3 border-r last:border-r-0 border-border text-foreground"
                          >
                            {[entry.product.brand?.name, entry.product.model || entry.product.model_number]
                              .filter(Boolean)
                              .join(' • ') || '—'}
                          </td>
                        ))}
                      </tr>

                      {specKeys.map((specKey) => (
                        <tr key={specKey}>
                          <td className="sticky left-0 z-10 bg-card px-2 py-2 sm:px-3 font-semibold text-muted-foreground capitalize border-r border-border">
                            {specKey.replace(/_/g, ' ')}
                          </td>
                          {entries.map((entry) => (
                            <td
                              key={`${entry.key}-${specKey}`}
                              className="px-2 py-2 sm:px-3 border-r last:border-r-0 border-border text-foreground"
                            >
                              {entry.product.specifications?.[specKey] || '—'}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </>
                  )}

                  {/* Quick Actions Row */}
                  <tr>
                    <td className="sticky left-0 z-10 bg-card px-2 py-2 sm:px-3 font-semibold text-muted-foreground border-r border-border">
                      Action
                    </td>
                    {entries.map((entry) => (
                      <td
                        key={`${entry.key}-actions`}
                        className="px-2 py-2 sm:px-3 border-r last:border-r-0 border-border"
                      >
                        <div className="flex flex-wrap gap-1">
                          <Button asChild size="sm" className="h-7 px-2 text-[10px] sm:text-[11px] font-bold rounded-lg">
                            <Link href={`/product/${entry.product.id}`}>View Product</Link>
                          </Button>
                          {entry.dealer && (
                            <Button
                              asChild
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-[10px] sm:text-[11px] font-semibold rounded-lg"
                            >
                              <Link href={`/dealer/${entry.dealer.id}`}>Shop</Link>
                            </Button>
                          )}
                        </div>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Compact Toggle Bar for Full Product Specs */}
            <button
              type="button"
              onClick={() => setShowSpecs((v) => !v)}
              className="w-full flex items-center justify-center gap-1.5 border-t border-border bg-muted/25 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
            >
              {showSpecs ? (
                <>
                  <ChevronUp className="h-3.5 w-3.5" />
                  <span>Hide Warranty &amp; Specifications</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3.5 w-3.5" />
                  <span>
                    Show Warranty &amp; Specifications{specKeys.length > 0 ? ` (${specKeys.length})` : ''}
                  </span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Add Product Picker Dialog */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="sm:max-w-lg max-h-[82dvh] flex flex-col rounded-2xl p-4 sm:p-5">
          <DialogHeader>
            <DialogTitle className="text-sm sm:text-base font-bold">Add Product to Compare</DialogTitle>
            <DialogDescription className="text-xs">
              Select up to 4 products ({activeIds.length}/4 selected) to compare price, distance, and shop rating.
            </DialogDescription>
          </DialogHeader>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={pickerQuery}
              onChange={(e) => setPickerQuery(e.target.value)}
              placeholder="Search by product, shop, or brand..."
              className="h-9 pl-9 text-xs sm:text-sm rounded-xl"
            />
          </div>

          <div className="flex-1 overflow-y-auto space-y-1.5 pr-1 min-h-[200px] max-h-[48dvh]">
            {catalogLoading ? (
              <div className="py-10 text-center text-xs text-muted-foreground">Loading catalog products...</div>
            ) : filteredCatalog.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <PackageOpen className="mx-auto h-6 w-6 text-muted-foreground" />
                <p className="text-xs text-muted-foreground">No matching products found.</p>
              </div>
            ) : (
              filteredCatalog.map((p) => {
                const selected = activeIds.includes(p.id);
                const disabledAdd = !selected && activeIds.length >= 4;
                const d = p.dealer || (p.dealer_id ? dealerMap[p.dealer_id] ?? null : null);
                const dist = computeDistanceToDealer(d);
                const shopRating = d?.rating && d.rating > 0 ? Number(d.rating) : null;

                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={disabledAdd}
                    onClick={() => handleSelectProduct(p.id)}
                    className="w-full flex items-center justify-between gap-2.5 rounded-xl border border-border bg-card p-2 text-left hover:bg-muted/60 disabled:opacity-50 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-border bg-muted">
                        <Image
                          src={p.images?.[0] || '/placeholder.png'}
                          alt={p.name}
                          fill
                          unoptimized
                          className="object-cover"
                        />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-foreground truncate">{p.name}</p>
                        <p className="text-[10px] text-muted-foreground truncate">
                          <span className="font-semibold text-foreground">
                            {formatPrice(effectivePrice(p))}
                          </span>
                          {d ? ` • ${d.shop_name}` : ''}
                          {dist !== null ? ` • ${formatDistance(dist)}` : ''}
                          {shopRating !== null ? ` • ★${shopRating.toFixed(1)}` : ''}
                        </p>
                      </div>
                    </div>

                    <span
                      className={
                        selected
                          ? 'inline-flex items-center gap-1 rounded-lg bg-primary px-2 py-1 text-[10px] font-bold text-primary-foreground shrink-0'
                          : 'inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[10px] font-semibold text-foreground shrink-0'
                      }
                    >
                      {selected ? (
                        <>
                          <Check className="h-3 w-3" /> Selected
                        </>
                      ) : (
                        <>
                          <Plus className="h-3 w-3" /> Add
                        </>
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
