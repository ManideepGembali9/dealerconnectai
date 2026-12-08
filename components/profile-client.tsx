'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Bell,
  ChevronRight,
  GitCompare,
  LogOut,
  MessageSquare,
  ShieldCheck,
  SlidersHorizontal,
  Store,
  User,
} from 'lucide-react';
import { isVerifiedCustomer } from '@/components/profile/customer-subpage-shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/lib/auth';
import { apiSync } from '@/lib/api-sync';
import {
  isPushSubscribed,
  isWebPushSupported,
  setNotificationPrefs,
  subscribeToPush,
  unsubscribeFromPush,
  updatePushPreferences,
} from '@/lib/notifications';
import type { DealerApplication } from '@/lib/types';

const NAV_PROFILE_OPTIONS = [
  {
    id: 'personal-info',
    title: 'Personal Information',
    href: '/customer/personal-info',
    icon: User,
  },
  {
    id: 'compare',
    title: 'Compare Products',
    href: '/compare',
    icon: GitCompare,
  },
  {
    id: 'my-enquiries',
    title: 'My Enquiries',
    href: '/customer/enquiries',
    icon: MessageSquare,
  },
  {
    id: 'preferences',
    title: 'App Preferences',
    href: '/customer/preferences',
    icon: SlidersHorizontal,
  },
];

export function ProfileClient() {
  const router = useRouter();
  const { customer, loading: authLoading, signOut, updateCustomerProfile } = useAuth();

  const [dealerApp, setDealerApp] = useState<DealerApplication | null>(null);
  const [signOutDialogOpen, setSignOutDialogOpen] = useState(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [savingNotif, setSavingNotif] = useState(false);
  const [notifFeedback, setNotifFeedback] = useState<string | null>(null);

  // Logged-out users visiting /profile go directly to My Profile login page
  useEffect(() => {
    if (!authLoading && !customer) {
      router.replace('/customer/login?redirect=/profile');
    }
  }, [authLoading, customer, router]);

  // Load persisted notification preference & real device Web Push subscription status
  useEffect(() => {
    if (!customer) return;
    let active = true;
    const prefs = (customer.preferences || {}) as Record<string, unknown>;
    const supported = isWebPushSupported();

    if (!supported) {
      setNotificationsEnabled(prefs.notifications === true);
      return () => {
        active = false;
      };
    }

    isPushSubscribed('customer')
      .then((subscribed) => {
        if (!active) return;
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'denied') {
          setNotificationsEnabled(false);
        } else {
          setNotificationsEnabled(Boolean(subscribed));
        }
      })
      .catch(() => {
        if (active) setNotificationsEnabled(false);
      });

    return () => {
      active = false;
    };
  }, [customer]);

  // Load customer's dealer application status from shared server API
  useEffect(() => {
    let active = true;
    async function loadDealerApplicationStatus() {
      if (!customer) {
        if (active) setDealerApp(null);
        return;
      }
      try {
        const apps = await apiSync.fetchDealerApplications();
        if (active && Array.isArray(apps) && apps.length > 0) {
          setDealerApp(apps[0]);
        }
      } catch {
        // ignore if no application exists
      }
    }
    loadDealerApplicationStatus();
    return () => {
      active = false;
    };
  }, [customer]);

  const handleToggleNotifications = async (checked: boolean) => {
    if (!customer || savingNotif) return;
    setSavingNotif(true);
    setNotifFeedback(null);
    setNotificationsEnabled(checked);
    try {
      const nextPrefs = {
        in_stock: checked,
        price_drop: checked,
        nearby: checked,
      };
      setNotificationPrefs(nextPrefs);
      if (checked) {
        const pushRes = await subscribeToPush(customer.pin_code || undefined, [], 'customer');
        if (!pushRes.subscribed) {
          setNotificationsEnabled(false);
          setNotificationPrefs({ in_stock: false, price_drop: false, nearby: false });
          setNotifFeedback(pushRes.error || 'Could not enable push notifications on this device.');
          setSavingNotif(false);
          return;
        }
      } else {
        const unsubRes = await unsubscribeFromPush('customer', { currentDeviceOnly: false });
        if (unsubRes.error) {
          setNotificationsEnabled(true);
          setNotifFeedback(unsubRes.error);
          setSavingNotif(false);
          return;
        }
      }
      await updatePushPreferences(nextPrefs, customer.pin_code || undefined, 'customer');
      const res = await updateCustomerProfile({
        preferences: {
          ...(customer.preferences || {}),
          notifications: checked,
          in_stock_alerts: checked,
          price_drop_alerts: checked,
          nearby_alerts: checked,
        },
      });
      if (res.error) {
        setNotificationsEnabled(!checked);
        setNotifFeedback(res.error);
      }
    } catch {
      setNotificationsEnabled(!checked);
      setNotifFeedback('Failed to update notification setting.');
    } finally {
      setSavingNotif(false);
    }
  };

  const handleConfirmSignOut = async () => {
    setSignOutDialogOpen(false);
    await signOut('customer');
    router.push('/');
  };

  if (authLoading || !customer) {
    return (
      <div className="mx-auto max-w-md px-4 py-24 flex flex-col items-center justify-center gap-3 bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        <p className="text-xs font-medium text-muted-foreground">Loading account...</p>
      </div>
    );
  }

  const isVerified = isVerifiedCustomer(customer);

  return (
    <div className="min-h-[calc(100dvh-4rem)] w-full bg-muted/30 dark:bg-background text-foreground pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">
      {/* Compact Centered Header */}
      <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-xl items-center justify-center px-4">
          <h1 className="text-base font-bold tracking-tight text-foreground text-center">
            My Account
          </h1>
        </div>
      </header>

      <div className="mx-auto max-w-xl px-4 pt-4 space-y-3.5">
        {/* Compact White Rounded Profile Card */}
        <section
          aria-label="Customer Profile Summary"
          className="rounded-2xl border border-border bg-card p-4 shadow-xs"
        >
          <div className="flex items-center gap-3.5">
            <div className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-muted text-foreground">
              {customer.avatar_url ? (
                <Image
                  src={customer.avatar_url}
                  alt={customer.full_name || 'Customer Profile'}
                  fill
                  unoptimized
                  className="object-cover"
                />
              ) : (
                <User className="h-6 w-6 text-foreground" />
              )}
            </div>

            <div className="min-w-0 flex-1 space-y-0.5">
              <h2 className="text-base font-bold tracking-tight text-foreground truncate">
                {customer.full_name}
              </h2>
              <p className="text-xs text-muted-foreground truncate">{customer.email}</p>
              {isVerified && (
                <div className="pt-1">
                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold text-foreground">
                    <ShieldCheck className="h-3 w-3 shrink-0" />
                    <span>Verified Customer</span>
                  </span>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Exact 5 Profile Menu Options in Clean White Rounded Card */}
        <section aria-label="Account Options">
          <div className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden shadow-xs">
            {NAV_PROFILE_OPTIONS.map((item) => {
              const IconComp = item.icon;
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-muted/50 active:bg-muted transition-colors group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40 text-foreground">
                      <IconComp className="h-4 w-4" />
                    </div>
                    <span className="text-sm font-medium text-foreground">{item.title}</span>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground transition-colors" />
                </Link>
              );
            })}

            {/* Option 5: Get Notifications Toggle */}
            <div className="px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40 text-foreground">
                    <Bell className="h-4 w-4" />
                  </div>
                  <span className="text-sm font-medium text-foreground">Get Notifications</span>
                </div>
                <Switch
                  aria-label="Get Notifications"
                  checked={notificationsEnabled}
                  disabled={savingNotif}
                  onCheckedChange={handleToggleNotifications}
                />
              </div>
              {notifFeedback && (
                <p className="mt-1.5 pl-11 text-[11px] text-muted-foreground">{notifFeedback}</p>
              )}
            </div>
          </div>
        </section>

        {/* Become a Dealer Compact Card */}
        <section className="rounded-2xl border border-border bg-card p-3.5 shadow-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/40 text-foreground">
              <Store className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="text-sm font-bold text-foreground">Own a Shop?</p>
                {dealerApp && (
                  <Badge variant="outline" className="text-[10px] capitalize">
                    {dealerApp.status.replace('_', ' ')}
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground truncate">
                {dealerApp
                  ? `Application: ${dealerApp.shop_name}`
                  : 'List your shop & inventory.'}
              </p>
            </div>
          </div>

          <Link
            href="/dealer/register"
            className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-black px-3 py-2 text-xs font-semibold text-white hover:bg-black/90 dark:bg-white dark:text-black dark:hover:bg-white/90 transition-colors whitespace-nowrap"
          >
            <span>Become a Dealer</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </section>

        {/* Logout Section */}
        <div>
          <button
            type="button"
            onClick={() => setSignOutDialogOpen(true)}
            className="w-full h-11 rounded-2xl border border-border bg-card hover:bg-muted text-sm font-semibold text-foreground flex items-center justify-center gap-2 transition-colors shadow-xs"
          >
            <LogOut className="h-4 w-4" />
            <span>Logout</span>
          </button>
        </div>
      </div>

      {/* Logout Confirmation Dialog */}
      <Dialog open={signOutDialogOpen} onOpenChange={setSignOutDialogOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-sm rounded-2xl border border-border bg-card text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-foreground">
              Logout from Customer App?
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              You will be signed out of the Customer App on this device. Any active Dealer or Admin sessions remain signed in separately.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setSignOutDialogOpen(false)}
              className="rounded-xl"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleConfirmSignOut}
              className="rounded-xl bg-black text-white hover:bg-black/90 dark:bg-white dark:text-black font-bold"
            >
              Confirm Logout
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
