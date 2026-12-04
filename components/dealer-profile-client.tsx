
'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  Clock,
  Heart,
  MapPin,
  MessageCircle,
  Navigation,
  Phone,
  Share2,
  ShoppingBag,
  Store,
  Truck,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { toast } from 'sonner';

import { ProductCard } from '@/components/product-card';
import { SendEnquiryDialog } from '@/components/send-enquiry-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui/tabs';

import {
  fetchDealerById,
  fetchProducts,
} from '@/lib/data';
import { useAuth } from '@/lib/auth';
import { formatDistance, haversineKm } from '@/lib/geo';
import { useApp } from '@/lib/providers';
import {
  buildCustomerLoginUrl,
  clearPendingCustomerAction,
  peekPendingCustomerAction,
  savePendingCustomerAction,
} from '@/lib/pending-action';
import { useRealtimeSync } from '@/lib/realtime-client';
import type { Dealer, Product } from '@/lib/supabase';
import { cn } from '@/lib/utils';

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const DAY_LABELS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

export function DealerProfileClient({ id }: { id: string }) {
  const router = useRouter();

  const {
    location,
    savedDealers: saved,
    toggleSavedDealer,
  } = useApp();

  const { customer, customerAuthenticated } = useAuth();

  const [dealer, setDealer] = useState<Dealer | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [productSearch, setProductSearch] = useState('');
  const [enquiryOpen, setEnquiryOpen] = useState(false);

  const loadDealerData = useCallback(async () => {
    try {
      const [dealerData, productData] = await Promise.all([
        fetchDealerById(id),
        fetchProducts({ dealerId: id, limit: 100 }),
      ]);

      setDealer(dealerData);
      setProducts(productData);
    } catch (error) {
      console.error('Failed to load dealer profile:', error);
      toast.error('Unable to load shop information.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    void loadDealerData();

    const handleSync = () => {
      void loadDealerData();
    };

    window.addEventListener('dc-sync-event', handleSync);
    window.addEventListener('storage', handleSync);

    return () => {
      window.removeEventListener('dc-sync-event', handleSync);
      window.removeEventListener('storage', handleSync);
    };
  }, [id, loadDealerData]);

  useRealtimeSync(
    ['dealers', 'products', 'enquiries'],
    () => {
      void loadDealerData();
    },
    {
      onReconnect: () => {
        void loadDealerData();
      },
    }
  );

  const filteredProducts = products.filter((product) => {
    const query = productSearch.trim().toLowerCase();

    if (!query) return true;

    const nameMatches = product.name.toLowerCase().includes(query);

    const tagsMatch = (product.tags ?? []).some((tag) =>
      tag.toLowerCase().includes(query)
    );

    return nameMatches || tagsMatch;
  });

  useEffect(() => {
    if (!customerAuthenticated || !dealer) return;
    const pending = peekPendingCustomerAction();
    if (pending?.type === 'enquiry' && pending.dealerId === dealer.id) {
      setEnquiryOpen(true);
      clearPendingCustomerAction();
    }
  }, [customerAuthenticated, dealer]);

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-20 text-center">
        <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        <p className="mt-3 text-sm text-muted-foreground">
          Loading shop details...
        </p>
      </div>
    );
  }

  if (!dealer) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col items-center justify-center gap-3 px-4 py-24 text-center">
        <Store className="h-12 w-12 text-muted-foreground" />
        <h1 className="text-xl font-bold">Shop not found</h1>
        <Button onClick={() => router.push('/nearby')}>
          Find nearby shops
        </Button>
      </div>
    );
  }

  const distance =
    dealer.map_lat != null &&
      dealer.map_lng != null &&
      location.lat != null &&
      location.lng != null
      ? haversineKm(
        location.lat,
        location.lng,
        dealer.map_lat,
        dealer.map_lng
      )
      : null;

  const isSaved = saved.includes(dealer.id);

  const handleShare = async () => {
    const url = window.location.href;

    if (navigator.share) {
      try {
        await navigator.share({
          title: dealer.shop_name,
          url,
        });
      } catch (error) {
        if (error instanceof Error && error.name !== 'AbortError') {
          toast.error('Unable to share shop.');
        }
      }
      return;
    }

    try {
      await navigator.clipboard.writeText(url);
      toast.success('Link copied!');
    } catch {
      toast.error('Unable to copy link.');
    }
  };

  return (
    <div>
      {/* Shop Banner */}
      <div className="relative h-48 overflow-hidden bg-gradient-to-br from-primary/20 to-accent/20 sm:h-64">
        {dealer.banner_url && (
          <Image
            src={dealer.banner_url}
            alt={dealer.shop_name}
            fill
            sizes="100vw"
            className="object-cover"
            priority
          />
        )}

        <div className="absolute inset-0 bg-gradient-to-t from-black/40 to-transparent" />

        <button
          type="button"
          onClick={() => router.back()}
          aria-label="Go back"
          className="absolute left-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-background/80 backdrop-blur hover:bg-background"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>

        <button
          type="button"
          onClick={handleShare}
          aria-label="Share shop"
          className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-background/80 backdrop-blur hover:bg-background"
        >
          <Share2 className="h-5 w-5" />
        </button>
      </div>

      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        {/* Shop Profile Header */}
        <div className="relative -mt-12 flex flex-col gap-4 sm:-mt-16 sm:flex-row sm:items-end">
          <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-2xl border-4 border-background bg-background shadow-lg sm:h-32 sm:w-32">
            <Image
              src={
                dealer.logo_url ||
                'https://images.pexels.com/photos/264537/pexels-photo-264537.jpeg?auto=compress&cs=tinysrgb&w=200'
              }
              alt={dealer.shop_name}
              fill
              sizes="128px"
              className="object-cover"
            />
          </div>

          <div className="flex-1 pb-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold sm:text-2xl">
                {dealer.shop_name}
              </h1>

              <Badge className="bg-success/15 text-success">
                <Check className="mr-1 h-3 w-3" />
                Verified
              </Badge>
            </div>

            <p className="text-sm text-muted-foreground">
              {dealer.category?.name} · {dealer.owner_name}
            </p>

            <div className="mt-1 flex flex-wrap items-center gap-3 text-sm">
              <span className="flex items-center gap-1 text-muted-foreground">
                <ShoppingBag className="h-4 w-4" />
                {products.length} products
              </span>

              {distance !== null && (
                <span className="flex items-center gap-1 font-medium text-primary">
                  <MapPin className="h-4 w-4" />
                  {formatDistance(distance)} away
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                if (!customerAuthenticated || !customer) {
                  savePendingCustomerAction({
                    type: 'enquiry',
                    dealerId: dealer.id,
                    redirect: `/dealer/${dealer.id}`,
                  });
                  router.push(buildCustomerLoginUrl(`/dealer/${dealer.id}`));
                  return;
                }
                setEnquiryOpen(true);
              }}
            >
              <MessageCircle className="mr-1.5 h-4 w-4" />
              Send Enquiry
            </Button>
            <Button
              variant={isSaved ? 'default' : 'outline'}
              onClick={() => {
                if (!customerAuthenticated) {
                  savePendingCustomerAction({
                    type: 'save_dealer',
                    dealerId: dealer.id,
                    redirect: `/dealer/${dealer.id}`,
                  });
                  router.push(buildCustomerLoginUrl(`/dealer/${dealer.id}`));
                  return;
                }
                toggleSavedDealer(dealer.id);
              }}
            >
              <Heart className={cn('mr-1.5 h-4 w-4', isSaved && 'fill-current')} /> {isSaved ? 'Saved' : 'Save Shop'}
            </Button>
          </div>
        </div>

        {/* Shop Contact Information */}
        <Card className="mt-4 flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <span className="flex items-center gap-1.5">
              <MapPin className="h-4 w-4 text-primary" />
              {dealer.address}, {dealer.city}, {dealer.state} - {dealer.pin_code}
            </span>

            {dealer.delivery_available && (
              <Badge variant="outline" className="text-success">
                <Truck className="mr-1 h-3 w-3" />
                Delivery
              </Badge>
            )}

            {dealer.pickup_available && (
              <Badge variant="outline">
                <Store className="mr-1 h-3 w-3" />
                Pickup
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" variant="outline">
              <Link href={`tel:${dealer.phone}`}>
                <Phone className="mr-1 h-4 w-4" />
                Call
              </Link>
            </Button>

            {dealer.whatsapp && (
              <Button
                asChild
                size="sm"
                variant="outline"
                className="border-success/40 text-success hover:bg-success/10"
              >
                <Link
                  href={`https://wa.me/91${dealer.whatsapp.replace(/\D/g, '')}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <MessageCircle className="mr-1 h-4 w-4" />
                  WhatsApp
                </Link>
              </Button>
            )}

            {dealer.map_lat != null && dealer.map_lng != null && (
              <Button asChild size="sm">
                <Link
                  href={`https://www.google.com/maps/dir/?api=1&destination=${dealer.map_lat},${dealer.map_lng}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Navigation className="mr-1 h-4 w-4" />
                  Directions
                </Link>
              </Button>
            )}
          </div>
        </Card>

        {/* Shop Tabs */}
        <Tabs defaultValue="products" className="mt-6">
          <TabsList>
            <TabsTrigger value="products">
              Products ({products.length})
            </TabsTrigger>
            <TabsTrigger value="about">About</TabsTrigger>
            <TabsTrigger value="hours">Hours</TabsTrigger>
          </TabsList>

          {/* Products */}
          <TabsContent value="products" className="mt-4">
            <input
              value={productSearch}
              onChange={(event) => setProductSearch(event.target.value)}
              placeholder="Search this shop's products..."
              aria-label="Search shop products"
              className="mb-4 h-10 w-full rounded-lg border border-border bg-background px-4 text-sm outline-none focus:border-primary"
            />

            {filteredProducts.length === 0 ? (
              <Card className="p-12 text-center text-sm text-muted-foreground">
                No products found in this shop.
              </Card>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {filteredProducts.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    distanceKm={distance ?? undefined}
                  />
                ))}
              </div>
            )}
          </TabsContent>

          {/* About */}
          <TabsContent value="about" className="mt-4">
            <Card className="p-6">
              <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <InfoRow
                  icon={Store}
                  label="Shop Name"
                  value={dealer.shop_name}
                />

                <InfoRow
                  icon={ShoppingBag}
                  label="Owner"
                  value={dealer.owner_name}
                />

                <InfoRow
                  icon={MapPin}
                  label="Address"
                  value={`${dealer.address}, ${dealer.village ?? ''} ${dealer.city}, ${dealer.state} - ${dealer.pin_code}`}
                />

                <InfoRow
                  icon={Phone}
                  label="Phone"
                  value={dealer.phone}
                />

                {dealer.whatsapp && (
                  <InfoRow
                    icon={MessageCircle}
                    label="WhatsApp"
                    value={dealer.whatsapp}
                  />
                )}

                {dealer.gst_number && (
                  <InfoRow
                    icon={Check}
                    label="GST Number"
                    value={dealer.gst_number}
                  />
                )}

                <InfoRow
                  icon={ShoppingBag}
                  label="Total Products"
                  value={String(products.length)}
                />

                <InfoRow
                  icon={Truck}
                  label="Home Delivery"
                  value={
                    dealer.delivery_available
                      ? `Yes (within ${dealer.home_delivery_radius_km} km)`
                      : 'No'
                  }
                />
              </dl>
            </Card>
          </TabsContent>

          {/* Working Hours */}
          <TabsContent value="hours" className="mt-4">
            <Card className="p-6">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                <Clock className="h-4 w-4" />
                Working Hours
              </h3>

              <dl className="space-y-2">
                {DAYS.map((day, index) => {
                  const hours = dealer.working_hours?.[day];

                  const today =
                    new Date()
                      .toLocaleDateString('en-US', {
                        weekday: 'short',
                      })
                      .toLowerCase() === day;

                  return (
                    <div
                      key={day}
                      className={cn(
                        'flex items-center justify-between rounded-lg px-3 py-2 text-sm',
                        today && 'bg-primary/5'
                      )}
                    >
                      <dt
                        className={cn(
                          today && 'font-semibold text-primary'
                        )}
                      >
                        {DAY_LABELS[index]}
                      </dt>

                      <dd
                        className={cn(
                          !hours || hours === 'closed'
                            ? 'text-destructive'
                            : ''
                        )}
                      >
                        {hours === 'closed' || !hours
                          ? 'Closed'
                          : hours === '24hours'
                            ? '24 Hours'
                            : hours}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <SendEnquiryDialog
        open={enquiryOpen}
        onOpenChange={setEnquiryOpen}
        dealer={dealer}
      />
    </div>
  );
}

function InfoRow({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon;
  label: string;
  value: string | null | undefined;
}) {
  return (
    <div className="flex items-start gap-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <Icon className="h-4 w-4" />
      </div>

      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="break-words text-sm font-medium">
          {value || 'Not provided'}
        </p>
      </div>
    </div>
  );
}
