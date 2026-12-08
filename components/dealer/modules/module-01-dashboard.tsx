'use client';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { formatCompact,formatINR,getEffectivePrice,timeAgo } from '@/lib/format';
import {
  isPushSubscribed,
  isWebPushSupported,
  subscribeToPush,
} from '@/lib/notifications';
import type { Dealer, Enquiry, Notification, Product } from '@/lib/types';
import {
  ArrowUpRight,
  Bell,
  BellRing,
  Check,
  CheckCircle2,
  Clock,
  DollarSign,
  Eye,
  Loader2,
  MessageSquare,
  Package,
  Plus,
  ShieldCheck,
  Store,
  TrendingUp,
  UserCheck
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

type Module01Props = {
  dealer: Dealer;
  products: Product[];
  enquiries: Enquiry[];
  notifications?: Notification[];
  onNavigateTab: (tabId: string) => void;
};

export function Module01DealerDashboard({
  dealer,
  products,
  enquiries,
  notifications = [],
  onNavigateTab,
}: Module01Props) {
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushSupported, setPushSupported] = useState(false);
  const [enablingPush, setEnablingPush] = useState(false);
  const [pushHint, setPushHint] = useState<string | null>(null);

  useEffect(() => {
    setPushSupported(isWebPushSupported());
    isPushSubscribed('dealer')
      .then((ok) => setPushSubscribed(ok))
      .catch(() => {});
  }, []);

  const handleEnableDealerPush = async () => {
    if (enablingPush || pushSubscribed) return;
    setEnablingPush(true);
    setPushHint(null);
    try {
      const res = await subscribeToPush(dealer.pin_code || undefined, [], 'dealer');
      if (res.subscribed) {
        setPushSubscribed(true);
      } else if (res.error) {
        setPushHint(res.error);
      }
    } finally {
      setEnablingPush(false);
    }
  };

  const stats = useMemo(() => {
    const totalListed = products.length;
    const activeProducts = products.filter(
      (p) => p.is_active !== false && (p.moderation_status || 'approved') === 'approved'
    ).length;
    const pendingApprovals = products.filter(
      (p) => (p.moderation_status || 'pending') === 'pending'
    ).length;
    const available = products.filter(
      (p) => p.stock_status === 'in_stock' || p.stock_status === 'limited'
    ).length;
    const outOfStock = products.filter((p) => p.stock_status === 'out_of_stock').length;

    const totalEnquiries = enquiries.length;
    const pendingEnquiries = enquiries.filter(
      (e) => !e.status || e.status === 'pending' || e.status === 'viewed'
    ).length;
    const respondedEnquiries = enquiries.filter(
      (e) => e.status === 'responded'
    ).length;
    const resolvedEnquiries = enquiries.filter(
      (e) => e.status === 'resolved'
    ).length;
    const closedEnquiries = enquiries.filter((e) => e.status === 'closed').length;

    const totalViews = products.reduce((sum, p) => sum + (p.view_count || 0), 0);
    const totalInventoryValue = products.reduce(
      (sum, p) => sum + getEffectivePrice(p.price, p.discount_price) * (p.stock_qty || 1),
      0
    );

    // Profile completion calculation
    let completedFields = 0;
    const totalFields = 8;
    if (dealer.shop_name) completedFields++;
    if (dealer.owner_name) completedFields++;
    if (dealer.phone) completedFields++;
    if (dealer.address) completedFields++;
    if (dealer.pin_code) completedFields++;
    if (dealer.working_hours && Object.keys(dealer.working_hours).length > 0) completedFields++;
    if (dealer.description) completedFields++;
    if (dealer.gst_number || dealer.whatsapp) completedFields++;
    const profilePercent = Math.round((completedFields / totalFields) * 100);

    return {
      totalListed,
      activeProducts,
      pendingApprovals,
      available,
      outOfStock,
      totalEnquiries,
      pendingEnquiries,
      respondedEnquiries,
      resolvedEnquiries,
      closedEnquiries,
      totalViews,
      totalInventoryValue,
      profilePercent,
    };
  }, [products, enquiries, dealer]);

  const recentEnquiries = useMemo(() => {
    return [...enquiries]
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, 4);
  }, [enquiries]);

  const recentProductUpdates = useMemo(() => {
    return [...products]
      .sort(
        (a, b) =>
          new Date(b.updated_at || b.created_at).getTime() -
          new Date(a.updated_at || a.created_at).getTime()
      )
      .slice(0, 4);
  }, [products]);

  return (
    <div className="space-y-6">
      {/* Welcome & Top Bar */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-2.5 w-2.5 rounded-full bg-neutral-900 dark:bg-neutral-100" />
            <h1 className="text-2xl font-black tracking-tight text-foreground sm:text-3xl">
              {dealer.shop_name}
            </h1>
          </div>
          <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
            Merchant Console • {dealer.city}, PIN: {dealer.pin_code}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => onNavigateTab('02-catalogue')}
            className="h-9 gap-1.5 font-bold bg-black hover:bg-neutral-800 dark:bg-white dark:hover:bg-neutral-200 dark:text-black text-white shadow-sm"
          >
            <Plus className="h-4 w-4" /> Browse Catalogue
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onNavigateTab('07-profile')}
            className="h-9 gap-1.5 font-semibold text-xs"
          >
            Edit Shop Profile
          </Button>
        </div>
      </div>

      {/* Shop Profile Completion Card */}
      {stats.profilePercent < 100 && (
        <Card className="p-4 border-border bg-muted flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-foreground" />
              <span className="font-bold text-xs sm:text-sm text-foreground">
                Shop Profile Completion: {stats.profilePercent}%
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Complete your store working hours, WhatsApp contact, and description to maximize local buyer inquiries.
            </p>
            <Progress value={stats.profilePercent} className="h-1.5 w-full max-w-md mt-1.5" />
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onNavigateTab('07-profile')}
            className="h-8 text-xs font-semibold shrink-0"
          >
            Complete Profile →
          </Button>
        </Card>
      )}

      {/* Performance & Enquiry Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Card
          onClick={() => onNavigateTab('03-inventory')}
          className="cursor-pointer p-3.5 border-border/80 shadow-sm transition-all hover:border-border"
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Shop Products</span>
            <Package className="h-4 w-4 text-foreground" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {stats.totalListed}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            {stats.activeProducts} active • {stats.pendingApprovals} pending
          </div>
        </Card>

        <Card
          onClick={() => onNavigateTab('03-inventory')}
          className="cursor-pointer p-3.5 border-border/80 shadow-sm transition-all hover:border-border"
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Pending Approvals</span>
            <Clock className="h-4 w-4 text-foreground" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {stats.pendingApprovals}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            {stats.outOfStock} out of stock
          </div>
        </Card>

        <Card
          onClick={() => onNavigateTab('04-enquiries')}
          className="cursor-pointer p-3.5 border-border/80 shadow-sm transition-all hover:border-border"
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Total Enquiries</span>
            <MessageSquare className="h-4 w-4 text-foreground" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {stats.totalEnquiries}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            {stats.pendingEnquiries} pending • {stats.respondedEnquiries} responded
          </div>
        </Card>

        <Card
          onClick={() => onNavigateTab('04-enquiries')}
          className="cursor-pointer p-3.5 border-border/80 shadow-sm transition-all hover:border-border"
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Resolved / Closed</span>
            <CheckCircle2 className="h-4 w-4 text-foreground" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {stats.resolvedEnquiries + stats.closedEnquiries}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            {stats.resolvedEnquiries} resolved • {stats.closedEnquiries} closed
          </div>
        </Card>

        <Card className="p-3.5 border-border/80 shadow-sm transition-all hover:border-primary/50">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Total Views</span>
            <Eye className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {formatCompact(stats.totalViews)}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">Buyer catalog visits</div>
        </Card>

        <Card className="p-3.5 border-border/80 shadow-sm transition-all hover:border-primary/50">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Inventory Value</span>
            <DollarSign className="h-4 w-4 text-foreground" />
          </div>
          <div className="mt-2 text-lg font-bold tracking-tight text-foreground truncate">
            {formatINR(stats.totalInventoryValue)}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">Estimated retail value</div>
        </Card>
      </div>

      {/* Quick Action Navigation Grid */}
      <Card className="p-4 border-border/80 bg-muted/20">
        <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-3">
          Quick Management Shortcuts
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('03-inventory')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <Package className="h-3.5 w-3.5 text-foreground" /> My Inventory
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('02-catalogue')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <Plus className="h-3.5 w-3.5 text-foreground" /> Product Catalogue
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('05-leads')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <CheckCircle2 className="h-3.5 w-3.5 text-foreground" /> Lead Management
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('04-enquiries')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <MessageSquare className="h-3.5 w-3.5 text-foreground" /> Enquiries
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('06-notifications')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-foreground" /> Notifications
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('07-profile')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <Store className="h-3.5 w-3.5 text-foreground" /> Shop Profile
          </Button>
        </div>
      </Card>

      {/* Two Recent Tables: Leads & Popular Products */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Recent Customer Inquiries */}
        <Card className="p-5 border-border/80">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-foreground" /> Recent Customer Leads
              </h3>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Local buyers asking for live price & availability
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onNavigateTab('04-enquiries')}
              className="text-xs font-semibold gap-1 text-foreground hover:text-foreground"
            >
              View All ({enquiries.length}) <ArrowUpRight className="h-3 w-3" />
            </Button>
          </div>

          <div className="divide-y divide-border/60">
            {recentEnquiries.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                No customer enquiries received yet.
              </div>
            ) : (
              recentEnquiries.map((e) => (
                <div key={e.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-foreground">
                      {e.customer_name || 'Interested Buyer'}
                    </p>
                    <p className="text-[11px] text-muted-foreground line-clamp-1">
                      {e.message || 'Product stock & pickup inquiry'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-[10px] capitalize">
                      {e.channel}
                    </Badge>
                    <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                      {timeAgo(e.created_at)}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </Card>

        {/* Recent Product Updates & Approvals */}
        <Card className="p-5 border-border/80">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-primary" /> Recent Product Updates
              </h3>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Latest approval status &amp; inventory changes
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onNavigateTab('03-inventory')}
              className="text-xs font-semibold gap-1 text-primary hover:underline"
            >
              My Inventory <ArrowUpRight className="h-3 w-3" />
            </Button>
          </div>

          <div className="divide-y divide-border/60">
            {recentProductUpdates.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                No products added yet. Open &quot;Product Catalogue&quot; to add items.
              </div>
            ) : (
              recentProductUpdates.map((p) => (
                <div key={p.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="font-bold text-foreground truncate">{p.name}</p>
                    <p className="text-[10px] text-muted-foreground">
                      {p.category?.name || 'General'} • {formatINR(getEffectivePrice(p.price, p.discount_price))} • {p.stock_qty ?? 0} units
                    </p>
                  </div>
                  <Badge variant="outline" className="font-mono text-[10px] capitalize shrink-0">
                    {p.moderation_status || (p.is_active ? 'approved' : 'pending')}
                  </Badge>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      {/* Recent Dealer Notifications */}
      <Card className="p-5 border-border/80">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
              <Bell className="h-4 w-4 text-foreground" /> Recent Notifications
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Enquiry alerts, product approval updates &amp; Admin lead replies
            </p>
          </div>
          <div className="flex items-center gap-2">
            {pushSupported && (
              <Button
                variant={pushSubscribed ? 'outline' : 'default'}
                size="sm"
                disabled={enablingPush || pushSubscribed}
                onClick={handleEnableDealerPush}
                className="h-7 text-[11px] font-semibold gap-1 rounded-lg"
              >
                {enablingPush ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : pushSubscribed ? (
                  <Check className="h-3 w-3 text-success" />
                ) : (
                  <BellRing className="h-3 w-3" />
                )}
                {pushSubscribed ? 'Alerts On' : 'Enable Alerts'}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onNavigateTab('06-notifications')}
              className="text-xs font-semibold gap-1"
            >
              View All ({notifications.length}) <ArrowUpRight className="h-3 w-3" />
            </Button>
          </div>
        </div>
        {pushHint && (
          <p className="mb-2 text-[11px] text-muted-foreground">{pushHint}</p>
        )}
        <div className="divide-y divide-border/60">
          {notifications.length === 0 ? (
            <div className="py-6 text-center text-xs text-muted-foreground">
              No notifications yet.
            </div>
          ) : (
            notifications.slice(0, 4).map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => onNavigateTab('06-notifications')}
                className="w-full text-left py-2.5 flex items-center justify-between gap-3 hover:bg-muted/30 px-2 rounded-lg transition-colors"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-foreground truncate">{n.title}</p>
                  <p className="text-[11px] text-muted-foreground line-clamp-1">{n.message}</p>
                </div>
                <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                  {timeAgo(n.created_at)}
                </span>
              </button>
            ))
          )}
        </div>
      </Card>
    </div>
  );
}
