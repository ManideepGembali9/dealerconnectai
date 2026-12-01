'use client';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { formatCompact,timeAgo } from '@/lib/format';
import type { Category,Dealer,Enquiry,Product,Review } from '@/lib/types';
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  CheckCircle2,
  Clock,
  MessageSquare,
  Package,
  PanelsTopLeft,
  Plus,
  Shield,
  Sliders,
  Sparkles,
  Store,
  TrendingUp,
  Users
} from 'lucide-react';
import { useMemo } from 'react';
import {
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,YAxis
} from 'recharts';

const PIE_COLORS = ['#171717', '#404040', '#737373', '#a3a3a3', '#525252', '#262626'];

type Module01Props = {
  dealers: Dealer[];
  products: Product[];
  categories: Category[];
  customerCount: number;
  reviews: Review[];
  enquiries?: Enquiry[];
  dealerEnquiries?: import('@/lib/types').DealerSupportEnquiry[];
  dealerApplications?: import('@/lib/types').DealerApplication[];
  adminNotifications?: import('@/lib/types').Notification[];
  searchLogs: any[];
  onNavigateTab: (tabId: string) => void;
  onOpenLayoutManager: () => void;
};

export function Module01Dashboard({
  dealers,
  products,
  categories,
  customerCount,
  reviews,
  dealerEnquiries = [],
  dealerApplications = [],
  adminNotifications = [],
  searchLogs,
  onNavigateTab,
  onOpenLayoutManager,
}: Module01Props) {
  const stats = useMemo(() => {
    const totalDealers = dealers.length;
    const approvedDealers = dealers.filter((d) => d.status === 'approved').length;
    const pendingDealers = dealers.filter((d) => d.status === 'pending').length;
    const rejectedDealers =
      dealers.filter((d) => d.status === 'rejected').length +
      dealerApplications.filter((a) => a.status === 'rejected').length;

    const masterProducts = products.filter((p) => Boolean(p.is_master) || !p.dealer_id).length;
    const dealerListings = products.filter((p) => !p.is_master && Boolean(p.dealer_id));
    const pendingProductApprovals = dealerListings.filter(
      (p) => (p.moderation_status || 'pending') === 'pending'
    ).length;
    const approvedProductListings = dealerListings.filter(
      (p) => p.moderation_status === 'approved'
    ).length;
    const inStock = dealerListings.filter((p) => p.stock_status !== 'out_of_stock').length;
    const outOfStock = dealerListings.filter((p) => p.stock_status === 'out_of_stock').length;

    const totalCategories = categories.length;
    const pendingLeads = dealerEnquiries.filter(
      (e) => e.status !== 'resolved' && e.status !== 'closed'
    ).length;
    const resolvedLeads = dealerEnquiries.filter(
      (e) => e.status === 'resolved' || e.status === 'closed'
    ).length;
    const totalReviews = reviews.length;

    return {
      totalDealers,
      approvedDealers,
      pendingDealers,
      rejectedDealers,
      masterProducts,
      dealerListingsCount: dealerListings.length,
      pendingProductApprovals,
      approvedProductListings,
      inStock,
      outOfStock,
      totalCategories,
      totalLeads: dealerEnquiries.length,
      pendingLeads,
      resolvedLeads,
      totalReviews,
    };
  }, [dealers, dealerApplications, products, categories, dealerEnquiries, reviews]);

  // Real 7-day search activity from search_logs
  const searchActivity = useMemo(() => {
    const days: Record<string, { searches: number; pinCount: Set<string> }> = {};
    const now = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const key = d.toLocaleDateString('en', { weekday: 'short' });
      days[key] = { searches: 0, pinCount: new Set() };
    }
    searchLogs.forEach((l) => {
      if (!l.created_at) return;
      const d = new Date(l.created_at);
      const diff = Math.floor((now.getTime() - d.getTime()) / 86400000);
      if (diff > 6) return;
      const key = d.toLocaleDateString('en', { weekday: 'short' });
      if (days[key]) {
        days[key].searches++;
        if (l.pin_code) days[key].pinCount.add(l.pin_code);
      }
    });
    return Object.entries(days).map(([day, v]) => ({
      day,
      searches: v.searches,
      locations: v.pinCount.size,
    }));
  }, [searchLogs]);

  // Real category distribution from products
  const categoryDist = useMemo(() => {
    const map: Record<string, number> = {};
    products.forEach((p) => {
      const catName = p.category?.name || 'Uncategorized';
      map[catName] = (map[catName] || 0) + 1;
    });
    return Object.entries(map)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 6);
  }, [products]);

  // Recent dealers
  const recentDealers = useMemo(() => {
    return [...dealers]
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, 5);
  }, [dealers]);

  return (
    <div className="space-y-6">
      {/* Header Banner & Quick Actions */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-2.5 w-2.5 rounded-full bg-neutral-900 dark:bg-neutral-100" />
            <h1 className="text-2xl font-black tracking-tight text-foreground sm:text-3xl">
              Platform Control Dashboard
            </h1>
          </div>
          <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
            Live database overview, critical approvals & system management actions
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={onOpenLayoutManager}
            className="h-9 gap-1.5 font-semibold"
          >
            <Sliders className="h-4 w-4" /> Customize Layout
          </Button>
          <Button
            size="sm"
            onClick={() => onNavigateTab('04-products')}
            className="h-9 gap-1.5 font-semibold"
          >
            <Plus className="h-4 w-4" /> Add Master Product
          </Button>
          {stats.pendingDealers > 0 && (
            <Button
              size="sm"
              variant="destructive"
              onClick={() => onNavigateTab('02-dealers')}
              className="h-9 gap-1.5 font-semibold"
            >
              <Clock className="h-4 w-4" /> Review {stats.pendingDealers} Pending
            </Button>
          )}
        </div>
      </div>

      {/* 8 Essential Platform Metric Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        <Card className="p-3.5 border-border/80 shadow-sm transition-all hover:border-primary/50">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Customers</span>
            <Users className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {formatCompact(customerCount)}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">Registered users</div>
        </Card>

        <Card className="p-3.5 border-border/80 shadow-sm transition-all hover:border-border">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Dealers ({stats.totalDealers})</span>
            <CheckCircle2 className="h-4 w-4 text-foreground" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {stats.approvedDealers}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            {stats.pendingDealers} pending • {stats.rejectedDealers} rejected
          </div>
        </Card>

        <Card
          onClick={() => onNavigateTab('02-dealers')}
          className="cursor-pointer p-3.5 border-border/80 shadow-sm transition-all hover:border-border"
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Pending Dealers</span>
            <Clock className="h-4 w-4 text-foreground" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {stats.pendingDealers}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">Dealer registrations</div>
        </Card>

        <Card
          onClick={() => onNavigateTab('04-products')}
          className="cursor-pointer p-3.5 border-border/80 shadow-sm transition-all hover:border-primary/50"
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Master Catalogue</span>
            <Package className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {stats.masterProducts}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">{stats.totalCategories} categories</div>
        </Card>

        <Card
          onClick={() => onNavigateTab('05-dealer-products')}
          className="cursor-pointer p-3.5 border-border/80 shadow-sm transition-all hover:border-primary/50"
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Product Approvals</span>
            <Clock className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {stats.pendingProductApprovals}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            {stats.approvedProductListings} approved
          </div>
        </Card>

        <Card
          onClick={() => onNavigateTab('07-inventory')}
          className="cursor-pointer p-3.5 border-border/80 shadow-sm transition-all hover:border-border"
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Dealer Listings</span>
            <Sparkles className="h-4 w-4 text-foreground" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {stats.dealerListingsCount}
          </div>
          <div className="mt-1 text-[10px] text-foreground">{stats.inStock} in stock</div>
        </Card>

        <Card
          onClick={() => onNavigateTab('07-inventory')}
          className="cursor-pointer p-3.5 border-border/80 shadow-sm transition-all hover:border-destructive/50"
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Out of Stock</span>
            <AlertTriangle className="h-4 w-4 text-destructive" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-destructive">
            {stats.outOfStock}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">Needs restock</div>
        </Card>

        <Card
          onClick={() => onNavigateTab('15-dealer-leads')}
          className="cursor-pointer p-3.5 border-border/80 shadow-sm transition-all hover:border-primary/50"
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[11px] font-semibold">Dealer Leads</span>
            <MessageSquare className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 text-xl font-bold tracking-tight text-foreground">
            {stats.totalLeads}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            {stats.pendingLeads} pending • {stats.resolvedLeads} resolved
          </div>
        </Card>
      </div>

      {/* Quick Action Navigation Buttons */}
      <Card className="p-4 border-border/80 bg-muted/20">
        <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-3">
          Quick Control Shortcuts
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('02-dealers')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <Store className="h-3.5 w-3.5 text-primary" /> Dealer Approvals
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('04-products')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <Package className="h-3.5 w-3.5 text-primary" /> Master Catalog
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('07-inventory')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <TrendingUp className="h-3.5 w-3.5 text-primary" /> Stock Inspector
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('10-homepage')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <PanelsTopLeft className="h-3.5 w-3.5 text-primary" /> Manage Homepage
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('11-notifications')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <Bell className="h-3.5 w-3.5 text-primary" /> Broadcast Notification
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigateTab('14-settings')}
            className="justify-start gap-2 h-9 text-xs font-semibold bg-card"
          >
            <Shield className="h-3.5 w-3.5 text-primary" /> Admin Security
          </Button>
        </div>
      </Card>

      {/* Two Live Charts */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* 7-Day Search Traffic */}
        <Card className="p-5 border-border/80">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-primary" /> 7-Day Real Search Volume
              </h3>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Daily searches recorded from customer applications
              </p>
            </div>
            <Badge variant="outline" className="text-[10px]">
              {searchLogs.length} Total Logs
            </Badge>
          </div>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={searchActivity}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="day" stroke="hsl(var(--muted-foreground))" fontSize={11} />
                <YAxis stroke="hsl(var(--muted-foreground))" fontSize={11} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'hsl(var(--card))',
                    borderColor: 'hsl(var(--border))',
                    borderRadius: '8px',
                    fontSize: '12px',
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="searches"
                  name="Searches"
                  stroke="#171717"
                  strokeWidth={2.5}
                  dot={{ r: 4 }}
                />
                <Line
                  type="monotone"
                  dataKey="locations"
                  name="Unique PINs"
                  stroke="#737373"
                  strokeWidth={2}
                  strokeDasharray="4 4"
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Card>

        {/* Category Breakdown */}
        <Card className="p-5 border-border/80">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <Package className="h-4 w-4 text-primary" /> Product Category Distribution
              </h3>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Breakdown of active listings across main categories
              </p>
            </div>
            <Badge variant="outline" className="text-[10px]">
              Top 6 Categories
            </Badge>
          </div>
          <div className="h-60 w-full flex items-center justify-center">
            {categoryDist.length === 0 ? (
              <p className="text-xs text-muted-foreground">No category data recorded yet</p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={categoryDist}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    outerRadius={80}
                    label={(entry) => `${entry.name} (${entry.value})`}
                  >
                    {categoryDist.map((_, idx) => (
                      <Cell key={`cell-${idx}`} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'hsl(var(--card))',
                      borderColor: 'hsl(var(--border))',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
        </Card>
      </div>

      {/* Two Recent Tables: Dealers & Enquiries */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Recent Dealers */}
        <Card className="p-5 border-border/80">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <Store className="h-4 w-4 text-primary" /> Recent Dealer Registrations
              </h3>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Latest shop registration submissions
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onNavigateTab('02-dealers')}
              className="text-xs font-semibold gap-1"
            >
              View All <ArrowUpRight className="h-3 w-3" />
            </Button>
          </div>

          <div className="divide-y divide-border/60">
            {recentDealers.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">No dealers registered yet</div>
            ) : (
              recentDealers.map((d) => (
                <div key={d.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-foreground">{d.shop_name}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {d.city}, PIN: {d.pin_code} • {d.owner_name}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge
                      variant={d.status === 'approved' ? 'default' : d.status === 'pending' ? 'secondary' : 'destructive'}
                      className="text-[10px] capitalize font-medium"
                    >
                      {d.status}
                    </Badge>
                    <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                      {timeAgo(d.created_at)}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </Card>

        {/* Recent Dealer Leads */}
        <Card className="p-5 border-border/80">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-primary" /> Recent Dealer Leads &amp; Escalations
              </h3>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Dealer-submitted support &amp; partnership leads
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onNavigateTab('15-dealer-leads')}
              className="text-xs font-semibold gap-1"
            >
              View All <ArrowUpRight className="h-3 w-3" />
            </Button>
          </div>

          <div className="divide-y divide-border/60">
            {(dealerEnquiries || []).length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">No dealer leads submitted yet</div>
            ) : (
              (dealerEnquiries || []).slice(0, 5).map((e) => (
                <div key={e.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-foreground truncate">
                      {e.dealer_name || 'Dealer'} • {e.subject}
                    </p>
                    <p className="text-[11px] text-muted-foreground line-clamp-1">
                      {e.id} • {e.category}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge variant="outline" className="text-[10px] capitalize">
                      {e.status.replace('_', ' ')}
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
      </div>

      {/* Admin Notifications & Recent Activities */}
      <Card className="p-5 border-border/80">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
              <Bell className="h-4 w-4 text-primary" /> Admin Notifications &amp; Recent Activities
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Live dealer registrations, product approvals, and escalated dealer leads
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onNavigateTab('11-notifications')}
            className="text-xs font-semibold gap-1"
          >
            All Alerts ({adminNotifications.length}) <ArrowUpRight className="h-3 w-3" />
          </Button>
        </div>
        <div className="divide-y divide-border/60">
          {adminNotifications.length === 0 ? (
            <div className="py-6 text-center text-xs text-muted-foreground">
              No recent admin notifications.
            </div>
          ) : (
            adminNotifications.slice(0, 5).map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => {
                  if (n.type === 'dealer_application') onNavigateTab('02-dealers');
                  else if (n.type === 'moderation_update') onNavigateTab('05-dealer-products');
                  else if (n.link_url?.includes('15-dealer-leads')) onNavigateTab('15-dealer-leads');
                  else onNavigateTab('11-notifications');
                }}
                className="w-full text-left py-2.5 flex items-center justify-between gap-3 hover:bg-muted/30 px-2 rounded-lg transition-colors"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-foreground truncate">{n.title}</p>
                  <p className="text-[11px] text-muted-foreground line-clamp-1">{n.message}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {!n.is_read && (
                    <Badge variant="default" className="text-[9px] h-4 px-1.5">Unread</Badge>
                  )}
                  <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                    {timeAgo(n.created_at)}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>
      </Card>
    </div>
  );
}
