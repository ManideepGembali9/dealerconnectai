'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Store,
  MapPin,
  ChevronDown,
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
import { getAllPinCentroids, getPinCentroid, isValidIndianPin } from '@/lib/geo';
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

export function SiteHeader() {
  const pathname = usePathname();
  const { wishlist, compare, cartCount, location, setLocation, appSettings, t } = useApp();
  const { customer, customerAuthenticated, updateCustomerProfile } = useAuth();

  const [locationDialogOpen, setLocationDialogOpen] = useState(false);
  const [pinInput, setPinInput] = useState(location.pinCode || '');
  const [locError, setLocError] = useState<string | null>(null);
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

      setLocationDialogOpen(false);
      toast.success(`Location updated to ${next.label}`);
    } finally {
      setSavingLoc(false);
    }
  };

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocError(null);
    const cleanPin = pinInput.trim();
    if (!isValidIndianPin(cleanPin)) {
      setLocError('Please enter a valid 6-digit Indian postal PIN code.');
      return;
    }
    const centroid = getPinCentroid(cleanPin);
    await applySelectedLocation({
      pinCode: cleanPin,
      label: centroid?.label || `PIN ${cleanPin}`,
      city: centroid?.city || `PIN ${cleanPin}`,
      lat: centroid?.lat ?? null,
      lng: centroid?.lng ?? null,
    });
  };

  const handleUseCurrentLocation = () => {
    setLocError(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocError('Geolocation is not supported by your browser. Enter a 6-digit PIN code instead.');
      return;
    }
    setDetectingGps(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        setDetectingGps(false);
        await applySelectedLocation({
          pinCode: location.pinCode || null,
          label: 'Current Location',
          city: 'Current Location',
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        });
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

  const quickCities = Object.entries(getAllPinCentroids()).slice(0, 6);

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

          {/* Right Upper: Location Selector (Replaces Bell Notification Icon) */}
          <button
            type="button"
            onClick={() => {
              setPinInput(location.pinCode || customer?.pin_code || '');
              setLocError(null);
              setLocationDialogOpen(true);
            }}
            data-testid="header-location-selector"
            aria-label="Select Location"
            className="flex max-w-[180px] sm:max-w-[230px] items-center gap-1.5 rounded-xl border border-border bg-card px-2.5 py-2 text-left text-foreground hover:bg-muted transition-colors active:scale-95 shadow-xs"
          >
            <MapPin className="h-4 w-4 shrink-0 text-foreground" />
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[11px] sm:text-xs font-bold text-foreground">
                {activeLocationDisplay}
              </p>
              <p className="text-[9px] sm:text-[10px] text-muted-foreground truncate">
                Change Location
              </p>
            </div>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>
        </div>
      </header>

      {/* Location Selector Modal */}
      <Dialog open={locationDialogOpen} onOpenChange={setLocationDialogOpen}>
        <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md rounded-2xl border border-border bg-card text-foreground p-4 sm:p-6">
          <DialogHeader className="text-left space-y-1">
            <DialogTitle className="flex items-center gap-2 text-base font-black text-foreground">
              <MapPin className="h-4 w-4 text-foreground" /> Select Delivery &amp; Shop Location
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Enter your 6-digit Indian PIN code or use GPS to find verified nearby shops and live stock.
            </DialogDescription>
          </DialogHeader>

          {locError && (
            <div className="flex items-start gap-2 rounded-xl border border-border bg-muted px-3 py-2 text-xs font-medium text-foreground">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-foreground" />
              <span>{locError}</span>
            </div>
          )}

          <form onSubmit={handlePinSubmit} className="space-y-3">
            <div>
              <Label htmlFor="header-pin-input" className="text-xs font-bold text-foreground">
                6-Digit PIN Code
              </Label>
              <div className="mt-1.5 flex gap-2">
                <Input
                  id="header-pin-input"
                  value={pinInput}
                  onChange={(e) => {
                    setLocError(null);
                    setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                  }}
                  placeholder="Enter 6-digit PIN code (e.g. 535573)"
                  inputMode="numeric"
                  maxLength={6}
                  className="h-10 rounded-xl text-sm font-semibold"
                />
                <Button
                  type="submit"
                  disabled={savingLoc}
                  className="h-10 rounded-xl bg-primary px-4 text-xs font-bold text-primary-foreground hover:bg-primary/90 shrink-0"
                >
                  {savingLoc ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Apply'}
                </Button>
              </div>
            </div>
          </form>

          <Button
            type="button"
            variant="outline"
            onClick={handleUseCurrentLocation}
            disabled={detectingGps || savingLoc}
            className="w-full h-10 rounded-xl border-border text-xs font-bold justify-center gap-2"
          >
            {detectingGps ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <LocateFixed className="h-4 w-4" />
            )}
            <span>{detectingGps ? 'Detecting GPS Location...' : 'Use Current Location (GPS)'}</span>
          </Button>

          <div className="space-y-1.5 pt-1">
            <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
              Popular Service Areas
            </p>
            <div className="grid grid-cols-2 gap-2">
              {quickCities.map(([pin, info]) => {
                const isSelected = location.pinCode === pin;
                return (
                  <button
                    key={pin}
                    type="button"
                    disabled={savingLoc}
                    onClick={() =>
                      applySelectedLocation({
                        pinCode: pin,
                        label: info.label,
                        city: info.city,
                        lat: info.lat,
                        lng: info.lng,
                      })
                    }
                    className={cn(
                      'flex items-center justify-between gap-1.5 rounded-xl border px-3 py-2 text-left text-xs transition-colors',
                      isSelected
                        ? 'border-primary bg-primary text-primary-foreground font-bold'
                        : 'border-border bg-background text-foreground hover:bg-muted font-medium'
                    )}
                  >
                    <div className="min-w-0">
                      <p className="truncate">{info.city}</p>
                      <p className={cn('text-[10px]', isSelected ? 'text-primary-foreground/80' : 'text-muted-foreground')}>
                        PIN {pin}
                      </p>
                    </div>
                    {isSelected && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
