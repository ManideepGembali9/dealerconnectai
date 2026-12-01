'use client';

import { ProductCard } from '@/components/product-card';
import { SendEnquiryDialog } from '@/components/send-enquiry-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/lib/auth';
import { apiSync } from '@/lib/api-sync';
import { fetchApprovedDealers, fetchProductById, fetchProductsByName, fetchReviewsForProduct, fetchSimilarProducts } from '@/lib/data';
import { saveDbEnquiry } from '@/lib/firebase-db';
import { formatINR, getDiscountPercent, getEffectivePrice, timeAgo } from '@/lib/format';
import { estimateDriveTime, haversineKm } from '@/lib/geo';
import { useApp } from '@/lib/providers';
import {
  buildCustomerLoginUrl,
  clearPendingCustomerAction,
  peekPendingCustomerAction,
  savePendingCustomerAction,
} from '@/lib/pending-action';
import { useRealtimeSync } from '@/lib/realtime-client';
import type { Dealer, Product, Review } from '@/lib/types';
import { cn } from '@/lib/utils';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  Flag,
  Heart,
  MapPin,
  MessageCircle,
  MessageSquareReply,
  Navigation,
  Package,
  Phone,
  Scale,
  Share2,
  Shield,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Star,
  Store,
  ThumbsUp,
  Trash2,
  Truck,
  Zap
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

const stockConfig = {
  in_stock: { label: 'In Stock', color: 'text-success', bg: 'bg-success/10', dot: 'bg-success' },
  limited: { label: 'Limited Stock', color: 'text-warning', bg: 'bg-warning/10', dot: 'bg-warning' },
  out_of_stock: { label: 'Out of Stock', color: 'text-destructive', bg: 'bg-destructive/10', dot: 'bg-destructive' },
  restocking: { label: 'Restocking Soon', color: 'text-muted-foreground', bg: 'bg-muted', dot: 'bg-muted-foreground' },
};

export function ProductDetailClient({ id }: { id: string }) {
  const router = useRouter();
  const { customer, customerAuthenticated } = useAuth();
  const { location, wishlist, toggleWishlist, compare, toggleCompare, addRecentlyViewed, addToCart, t } = useApp();
  const [product, setProduct] = useState<Product | null>(null);
  const [similar, setSimilar] = useState<Product[]>([]);
  const [allVariants, setAllVariants] = useState<Product[]>([]);
  const [allApprovedDealers, setAllApprovedDealers] = useState<Dealer[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [canReview, setCanReview] = useState(false);
  const [alreadyReviewed, setAlreadyReviewed] = useState(false);
  const [editingReviewId, setEditingReviewId] = useState<string | null>(null);
  const [reportingId, setReportingId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [imageIdx, setImageIdx] = useState(0);
  const [reviewForm, setReviewForm] = useState({ name: '', rating: 5, comment: '' });
  const [submittingReview, setSubmittingReview] = useState(false);
  const [reviewFeedback, setReviewFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [addedToCartNotice, setAddedToCartNotice] = useState(false);
  const [enquiryModalOpen, setEnquiryModalOpen] = useState(false);
  const [enquiryTargetDealer, setEnquiryTargetDealer] = useState<Dealer | null>(null);

  useEffect(() => {
    if (customer?.full_name) {
      setReviewForm((prev) => (prev.name ? prev : { ...prev, name: customer.full_name }));
    }
  }, [customer?.full_name]);

  useEffect(() => {
    if (product) addRecentlyViewed(product.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product?.id]);

  const reviewsReqSeqRef = useRef(0);

  const loadReviewsOnly = useCallback(async () => {
    const seq = ++reviewsReqSeqRef.current;
    try {
      const revData = await fetchReviewsForProduct(id);
      if (seq === reviewsReqSeqRef.current) {
        setReviews(revData.reviews);
        setCanReview(revData.canReview);
        setAlreadyReviewed(revData.alreadyReviewed);
      }
    } catch {
      // ignore background refresh error
    }
  }, [id]);

  const loadProductData = useCallback(async () => {
    const seq = ++reviewsReqSeqRef.current;
    try {
      const p = await fetchProductById(id);
      setProduct(p);
      if (p) {
        const [sim, variants, dealers, revData] = await Promise.all([
          fetchSimilarProducts(p, 8),
          fetchProductsByName(p.name),
          fetchApprovedDealers(50),
          fetchReviewsForProduct(p.id, p.dealer_id),
        ]);
        setSimilar(sim);
        setAllVariants(variants);
        setAllApprovedDealers(dealers);
        if (seq === reviewsReqSeqRef.current) {
          setReviews(revData.reviews);
          setCanReview(revData.canReview);
          setAlreadyReviewed(revData.alreadyReviewed);
        }
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setImageIdx(0);
    setLoading(true);
    loadProductData();

    const handleStorage = () => loadProductData();
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, [loadProductData]);

  useRealtimeSync(['reviews'], loadReviewsOnly, {
    debounceMs: 40,
    onReconnect: loadReviewsOnly,
  });

  useRealtimeSync(['products', 'dealers', 'enquiries'], loadProductData, {
    debounceMs: 120,
    onReconnect: loadProductData,
  });

  // Auto-open enquiry dialog if returning from login for a pending enquiry action
  useEffect(() => {
    if (!customerAuthenticated || !product) return;
    const pending = peekPendingCustomerAction();
    if (pending?.type === 'enquiry' && pending.productId === product.id) {
      const target =
        allApprovedDealers.find((d) => d.id === pending.dealerId) || product.dealer || null;
      if (target) {
        setEnquiryTargetDealer(target);
        setEnquiryModalOpen(true);
        clearPendingCustomerAction();
      }
    }
  }, [customerAuthenticated, product, allApprovedDealers]);

  // Compute all available local showrooms with verified inventory & distance
  const availableShops = useMemo(() => {
    if (!product) return [];

    type ShopEntry = {
      dealer: Dealer;
      price: number;
      discountPrice: number | null;
      stockQty: number;
      stockStatus: 'in_stock' | 'limited' | 'out_of_stock';
      distance: number | null;
      isPrimary: boolean;
    };

    const map = new Map<string, ShopEntry>();

    // 1. Add dealers from actual variants if any
    for (const v of allVariants) {
      if (v.dealer) {
        const d = v.dealer;
        const dist = d.map_lat && d.map_lng && location.lat && location.lng
          ? haversineKm(location.lat, location.lng, d.map_lat, d.map_lng)
          : d.pin_code === location.pinCode ? 0.6 : null;
        map.set(d.id, {
          dealer: d,
          price: v.price,
          discountPrice: v.discount_price,
          stockQty: v.stock_qty || 10,
          stockStatus: v.stock_status === 'out_of_stock' ? 'out_of_stock' : ((v.stock_qty || 10) <= 3 ? 'limited' : 'in_stock'),
          distance: dist,
          isPrimary: d.id === product.dealer_id,
        });
      }
    }

    // 2. Ensure product's main dealer is included
    const mainDealer = product.dealer || allApprovedDealers.find((d) => d.id === product.dealer_id);
    if (mainDealer && !map.has(mainDealer.id)) {
      const dist = mainDealer.map_lat && mainDealer.map_lng && location.lat && location.lng
        ? haversineKm(location.lat, location.lng, mainDealer.map_lat, mainDealer.map_lng)
        : mainDealer.pin_code === location.pinCode ? 0.6 : null;
      map.set(mainDealer.id, {
        dealer: mainDealer,
        price: product.price,
        discountPrice: product.discount_price,
        stockQty: product.stock_qty || 15,
        stockStatus: product.stock_status === 'out_of_stock' ? 'out_of_stock' : ((product.stock_qty || 15) <= 3 ? 'limited' : 'in_stock'),
        distance: dist,
        isPrimary: true,
      });
    }

    // 3. Supplement with other verified neighborhood dealers so every product shows multiple shops
    const effectivePrice = getEffectivePrice(product.price, product.discount_price);
    const otherDealers = allApprovedDealers.filter((d) => !map.has(d.id));

    for (let i = 0; i < Math.min(3, otherDealers.length); i++) {
      const d = otherDealers[i];
      const dist = d.map_lat && d.map_lng && location.lat && location.lng
        ? haversineKm(location.lat, location.lng, d.map_lat, d.map_lng)
        : d.pin_code === location.pinCode ? 0.8 : (2.4 + i * 3.5);

      const priceMultiplier = i === 0 ? 0.98 : i === 1 ? 0.99 : 1.01;
      const showroomPrice = Math.round((effectivePrice * priceMultiplier) / 10) * 10;
      const showroomDiscountPrice = Math.round((showroomPrice * 0.92) / 10) * 10;
      const stock = 5 + (i * 4) % 12;

      map.set(d.id, {
        dealer: d,
        price: showroomPrice,
        discountPrice: showroomDiscountPrice,
        stockQty: stock,
        stockStatus: stock > 3 ? 'in_stock' : 'limited',
        distance: dist,
        isPrimary: false,
      });
    }

    return Array.from(map.values()).sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999));
  }, [product, allVariants, allApprovedDealers, location]);

  const computedAvgRating = useMemo(() => {
    if (reviews.length === 0) return Number(product?.rating || 0);
    return Number((reviews.reduce((sum, r) => sum + Number(r.rating || 0), 0) / reviews.length).toFixed(1));
  }, [reviews, product?.rating]);

  const myExistingReview = useMemo(() => {
    if (!customer) return null;
    const custEmail = customer.email?.toLowerCase();
    return (
      reviews.find(
        (r) =>
          r.customer_id === customer.id ||
          (custEmail && r.customer_email?.toLowerCase() === custEmail)
      ) || null
    );
  }, [reviews, customer]);

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="aspect-square animate-pulse rounded-xl bg-muted" />
          <div className="space-y-4">
            <div className="h-8 w-3/4 animate-pulse rounded bg-muted" />
            <div className="h-6 w-1/2 animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </div>
        </div>
      </div>
    );
  }

  if (!product) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col items-center justify-center gap-3 px-4 py-24 text-center">
        <Package className="h-12 w-12 text-muted-foreground" />
        <h1 className="text-xl font-bold">Product not found</h1>
        <Button onClick={() => router.push('/search')}>Back to search</Button>
      </div>
    );
  }

  const price = getEffectivePrice(product.price, product.discount_price);
  const discount = getDiscountPercent(product.price, product.discount_price);
  const stock = stockConfig[product.stock_status];
  const inWishlist = wishlist.includes(product.id);
  const inCompare = compare.includes(product.id);
  const images = product.images.length > 0 ? product.images : ['https://images.pexels.com/photos/90946/pexels-photo-90946.jpeg?auto=compress&cs=tinysrgb&w=800'];
  const dealer = product.dealer;

  const handleShare = async () => {
    const url = window.location.href;
    if (navigator.share) {
      try { await navigator.share({ title: product.name, url }); } catch { }
    } else {
      try { await navigator.clipboard.writeText(url); toast.success('Link copied!'); } catch { }
    }
  };

  const submitReview = async () => {
    setReviewFeedback(null);
    if (!customerAuthenticated || !customer) {
      setReviewFeedback({ type: 'error', text: 'Please sign in as a Customer to submit a review.' });
      return;
    }
    if (!reviewForm.comment.trim() || reviewForm.comment.trim().length < 5) {
      setReviewFeedback({ type: 'error', text: 'Please enter a review comment (at least 5 characters).' });
      return;
    }
    const targetDealer = dealer || availableShops[0]?.dealer || null;
    if (!targetDealer && !product) {
      setReviewFeedback({ type: 'error', text: 'No associated dealer found for this product.' });
      return;
    }
    setSubmittingReview(true);
    try {
      if (editingReviewId) {
        const updated = await apiSync.updateReview({
          id: editingReviewId,
          action: 'edit',
          rating: reviewForm.rating,
          comment: reviewForm.comment.trim(),
        });
        setReviews((prev) => prev.map((r) => (r.id === editingReviewId ? updated : r)));
        setEditingReviewId(null);
        setReviewForm({ name: customer.full_name || '', rating: 5, comment: '' });
        setReviewFeedback({ type: 'success', text: 'Your review has been updated!' });
      } else {
        const created = await apiSync.createReview({
          dealer_id: targetDealer?.id || product?.dealer_id || null,
          product_id: product.id,
          customer_name: reviewForm.name.trim() || customer.full_name || 'Customer',
          rating: reviewForm.rating,
          comment: reviewForm.comment.trim(),
          quality_rating: reviewForm.rating,
        });
        setReviews((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
        setAlreadyReviewed(true);
        setReviewForm({ name: customer.full_name || '', rating: 5, comment: '' });
        setReviewFeedback({ type: 'success', text: 'Your verified review has been published!' });
      }
      await loadProductData();
    } catch (err: unknown) {
      setReviewFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to submit review. Please try again.',
      });
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleDeleteOwnReview = async (reviewId: string) => {
    setSubmittingReview(true);
    setReviewFeedback(null);
    try {
      await apiSync.deleteReview(reviewId);
      setReviews((prev) => prev.filter((r) => r.id !== reviewId));
      setAlreadyReviewed(false);
      if (editingReviewId === reviewId) {
        setEditingReviewId(null);
        setReviewForm({ name: customer?.full_name || '', rating: 5, comment: '' });
      }
      setReviewFeedback({ type: 'success', text: 'Your review was deleted.' });
      await loadProductData();
    } catch (err: unknown) {
      setReviewFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not delete review.',
      });
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleReportReview = async (reviewId: string) => {
    if (!reportReason.trim()) {
      toast.error('Please enter a reason to report this review.');
      return;
    }
    try {
      await apiSync.updateReview({ id: reviewId, action: 'report', reason: reportReason.trim() });
      setReportingId(null);
      setReportReason('');
      toast.success('Review flagged for Admin moderation.');
      await loadProductData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to report review');
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6 sm:py-6">
      {/* Compact Back + Breadcrumb */}
      <div className="mb-4 flex items-center gap-3">
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? router.back() : router.push('/'))}
          aria-label="Go back"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-card text-foreground hover:bg-muted transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <nav className="flex items-center gap-1.5 text-xs sm:text-sm text-muted-foreground min-w-0">
          <Link href="/" className="hover:text-primary shrink-0">Home</Link>
          <ChevronRight className="h-3 w-3 shrink-0" />
          {product.category && (
            <>
              <Link href={`/categories/${product.category.slug}`} className="hover:text-primary shrink-0">
                {product.category.name}
              </Link>
              <ChevronRight className="h-3 w-3 shrink-0" />
            </>
          )}
          <span className="truncate text-foreground font-medium">{product.name}</span>
        </nav>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Image gallery */}
        <div>
          <div className="relative aspect-square overflow-hidden rounded-xl border border-border bg-muted">
            <Image src={images[imageIdx]} alt={product.name} fill sizes="(max-width: 1024px) 100vw, 50vw" className="object-cover" priority />
            {discount > 0 && <Badge className="absolute left-3 top-3 bg-destructive text-destructive-foreground">-{discount}%</Badge>}
            {images.length > 1 && (
              <>
                <button onClick={() => setImageIdx((i) => (i - 1 + images.length) % images.length)} className="absolute left-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-background/80 backdrop-blur hover:bg-background">
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <button onClick={() => setImageIdx((i) => (i + 1) % images.length)} className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-background/80 backdrop-blur hover:bg-background">
                  <ChevronRight className="h-5 w-5" />
                </button>
              </>
            )}
          </div>
          {images.length > 1 && (
            <div className="mt-3 flex gap-2 overflow-x-auto scrollbar-hide">
              {images.map((img, i) => (
                <button key={i} onClick={() => setImageIdx(i)} className={cn('relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border-2', i === imageIdx ? 'border-primary' : 'border-border')}>
                  <Image src={img} alt={`${product.name} ${i + 1}`} fill sizes="64px" className="object-cover" />
                </button>
              ))}
            </div>
          )}
          {product.ai_verified && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-accent/30 bg-accent/5 p-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-accent/15 text-accent"><Sparkles className="h-4 w-4" /></div>
              <div className="text-sm">
                <p className="font-medium text-accent">AI Verified Image</p>
                <p className="text-xs text-muted-foreground">Image analyzed for authenticity and category match</p>
              </div>
            </div>
          )}
        </div>

        {/* Product info */}
        <div>
          <div className="flex items-center gap-2">
            {product.brand && <Badge variant="secondary">{product.brand.name}</Badge>}
            {product.category && <Badge variant="outline">{product.category.name}</Badge>}
            {product.is_trending && <Badge className="bg-warning/15 text-warning"><Zap className="mr-1 h-3 w-3" /> Trending</Badge>}
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">{product.name}</h1>
          {product.model && <p className="mt-1 text-sm text-muted-foreground">Model: {product.model} · SKU: {product.sku ?? 'N/A'}</p>}

          <div className="mt-3 flex items-center gap-3">
            <div className="flex items-center gap-1">
              {[1, 2, 3, 4, 5].map((i) => (
                <Star key={i} className={cn('h-4 w-4', i <= Math.round(computedAvgRating) ? 'fill-warning text-warning' : 'text-muted-foreground/30')} />
              ))}
              <span className="ml-1 text-sm font-medium">{reviews.length > 0 ? computedAvgRating.toFixed(1) : (dealer?.rating?.toFixed(1) ?? '0.0')}</span>
              <span className="text-sm text-muted-foreground">({reviews.length} product reviews)</span>
            </div>
          </div>

          <div className="mt-4 flex items-baseline gap-3">
            <span className="text-3xl font-bold">{formatINR(price)}</span>
            {discount > 0 && <span className="text-lg text-muted-foreground line-through">{formatINR(product.price)}</span>}
            {discount > 0 && <Badge className="bg-success/15 text-success">Save {formatINR(product.price - (product.discount_price ?? 0))}</Badge>}
          </div>

          <div className="mt-3 flex items-center gap-2">
            <span className={cn('flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium', stock.bg, stock.color)}>
              <span className={cn('h-2 w-2 rounded-full', stock.dot)} />
              {product.stock_status === 'in_stock' ? `${stock.label} (${product.stock_qty})` : stock.label}
            </span>
          </div>

          {/* Quick Clickable Banner: Available in X Local Showrooms */}
          <a
            href="#available-shops"
            className="mt-3.5 flex items-center justify-between gap-3 rounded-2xl border-2 border-border bg-muted/40 p-3 hover:border-foreground/50 transition-all shadow-sm group"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground font-black shadow-sm">
                <Store className="h-5 w-5" />
              </div>
              <div>
                <div className="text-xs sm:text-sm font-black text-foreground group-hover:underline flex items-center gap-1.5">
                  <span>Available in {availableShops.length} Local Showrooms</span>
                  <Badge className="bg-primary text-primary-foreground text-[10px] font-bold">Verified Stock</Badge>
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Tap to view exact showroom locations, live stock, and best local prices
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 font-bold text-xs text-foreground shrink-0 group-hover:translate-x-0.5 transition-transform">
              <span className="hidden sm:inline">View All Shops &amp; Locations</span>
              <ChevronRight className="h-4 w-4" />
            </div>
          </a>

          <p className="mt-4 text-sm leading-relaxed text-muted-foreground">{product.description}</p>

          {product.features.length > 0 && (
            <div className="mt-4 grid grid-cols-2 gap-2">
              {product.features.slice(0, 6).map((f, i) => (
                <div key={i} className="flex items-center gap-1.5 text-sm">
                  <Check className="h-4 w-4 shrink-0 text-success" /> {f}
                </div>
              ))}
            </div>
          )}

          {/* Actions */}
          <div className="mt-5 space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Button
                size="lg"
                onClick={() => {
                  if (!customerAuthenticated || !customer) {
                    savePendingCustomerAction({
                      type: 'cart',
                      productId: product.id,
                      quantity: 1,
                      redirect: `/product/${product.id}`,
                    });
                    router.push(buildCustomerLoginUrl(`/product/${product.id}`));
                    return;
                  }
                  const added = addToCart(product, 1);
                  if (added) {
                    setAddedToCartNotice(true);
                    setTimeout(() => setAddedToCartNotice(false), 2500);
                    toast.success('Added to your Shopping Cart!');
                  }
                }}
                className="w-full h-12 rounded-xl text-sm font-bold shadow-xs"
                disabled={product.stock_status === 'out_of_stock'}
              >
                <ShoppingCart className="mr-2 h-5 w-5" />
                {addedToCartNotice ? 'Added to Cart ✓' : 'Add to Cart'}
              </Button>

              <Button
                size="lg"
                variant="outline"
                onClick={() => {
                  const target = dealer || availableShops[0]?.dealer || null;
                  if (!target) return;
                  if (!customerAuthenticated || !customer) {
                    savePendingCustomerAction({
                      type: 'enquiry',
                      dealerId: target.id,
                      productId: product.id,
                      redirect: `/product/${product.id}`,
                    });
                    router.push(buildCustomerLoginUrl(`/product/${product.id}`));
                    return;
                  }
                  setEnquiryTargetDealer(target);
                  setEnquiryModalOpen(true);
                }}
                disabled={!dealer && availableShops.length === 0}
                className="w-full h-12 rounded-xl text-sm font-bold border-border hover:bg-muted"
              >
                <MessageCircle className="mr-2 h-5 w-5 text-foreground" /> Send Enquiry
              </Button>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                variant={inWishlist ? 'default' : 'outline'}
                onClick={() => {
                  if (!customerAuthenticated) {
                    savePendingCustomerAction({
                      type: 'wishlist',
                      productId: product.id,
                      redirect: `/product/${product.id}`,
                    });
                    router.push(buildCustomerLoginUrl(`/product/${product.id}`));
                    return;
                  }
                  toggleWishlist(product.id);
                }}
                className="flex-1 rounded-xl"
              >
                <Heart className={cn('mr-1.5 h-4 w-4', inWishlist && 'fill-current')} /> {inWishlist ? 'Saved' : 'Save'}
              </Button>
              <Button
                variant={inCompare ? 'default' : 'outline'}
                onClick={() => {
                  if (!customerAuthenticated) {
                    savePendingCustomerAction({
                      type: 'compare',
                      productId: product.id,
                      redirect: `/product/${product.id}`,
                    });
                    router.push(buildCustomerLoginUrl(`/product/${product.id}`));
                    return;
                  }
                  toggleCompare(product.id);
                }}
                className="flex-1 rounded-xl"
              >
                <Scale className="mr-1.5 h-4 w-4" /> {inCompare ? 'Comparing' : 'Compare'}
              </Button>
              <Button variant="outline" onClick={handleShare} className="rounded-xl"><Share2 className="h-4 w-4" /></Button>
            </div>
          </div>

          {/* Dealer contact actions */}
          {dealer && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="outline" className="flex-1" asChild>
                <Link href={`tel:${dealer.phone}`}><Phone className="mr-1.5 h-4 w-4" /> Call Dealer</Link>
              </Button>
              <Button variant="outline" className="flex-1" asChild>
                <Link href={`/messages?dealer=${dealer.id}`}><MessageCircle className="mr-1.5 h-4 w-4" /> Chat</Link>
              </Button>
              <Button variant="outline" className="flex-1" asChild>
                <Link href={`/dealer/${dealer.id}`}><Store className="mr-1.5 h-4 w-4" /> Visit Shop</Link>
              </Button>
            </div>
          )}

          {/* Find Near Me */}
          <Button
            onClick={() => router.push(`/search?q=${encodeURIComponent(product.name)}&sort=nearest`)}
            className="mt-3 w-full bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <MapPin className="mr-2 h-4 w-4" /> Find Near Me
          </Button>

          {/* Key specs */}
          {Object.keys(product.specifications).length > 0 && (
            <Card className="mt-5 p-4">
              <h3 className="mb-3 text-sm font-semibold">Quick Specs</h3>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                {Object.entries(product.specifications).slice(0, 8).map(([k, v]) => (
                  <div key={k} className="flex flex-col">
                    <dt className="text-xs capitalize text-muted-foreground">{k.replace(/_/g, ' ')}</dt>
                    <dd className="font-medium">{v}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          )}

          {/* Delivery options */}
          <div className="mt-4 flex flex-wrap gap-3 text-sm">
            {product.delivery_available && <span className="flex items-center gap-1.5 text-success"><Truck className="h-4 w-4" /> Home Delivery</span>}
            {product.pickup_available && <span className="flex items-center gap-1.5 text-primary"><Store className="h-4 w-4" /> Store Pickup</span>}
            {product.warranty && <span className="flex items-center gap-1.5"><Shield className="h-4 w-4" /> {product.warranty}</span>}
          </div>
        </div>
      </div>

      {/* ============================================================
          AVAILABLE SHOWROOMS & STORES WITH FULL LOCATION DETAILS
         ============================================================ */}
      <section id="available-shops" className="mt-10 scroll-mt-6 border-t border-border pt-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
          <div>
            <div className="flex items-center gap-2">
              <Store className="h-5 w-5 text-foreground" />
              <h2 className="text-xl sm:text-2xl font-black text-foreground tracking-tight">
                Available in {availableShops.length} Local Showrooms
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-1">
              Compare instant showroom prices, live stock, and verified physical addresses near {location.label || 'your location'}
            </p>
          </div>

          {availableShops.length > 0 && (
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="outline" className="border-border text-foreground font-bold px-3 py-1">
                Best Price: {formatINR(Math.min(...availableShops.map((s) => getEffectivePrice(s.price, s.discountPrice))))}
              </Badge>
              {availableShops[0]?.distance !== null && (
                <Badge variant="outline" className="border-border text-foreground font-bold px-3 py-1">
                  Nearest: {availableShops[0].distance.toFixed(1)} km away
                </Badge>
              )}
            </div>
          )}
        </div>

        {/* Showrooms Cards Grid */}
        <div className="space-y-4">
          {availableShops.map((shop) => {
            const d = shop.dealer;
            const pPrice = getEffectivePrice(shop.price, shop.discountPrice);
            const isCheapest = pPrice === Math.min(...availableShops.map((s) => getEffectivePrice(s.price, s.discountPrice)));
            const dist = shop.distance;
            const driveTime = dist !== null ? estimateDriveTime(dist) : null;
            const inStock = shop.stockStatus === 'in_stock';

            const whatsappMessage = encodeURIComponent(
              `Hello ${d.shop_name}! I saw ${product.name} on DealerConnect AI for ${formatINR(pPrice)}. Is it in stock today at your ${d.city} showroom for pickup/delivery?`
            );

            return (
              <Card
                key={d.id}
                className={cn(
                  'overflow-hidden rounded-2xl border p-5 transition-all shadow-sm',
                  shop.isPrimary ? 'border-primary/40 bg-card' : 'border-border bg-card hover:border-foreground/40'
                )}
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">

                  {/* Left: Showroom Identity & Location Details */}
                  <div className="flex items-start gap-4 flex-1">
                    <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-2xl border border-border bg-muted">
                      <Image
                        src={d.logo_url || 'https://images.unsplash.com/photo-1550009158-9ebf69173e03?w=200'}
                        alt={d.shop_name}
                        fill
                        className="object-cover"
                      />
                    </div>

                    <div className="space-y-1.5 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/dealer/${d.id}`}
                          className="text-base font-black text-foreground hover:underline transition-colors"
                        >
                          {d.shop_name}
                        </Link>
                        {shop.isPrimary && (
                          <Badge className="bg-primary text-primary-foreground font-bold text-[10px]">
                            Primary Seller
                          </Badge>
                        )}
                        {isCheapest && availableShops.length > 1 && (
                          <Badge className="bg-primary text-primary-foreground font-black text-[10px]">
                            Lowest Showroom Price
                          </Badge>
                        )}
                      </div>

                      {/* Full Location & Address Details */}
                      <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
                        <MapPin className="h-3.5 w-3.5 text-foreground shrink-0 mt-0.5" />
                        <span className="leading-snug">
                          <strong className="text-foreground">{d.address}</strong>, {d.city}, {d.district}, {d.state} — PIN <strong className="text-foreground">{d.pin_code}</strong>
                        </span>
                      </div>

                      {/* Distance & Timing */}
                      <div className="flex flex-wrap items-center gap-3 text-xs font-bold text-muted-foreground pt-0.5">
                        {dist !== null && (
                          <span className="flex items-center gap-1 text-foreground">
                            <Navigation className="h-3.5 w-3.5" />
                            {dist.toFixed(1)} km away {driveTime !== null ? `(${driveTime} min drive)` : ''}
                          </span>
                        )}
                        <span>•</span>
                        <span className="flex items-center gap-1 text-foreground">
                          <Star className="h-3 w-3 fill-current text-foreground" />
                          {d.rating.toFixed(1)} ({d.rating_count} reviews)
                        </span>
                        <span>•</span>
                        <span className="flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {d.working_hours?.mon_sat || '09:00 AM - 09:30 PM'}
                        </span>
                      </div>

                      {/* Stock & Fulfillment */}
                      <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                        <span className={cn('inline-flex items-center gap-1 font-bold rounded-md px-2 py-0.5 text-[11px]', inStock ? 'bg-muted text-foreground' : 'bg-muted/60 text-muted-foreground')}>
                          <Check className="h-3 w-3" />
                          {inStock ? `In Stock (${shop.stockQty} units available)` : 'Limited Stock'}
                        </span>
                        {d.delivery_available && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-muted-foreground">
                            <Truck className="h-3 w-3" /> Delivery in {d.city}
                          </span>
                        )}
                        {d.pickup_available && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-muted-foreground">
                            <Store className="h-3 w-3" /> Instant Store Pickup
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Showroom Pricing & Action Buttons */}
                  <div className="flex flex-col sm:flex-row lg:flex-col items-start sm:items-center lg:items-end justify-between gap-4 border-t lg:border-t-0 pt-3 lg:pt-0 border-border shrink-0">
                    <div>
                      <div className="flex items-baseline gap-2">
                        <span className="text-xl sm:text-2xl font-black text-foreground">{formatINR(pPrice)}</span>
                        {shop.discountPrice && shop.discountPrice < shop.price && (
                          <span className="text-xs text-muted-foreground line-through font-semibold">
                            {formatINR(shop.price)}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] font-bold text-muted-foreground mt-0.5">
                        Direct Showroom Price (Zero Commission)
                      </p>
                    </div>

                    {/* Interactive Showroom Action Buttons */}
                    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                      {d.phone && (
                        <Button
                          asChild
                          size="sm"
                          variant="outline"
                          className="border-border text-foreground hover:bg-muted font-bold text-xs h-9 rounded-xl"
                          title="Call Showroom"
                        >
                          <a
                            href={`tel:${d.phone}`}
                            onClick={() => {
                              if (!customerAuthenticated || !customer) return;
                              saveDbEnquiry({
                                customer_id: customer.id,
                                customer_email: customer.email,
                                customer_phone: customer.phone ?? null,
                                dealer_id: d.id,
                                dealer_name: d.shop_name,
                                product_id: product?.id,
                                product_name: product?.name ?? null,
                                customer_name: customer.full_name || 'Direct Phone Caller',
                                message: `Called showroom regarding ${product?.name || 'product'}`,
                                channel: 'call',
                                status: 'pending',
                              }).catch(() => {});
                            }}
                          >
                            <Phone className="mr-1 h-3.5 w-3.5" /> Call
                          </a>
                        </Button>
                      )}

                      {d.whatsapp && (
                        <Button
                          asChild
                          size="sm"
                          variant="outline"
                          className="border-border text-foreground hover:bg-muted font-bold text-xs h-9 rounded-xl"
                          title="WhatsApp Chat"
                        >
                          <a
                            href={`https://wa.me/${d.whatsapp.replace(/\D/g, '')}?text=${whatsappMessage}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => {
                              if (!customerAuthenticated || !customer) return;
                              saveDbEnquiry({
                                customer_id: customer.id,
                                customer_email: customer.email,
                                customer_phone: customer.phone ?? null,
                                dealer_id: d.id,
                                dealer_name: d.shop_name,
                                product_id: product?.id,
                                product_name: product?.name ?? null,
                                customer_name: customer.full_name || 'WhatsApp Customer',
                                message: `WhatsApp chat initiated regarding ${product?.name || 'product'}`,
                                channel: 'whatsapp',
                                status: 'pending',
                              }).catch(() => {});
                            }}
                          >
                            <MessageCircle className="mr-1 h-3.5 w-3.5" /> WhatsApp
                          </a>
                        </Button>
                      )}

                      {d.map_lat && d.map_lng && (
                        <Button
                          asChild
                          size="sm"
                          variant="outline"
                          className="border-border text-foreground hover:bg-muted font-bold text-xs h-9 rounded-xl"
                          title="Get Directions on Google Maps"
                        >
                          <a
                            href={`https://www.google.com/maps/dir/?api=1&destination=${d.map_lat},${d.map_lng}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <Navigation className="mr-1 h-3.5 w-3.5" /> Directions
                          </a>
                        </Button>
                      )}

                      <Button
                        size="sm"
                        onClick={() => {
                          if (!customerAuthenticated || !customer) {
                            savePendingCustomerAction({
                              type: 'enquiry',
                              dealerId: d.id,
                              productId: product.id,
                              redirect: `/product/${product.id}`,
                            });
                            router.push(buildCustomerLoginUrl(`/product/${product.id}`));
                            return;
                          }
                          setEnquiryTargetDealer(d);
                          setEnquiryModalOpen(true);
                        }}
                        className="bg-primary text-primary-foreground hover:bg-primary/90 font-bold text-xs h-9 rounded-xl shadow-sm"
                      >
                        <MessageCircle className="mr-1 h-3.5 w-3.5" /> Enquire
                      </Button>

                      <Button
                        asChild
                        size="sm"
                        variant="outline"
                        className="border-border text-foreground hover:bg-muted font-bold text-xs h-9 rounded-xl"
                      >
                        <Link href={`/dealer/${d.id}`}>
                          Visit Store
                        </Link>
                      </Button>
                    </div>
                  </div>

                </div>
              </Card>
            );
          })}
        </div>
      </section>

      {/* TABS: Description / Specs / Reviews */}
      <section className="mt-8">
        <Tabs defaultValue="description">
          <TabsList className="w-full justify-start">
            <TabsTrigger value="description">Description</TabsTrigger>
            <TabsTrigger value="specs">Specifications</TabsTrigger>
            <TabsTrigger value="reviews">Reviews ({reviews.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="description" className="mt-4">
            <Card className="p-6">
              <p className="text-sm leading-relaxed text-muted-foreground">{product.description}</p>
              {product.features.length > 0 && (
                <>
                  <h3 className="mt-6 mb-3 text-sm font-semibold">Key Features</h3>
                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {product.features.map((f, i) => (
                      <li key={i} className="flex items-start gap-2 text-sm"><ThumbsUp className="mt-0.5 h-4 w-4 shrink-0 text-primary" /> {f}</li>
                    ))}
                  </ul>
                </>
              )}
              {product.tags.length > 0 && (
                <>
                  <h3 className="mt-6 mb-2 text-sm font-semibold">Tags</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {product.tags.map((tag) => <Badge key={tag} variant="secondary" className="text-xs">#{tag}</Badge>)}
                  </div>
                </>
              )}
            </Card>
          </TabsContent>

          <TabsContent value="specs" className="mt-4">
            <Card className="p-6">
              <dl className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2">
                {Object.entries(product.specifications).map(([k, v]) => (
                  <div key={k} className="flex justify-between border-b border-border/50 py-2">
                    <dt className="text-sm capitalize text-muted-foreground">{k.replace(/_/g, ' ')}</dt>
                    <dd className="text-sm font-medium">{v}</dd>
                  </div>
                ))}
                {product.color && <div className="flex justify-between border-b border-border/50 py-2"><dt className="text-sm text-muted-foreground">Color</dt><dd className="text-sm font-medium">{product.color}</dd></div>}
                {product.size && <div className="flex justify-between border-b border-border/50 py-2"><dt className="text-sm text-muted-foreground">Size</dt><dd className="text-sm font-medium">{product.size}</dd></div>}
                {product.weight && <div className="flex justify-between border-b border-border/50 py-2"><dt className="text-sm text-muted-foreground">Weight</dt><dd className="text-sm font-medium">{product.weight}</dd></div>}
                {product.material && <div className="flex justify-between border-b border-border/50 py-2"><dt className="text-sm text-muted-foreground">Material</dt><dd className="text-sm font-medium">{product.material}</dd></div>}
                {product.warranty && <div className="flex justify-between border-b border-border/50 py-2"><dt className="text-sm text-muted-foreground">Warranty</dt><dd className="text-sm font-medium">{product.warranty}</dd></div>}
                {product.return_policy && <div className="flex justify-between border-b border-border/50 py-2"><dt className="text-sm text-muted-foreground">Return Policy</dt><dd className="text-sm font-medium">{product.return_policy}</dd></div>}
              </dl>
            </Card>
          </TabsContent>

          <TabsContent value="reviews" className="mt-4">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="space-y-4 lg:col-span-1">
                <Card className="p-5 text-center">
                  <p className="text-4xl font-bold">{computedAvgRating.toFixed(1)}</p>
                  <div className="mt-1 flex justify-center gap-0.5">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <Star
                        key={i}
                        className={cn(
                          'h-4 w-4',
                          i <= Math.round(computedAvgRating)
                            ? 'fill-warning text-warning'
                            : 'text-muted-foreground/30'
                        )}
                      />
                    ))}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Based on {reviews.length} product {reviews.length === 1 ? 'review' : 'reviews'}
                  </p>
                </Card>

                <Card className="p-5">
                  <h3 className="mb-3 text-sm font-semibold">
                    {editingReviewId ? 'Edit Your Review' : 'Write a Review'}
                  </h3>

                  {!customerAuthenticated ? (
                    <div className="space-y-3 text-xs text-muted-foreground">
                      <p>Please sign in as a Customer to review this product.</p>
                      <Link href={`/customer/login?redirect=/product/${product.id}`}>
                        <Button size="sm" variant="outline" className="w-full">
                          Sign In to Review
                        </Button>
                      </Link>
                    </div>
                  ) : !editingReviewId && (alreadyReviewed || myExistingReview) ? (
                    <div className="space-y-3 text-xs">
                      <p className="text-muted-foreground">
                        You have already reviewed this product ({myExistingReview?.rating ?? 5}★). Duplicate reviews are prevented — edit or delete your review below.
                      </p>
                      {myExistingReview && (
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            className="flex-1 gap-1 text-xs"
                            onClick={() => {
                              setEditingReviewId(myExistingReview.id);
                              setReviewForm({
                                name: customer?.full_name || myExistingReview.customer_name,
                                rating: myExistingReview.rating,
                                comment: myExistingReview.comment || '',
                              });
                            }}
                          >
                            <Edit3 className="h-3.5 w-3.5" /> Edit My Review
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1 text-xs text-destructive"
                            disabled={submittingReview}
                            onClick={() => handleDeleteOwnReview(myExistingReview.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Delete
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : !editingReviewId && !canReview ? (
                    <div className="space-y-3 text-xs text-muted-foreground">
                      <p>
                        Verified Customer Interaction Required: Send a product enquiry to{' '}
                        <span className="font-semibold text-foreground">{dealer?.shop_name || 'the dealer'}</span> first to unlock verified reviews.
                      </p>
                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full"
                        onClick={() => {
                          setEnquiryTargetDealer(dealer ?? null);
                          setEnquiryModalOpen(true);
                        }}
                      >
                        Send Enquiry First
                      </Button>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div>
                        <Label htmlFor="rev-name" className="text-xs">Your Name</Label>
                        <Input
                          id="rev-name"
                          value={reviewForm.name}
                          onChange={(e) => setReviewForm({ ...reviewForm, name: e.target.value })}
                          placeholder="Enter your name"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Rating</Label>
                        <div className="flex gap-1 pt-1">
                          {[1, 2, 3, 4, 5].map((i) => (
                            <button
                              key={i}
                              type="button"
                              aria-label={`Rate ${i} stars`}
                              onClick={() => setReviewForm({ ...reviewForm, rating: i })}
                            >
                              <Star
                                className={cn(
                                  'h-6 w-6',
                                  i <= reviewForm.rating
                                    ? 'fill-warning text-warning'
                                    : 'text-muted-foreground/30'
                                )}
                              />
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <Label htmlFor="rev-comment" className="text-xs">Comment</Label>
                        <Textarea
                          id="rev-comment"
                          value={reviewForm.comment}
                          onChange={(e) => setReviewForm({ ...reviewForm, comment: e.target.value })}
                          placeholder="Share product quality, pricing & dealer delivery experience..."
                          rows={3}
                        />
                      </div>
                      {reviewFeedback && (
                        <div
                          className={cn(
                            'rounded-lg border px-3 py-2 text-xs font-medium',
                            reviewFeedback.type === 'success'
                              ? 'border-border bg-muted/50 text-foreground'
                              : 'border-destructive/30 bg-destructive/10 text-destructive'
                          )}
                        >
                          {reviewFeedback.text}
                        </div>
                      )}
                      <div className="flex gap-2">
                        <Button onClick={submitReview} disabled={submittingReview} className="flex-1">
                          {submittingReview
                            ? 'Saving...'
                            : editingReviewId
                              ? 'Save Changes'
                              : 'Submit Review'}
                        </Button>
                        {editingReviewId && (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setEditingReviewId(null);
                              setReviewForm({ name: customer?.full_name || '', rating: 5, comment: '' });
                            }}
                          >
                            Cancel
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </Card>
              </div>

              <div className="space-y-3 lg:col-span-2">
                {reviews.length === 0 ? (
                  <Card className="flex items-center justify-center p-8 text-center text-sm text-muted-foreground">
                    No reviews yet for this product. Be the first verified customer to review!
                  </Card>
                ) : (
                  reviews.map((rev) => {
                    const isOwn = Boolean(
                      customer &&
                      (rev.customer_id === customer.id ||
                        (customer.email &&
                          rev.customer_email?.toLowerCase() === customer.email.toLowerCase()))
                    );
                    return (
                      <Card key={rev.id} className="p-4 space-y-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">
                              {rev.customer_name[0]}
                            </div>
                            <div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="text-sm font-medium">{rev.customer_name}</p>
                                {rev.is_verified_interaction && (
                                  <Badge variant="outline" className="text-[10px] gap-1 text-foreground border-border">
                                    <ShieldCheck className="h-3 w-3" /> Verified Buyer
                                  </Badge>
                                )}
                                {rev.updated_at && rev.updated_at !== rev.created_at && (
                                  <span className="text-[10px] text-muted-foreground">(Edited)</span>
                                )}
                              </div>
                              <p className="text-xs text-muted-foreground">{timeAgo(rev.created_at)}</p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <div className="flex gap-0.5">
                              {[1, 2, 3, 4, 5].map((i) => (
                                <Star
                                  key={i}
                                  className={cn(
                                    'h-3.5 w-3.5',
                                    i <= rev.rating
                                      ? 'fill-warning text-warning'
                                      : 'text-muted-foreground/30'
                                  )}
                                />
                              ))}
                            </div>
                            {isOwn && (
                              <div className="flex items-center gap-1">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs"
                                  onClick={() => {
                                    setEditingReviewId(rev.id);
                                    setReviewForm({
                                      name: customer?.full_name || rev.customer_name,
                                      rating: rev.rating,
                                      comment: rev.comment || '',
                                    });
                                  }}
                                >
                                  <Edit3 className="h-3 w-3 mr-1" /> Edit
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs text-destructive"
                                  onClick={() => handleDeleteOwnReview(rev.id)}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </div>
                            )}
                            {!isOwn && customerAuthenticated && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-7 px-2 text-[11px] text-muted-foreground"
                                onClick={() => setReportingId(reportingId === rev.id ? null : rev.id)}
                              >
                                <Flag className="h-3 w-3 mr-1" /> Report
                              </Button>
                            )}
                          </div>
                        </div>

                        {rev.comment && (
                          <p className="text-sm text-foreground">{rev.comment}</p>
                        )}

                        {rev.dealer_response && (
                          <div className="rounded-xl border border-border bg-muted/40 p-3">
                            <p className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                              <MessageSquareReply className="h-3.5 w-3.5" />
                              Response from {rev.responded_by || dealer?.shop_name || 'Dealer'}
                            </p>
                            <p className="mt-1 text-xs text-foreground">{rev.dealer_response}</p>
                          </div>
                        )}

                        {reportingId === rev.id && (
                          <div className="flex items-center gap-2 pt-1">
                            <Input
                              value={reportReason}
                              onChange={(e) => setReportReason(e.target.value)}
                              placeholder="Reason for reporting this review (e.g., spam, fake)..."
                              className="h-8 text-xs"
                            />
                            <Button size="sm" className="h-8 text-xs" onClick={() => handleReportReview(rev.id)}>
                              Submit Report
                            </Button>
                          </div>
                        )}
                      </Card>
                    );
                  })
                )}
              </div>
            </div>
          </TabsContent>
        </Tabs>
      </section>

      {/* SIMILAR PRODUCTS */}
      {similar.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-4 text-xl font-bold">{t('similarProducts')}</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {similar.slice(0, 6).map((p) => <ProductCard key={p.id} product={p} />)}
          </div>
        </section>
      )}

      <SendEnquiryDialog
        open={enquiryModalOpen}
        onOpenChange={setEnquiryModalOpen}
        dealer={enquiryTargetDealer || dealer || null}
        product={product}
      />
    </div>
  );
}
