'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Store,
  MapPin,
  LocateFixed,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Home,
  LayoutGrid,
  Heart,
  GitCompareArrows,
  ShoppingCart,
  User,
} from 'lucide-react';
import Image from 'next/image';
import { useApp } from '@/lib/providers';
import { useAuth } from '@/lib/auth';
import { isValidIndianPin } from '@/lib/geo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

type ResolvedPinPreview = {
  pinCode: string | null;
  area?: string | null;
  city: string;
  state?: string | null;
  label: string;
  lat: number | null;
  lng: number | null;
};

export function SiteHeader() {
  const pathname = usePathname();
  const { wishlist, compare, cartCount, location, setLocation, appSettings, t } = useApp();
  const { customer, customerAuthenticated, updateCustomerProfile } = useAuth();

  const [locationDialogOpen, setLocationDialogOpen] = useState(false);
  const [pinInput, setPinInput] = useState(location.pinCode || '');
  const [locError, setLocError] = useState<string | null>(null);
  const [lookingUpPin, setLookingUpPin] = useState(false);
  const [resolvedPreview, setResolvedPreview] = useState<ResolvedPinPreview | null>(null);
  const [detectingGps, setDetectingGps] = useState(false);
  const [savingLoc, setSavingLoc] = useState(false);

  const navItems = [
    {
      href: '/',
      label: t('home') || 'Home',
      icon: Home,
      isActive: pathname === '/',
    },
    {
      href: '/categories',
      label: t('categories') || 'Category',
      icon: LayoutGrid,
      isActive: pathname.startsWith('/categories'),
    },
    {
      href: customerAuthenticated ? '/wishlist' : '/customer/login?redirect=/wishlist',
      label: t('wishlist') || 'Wishlist',
      icon: Heart,
      badge: customerAuthenticated ? wishlist.length : 0,
      isActive: pathname.startsWith('/wishlist'),
    },
    {
      href: '/compare',
      label: 'Compare',
      icon: GitCompareArrows,
      badge: compare.length,
      isActive: pathname.startsWith('/compare'),
    },
    {
      href: customerAuthenticated ? '/cart' : '/customer/login?redirect=/cart',
      label: t('cart') || 'Cart',
      icon: ShoppingCart,
      badge: customerAuthenticated ? cartCount : 0,
      isActive: pathname.startsWith('/cart'),
    },
    {
      href: customerAuthenticated ? '/profile' : '/customer/login?redirect=/profile',
      label: t('myProfile') || 'Profile',
      icon: User,
      isActive:
        pathname === '/profile' ||
        pathname.startsWith('/profile') ||
        pathname.startsWith('/customer/'),
    },
  ];

  const customerInitials = customer?.full_name
    ? customer.full_name
        .split(' ')
        .map((n) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2)
    : null;

  const activeLocationDisplay = location.label
    ? location.pinCode && !location.label.includes(location.pinCode)
      ? `${location.label.split(',')[0]}, ${location.pinCode}`
      : location.label
    : location.pinCode
      ? `PIN ${location.pinCode}`
      : customer?.preferred_city
        ? `${customer.preferred_city}${customer.pin_code ? `, ${customer.pin_code}` : ''}`
        : 'Select Location';

  const applySelectedLocation = async (next: {
    pinCode: string | null;
    label: string;
    city?: string;
    lat: number | null;
    lng: number | null;
  }) => {
    setSavingLoc(true);
    try {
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
        });
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('dc-sync-event', { detail: { topic: 'location' } }));
      }

      setResolvedPreview(null);
      setLocationDialogOpen(false);
      toast.success(`Location updated to ${next.label}`);
    } finally {
      setSavingLoc(false);
    }
  };

  const handleLookupPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocError(null);
    setResolvedPreview(null);
    const cleanPin = pinInput.trim();
    if (!isValidIndianPin(cleanPin)) {
      setLocError('Please enter a valid 6-digit Indian postal PIN code.');
      return;
    }

    setLookingUpPin(true);
    try {
      const res = await fetch(`/api/pincode?pin=${encodeURIComponent(cleanPin)}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok || !data?.found) {
        setLocError(
          data?.error || `PIN code ${cleanPin} was not found. Please check the digits and try again.`
        );
        return;
      }
      setResolvedPreview({
        pinCode: data.pinCode || cleanPin,
        area: data.area || data.city || null,
        city: data.city || data.area || `PIN ${cleanPin}`,
        state: data.state || null,
        label: data.label || `${data.city || cleanPin} (${cleanPin})`,
        lat: typeof data.lat === 'number' ? data.lat : null,
        lng: typeof data.lng === 'number' ? data.lng : null,
      });
    } catch {
      setLocError('Unable to verify PIN code right now. Please try again.');
    } finally {
      setLookingUpPin(false);
    }
  };

  const handleConfirmPinLocation = async () => {
    if (!resolvedPreview) return;
    await applySelectedLocation({
      pinCode: resolvedPreview.pinCode,
      label: resolvedPreview.label,
      city: resolvedPreview.city,
      lat: resolvedPreview.lat,
      lng: resolvedPreview.lng,
    });
  };

  const handleUseCurrentLocation = () => {
    setLocError(null);
    setResolvedPreview(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocError('Geolocation is not supported by your browser. Enter a 6-digit PIN code instead.');
      return;
    }
    setDetectingGps(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          const res = await fetch(
            `/api/pincode?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
            { cache: 'no-store' }
          );
          const data = res.ok ? await res.json() : null;
          await applySelectedLocation({
            pinCode: data?.pinCode || location.pinCode || null,
            label: data?.label || `Current GPS (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
            city: data?.city || 'Current Location',
            lat,
            lng,
          });
        } catch {
          setLocError('Could not resolve your live GPS address. Please try again or enter a PIN code.');
        } finally {
          setDetectingGps(false);
        }
      },
      (err) => {
        setDetectingGps(false);
        setLocError(
          err.code === 1
            ? 'Location access denied. Allow browser location permission or enter a 6-digit PIN code.'
            : 'Unable to detect GPS location right now. Please enter a 6-digit PIN code.'
        );
      },
      { timeout: 10000 }
    );
  };

  return (
    <>
      <header
        data-site-header="global"
        className="sticky top-0 z-40 w-full border-b border-border bg-background/95 backdrop-blur text-foreground shadow-xs transition-colors"
      >
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-2 sm:gap-4 px-3.5 sm:px-6">
          {/* Brand Logo & Name */}
          <Link
            href="/"
            className="flex shrink-0 items-center gap-2 transition-transform active:scale-95"
          >
            <div className="relative flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center overflow-hidden rounded-xl bg-primary text-primary-foreground font-black shadow-xs">
              {appSettings.logo_url ? (
                <Image
                  src={appSettings.logo_url}
                  alt={appSettings.app_name || 'DealerConnect AI'}
                  fill
                  sizes="40px"
                  className="object-cover"
                />
              ) : (
                <Store className="h-5 w-5 sm:h-6 sm:w-6" />
              )}
            </div>
            <div className="text-left">
              <span className="text-sm sm:text-lg font-black tracking-tight text-foreground">
                {appSettings.app_name || 'DealerConnect AI'}
              </span>
            </div>
          </Link>

          {/* Responsive Tablet & Desktop Navigation (hidden on mobile < 768px) */}
          <nav
            aria-label="Primary Navigation"
            className="hidden md:flex items-center gap-1 lg:gap-1.5"
          >
            {navItems.map((item) => {
              const IconComp = item.icon;
              return (
                <Link
                  key={item.label}
                  href={item.href}
                  className={cn(
                    'relative flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs lg:text-sm font-semibold transition-all duration-150 active:scale-95',
                    item.isActive
                      ? 'bg-primary text-primary-foreground font-bold shadow-xs'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                >
                  {item.label === 'Profile' && customerInitials ? (
                    <span
                      className={cn(
                        'flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-black',
                        item.isActive
                          ? 'bg-primary-foreground text-primary'
                          : 'bg-muted text-foreground border border-border'
                      )}
                    >
                      {customerInitials}
                    </span>
                  ) : (
                    <IconComp className="h-4 w-4 shrink-0" />
                  )}
                  <span>{item.label}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span
                      className={cn(
                        'ml-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-black',
                        item.isActive
                          ? 'bg-primary-foreground text-primary'
                          : 'bg-primary text-primary-foreground'
                      )}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          {/* Right Upper: Location Icon Only */}
          <button
            type="button"
            onClick={() => {
              setPinInput(location.pinCode || customer?.pin_code || '');
              setLocError(null);
              setResolvedPreview(null);
              setLocationDialogOpen(true);
            }}
            data-testid="header-location-selector"
            aria-label="Select Location"
            title={activeLocationDisplay}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-card text-foreground hover:bg-muted transition-colors active:scale-95 shadow-xs"
          >
            <MapPin className="h-4 w-4 shrink-0 text-foreground" />
          </button>
        </div>
      </header>

      {/* Location Selector Modal (2 Options Only: Live Location & Enter PIN Code) */}
      <Dialog open={locationDialogOpen} onOpenChange={setLocationDialogOpen}>
        <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md rounded-2xl border border-border bg-card text-foreground p-4 sm:p-6">
          <DialogHeader className="text-left space-y-1">
            <DialogTitle className="flex items-center gap-2 text-base font-black text-foreground">
              <MapPin className="h-4 w-4 text-foreground" /> Choose Your Location
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Currently set to: <span className="font-semibold text-foreground">{activeLocationDisplay}</span>
            </DialogDescription>
          </DialogHeader>

          {locError && (
            <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{locError}</span>
            </div>
          )}

          <div className="space-y-4">
            {/* Option 1: Live Location */}
            <Button
              type="button"
              variant="outline"
              onClick={handleUseCurrentLocation}
              disabled={detectingGps || savingLoc || lookingUpPin}
              className="w-full h-11 rounded-xl border-border text-xs font-bold justify-center gap-2"
            >
              {detectingGps ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <LocateFixed className="h-4 w-4" />
              )}
              <span>{detectingGps ? 'Detecting Live Location...' : 'Use Live Location'}</span>
            </Button>

            {/* Option 2: Enter PIN Code */}
            <form onSubmit={handleLookupPin} className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5">
              <Label htmlFor="header-pin-input" className="text-xs font-bold text-foreground block">
                Enter PIN Code
              </Label>
              <div className="flex gap-2">
                <Input
                  id="header-pin-input"
                  value={pinInput}
                  onChange={(e) => {
                    setLocError(null);
                    setResolvedPreview(null);
                    setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                  }}
                  placeholder="Enter 6-digit Indian PIN code"
                  inputMode="numeric"
                  maxLength={6}
                  className="h-10 rounded-xl text-sm font-semibold bg-background"
                />
                <Button
                  type="submit"
                  disabled={lookingUpPin || savingLoc || pinInput.trim().length !== 6}
                  className="h-10 rounded-xl bg-primary px-4 text-xs font-bold text-primary-foreground hover:bg-primary/90 shrink-0"
                >
                  {lookingUpPin ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Lookup'}
                </Button>
              </div>

              {resolvedPreview && (
                <div className="rounded-xl border border-border bg-card p-3 space-y-2.5">
                  <div className="flex items-start gap-2">
                    <CheckCircle2 className="h-4 w-4 text-foreground shrink-0 mt-0.5" />
                    <div className="text-xs space-y-0.5">
                      <p className="font-bold text-foreground">{resolvedPreview.label}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {[resolvedPreview.area, resolvedPreview.city, resolvedPreview.state]
                          .filter(Boolean)
                          .join(', ')}{' '}
                        • PIN {resolvedPreview.pinCode}
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    disabled={savingLoc}
                    onClick={handleConfirmPinLocation}
                    className="w-full h-9 rounded-xl bg-primary text-xs font-bold text-primary-foreground hover:bg-primary/90"
                  >
                    {savingLoc ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Confirm Location'}
                  </Button>
                </div>
              )}
            </form>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
