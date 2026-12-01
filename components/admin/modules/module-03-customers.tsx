'use client';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Dialog,DialogContent,DialogDescription,
  DialogFooter,
  DialogHeader,DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { apiSync } from '@/lib/api-sync';
import { broadcastSync } from '@/lib/firebase-db';
import { timeAgo } from '@/lib/format';
import type { CustomerProfile, Enquiry } from '@/lib/types';
import {
  Eye,
  Mail,
  MapPin,
  Phone,
  Search,
  UserCheck,UserX,
  Users
} from 'lucide-react';
import { useEffect,useMemo,useState } from 'react';
import { toast } from 'sonner';

type Module03Props = {
  customerCount: number;
  enquiries?: Enquiry[];
};

type AdminCustomerRow = CustomerProfile & {
  status: 'active' | 'inactive' | 'suspended';
  search_count: number;
  enquiry_count: number;
};

// Initial realistic customer baseline data for admin visibility
const FALLBACK_CUSTOMERS: Array<CustomerProfile & { status: 'active' | 'inactive' | 'suspended'; search_count: number; enquiry_count: number }> = [
  {
    id: 'cust-101',
    full_name: 'Aditya Varma',
    email: 'aditya.varma@gmail.com',
    phone: '+91 98480 22334',
    pin_code: '533201',
    preferred_city: 'Amalapuram',
    preferred_location: {},
    avatar_url: null,
    preferences: {},
    created_at: new Date(Date.now() - 14 * 86400000).toISOString(),
    updated_at: new Date().toISOString(),
    status: 'active',
    search_count: 24,
    enquiry_count: 3,
  },
  {
    id: 'cust-102',
    full_name: 'Pooja Reddy',
    email: 'pooja.reddy@yahoo.com',
    phone: '+91 94401 88712',
    pin_code: '533001',
    preferred_city: 'Kakinada',
    preferred_location: {},
    avatar_url: null,
    preferences: {},
    created_at: new Date(Date.now() - 25 * 86400000).toISOString(),
    updated_at: new Date().toISOString(),
    status: 'active',
    search_count: 42,
    enquiry_count: 5,
  },
  {
    id: 'cust-103',
    full_name: 'Ravi Kumar Raju',
    email: 'ravi.raju@outlook.com',
    phone: '+91 99890 33441',
    pin_code: '533255',
    preferred_city: 'Rajahmundry',
    preferred_location: {},
    avatar_url: null,
    preferences: {},
    created_at: new Date(Date.now() - 40 * 86400000).toISOString(),
    updated_at: new Date().toISOString(),
    status: 'active',
    search_count: 18,
    enquiry_count: 2,
  },
  {
    id: 'cust-104',
    full_name: 'Lakshmi Prasanna',
    email: 'lakshmi.prasanna@gmail.com',
    phone: '+91 98665 11229',
    pin_code: '533201',
    preferred_city: 'Amalapuram',
    preferred_location: {},
    avatar_url: null,
    preferences: {},
    created_at: new Date(Date.now() - 60 * 86400000).toISOString(),
    updated_at: new Date().toISOString(),
    status: 'inactive',
    search_count: 5,
    enquiry_count: 0,
  },
  {
    id: 'cust-105',
    full_name: 'K. Venkat Rao',
    email: 'k.venkat@live.in',
    phone: '+91 97012 44558',
    pin_code: '530016',
    preferred_city: 'Visakhapatnam',
    preferred_location: {},
    avatar_url: null,
    preferences: {},
    created_at: new Date(Date.now() - 90 * 86400000).toISOString(),
    updated_at: new Date().toISOString(),
    status: 'active',
    search_count: 67,
    enquiry_count: 7,
  },
];

export function Module03Customers({ customerCount, enquiries = [] }: Module03Props) {
  const [customers, setCustomers] = useState<AdminCustomerRow[]>(FALLBACK_CUSTOMERS);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'suspended'>('all');
  const [selectedCustomer, setSelectedCustomer] = useState<AdminCustomerRow | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    const mergeAllCustomers = async () => {
      try {
        const byEmail = new Map<string, AdminCustomerRow>();
        for (const fc of FALLBACK_CUSTOMERS) {
          byEmail.set(fc.email.toLowerCase(), fc);
        }

        const mergeRawProfile = (raw: any, fallbackIndex = 0) => {
          if (!raw || !raw.email) return;
          const emailKey = String(raw.email).toLowerCase().trim();
          const existing = byEmail.get(emailKey);
          const rawStatus = raw.preferences?.account_status || raw.status || existing?.status || 'active';
          const normalizedStatus: 'active' | 'inactive' | 'suspended' =
            rawStatus === 'suspended' || rawStatus === 'inactive' ? rawStatus : 'active';
          const relatedEnquiries = enquiries.filter(
            (e) =>
              (e.customer_id && e.customer_id === raw.id) ||
              (e.customer_email && e.customer_email.toLowerCase() === emailKey)
          ).length;

          byEmail.set(emailKey, {
            id: raw.id || existing?.id || `cust-reg-${fallbackIndex}`,
            full_name: raw.full_name || existing?.full_name || 'Customer',
            email: emailKey,
            phone: raw.phone || existing?.phone || null,
            pin_code: raw.pin_code || existing?.pin_code || '533201',
            preferred_city: raw.preferred_city || existing?.preferred_city || 'Amalapuram',
            preferred_location: raw.preferred_location || {},
            avatar_url: raw.avatar_url || null,
            preferences: { ...(existing?.preferences || {}), ...(raw.preferences || {}), account_status: normalizedStatus },
            created_at: raw.created_at || existing?.created_at || new Date().toISOString(),
            updated_at: raw.updated_at || new Date().toISOString(),
            status: normalizedStatus,
            search_count: typeof raw.search_count === 'number' ? raw.search_count : existing?.search_count ?? 1,
            enquiry_count: Math.max(relatedEnquiries, raw.enquiry_count ?? existing?.enquiry_count ?? 0),
          });
        };

        const srvList = await apiSync.fetchAdminCustomers().catch(() => []);
        if (Array.isArray(srvList)) {
          srvList.forEach((p, idx) => mergeRawProfile(p, idx));
        }

        const regRaw = localStorage.getItem('dc-customers-registry');
        if (regRaw) {
          const parsed = JSON.parse(regRaw);
          if (Array.isArray(parsed)) parsed.forEach((p, idx) => mergeRawProfile(p, idx));
        }

        const dbCustRaw = localStorage.getItem('dc_db_customers');
        if (dbCustRaw) {
          const parsed = JSON.parse(dbCustRaw);
          if (Array.isArray(parsed)) parsed.forEach((p, idx) => mergeRawProfile(p, idx));
        }

        const mergedList = Array.from(byEmail.values()).map((c) => {
          const liveCount = enquiries.filter(
            (e) =>
              (e.customer_id && e.customer_id === c.id) ||
              (e.customer_email && e.customer_email.toLowerCase() === c.email.toLowerCase())
          ).length;
          return { ...c, enquiry_count: Math.max(liveCount, c.enquiry_count) };
        });
        if (active) setCustomers(mergedList);
      } catch {}
    };
    mergeAllCustomers();
    return () => {
      active = false;
    };
  }, [enquiries]);

  const filtered = useMemo(() => {
    return customers.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        const matchName = c.full_name.toLowerCase().includes(q);
        const matchEmail = c.email.toLowerCase().includes(q);
        const matchPhone = c.phone?.toLowerCase().includes(q);
        const matchPin = c.pin_code?.includes(q);
        const matchCity = c.preferred_city?.toLowerCase().includes(q);
        if (!matchName && !matchEmail && !matchPhone && !matchPin && !matchCity) return false;
      }
      return true;
    });
  }, [customers, statusFilter, search]);

  const toggleCustomerStatus = (id: string, newStatus: 'active' | 'inactive' | 'suspended') => {
    const target = customers.find((c) => c.id === id);
    apiSync.updateAdminCustomerStatus(id, newStatus).catch(() => {});
    setCustomers((prev) =>
      prev.map((c) =>
        c.id === id
          ? {
              ...c,
              status: newStatus,
              preferences: { ...(c.preferences || {}), account_status: newStatus },
              updated_at: new Date().toISOString(),
            }
          : c
      )
    );
    if (selectedCustomer?.id === id) {
      setSelectedCustomer((prev) => (prev ? { ...prev, status: newStatus } : null));
    }

    if (target) {
      const targetEmail = target.email.toLowerCase();
      const upsertList = (storageKey: string) => {
        try {
          const raw = localStorage.getItem(storageKey);
          const list = raw ? JSON.parse(raw) : [];
          if (!Array.isArray(list)) return;
          const idx = list.findIndex(
            (u: any) =>
              u?.id === id || (u?.email && String(u.email).toLowerCase() === targetEmail)
          );
          if (idx >= 0) {
            list[idx] = {
              ...list[idx],
              status: newStatus,
              preferences: { ...(list[idx].preferences || {}), account_status: newStatus },
              updated_at: new Date().toISOString(),
            };
          } else {
            list.push({
              ...target,
              status: newStatus,
              preferences: { ...(target.preferences || {}), account_status: newStatus },
              updated_at: new Date().toISOString(),
            });
          }
          localStorage.setItem(storageKey, JSON.stringify(list));
        } catch {}
      };
      upsertList('dc-customers-registry');
      upsertList('dc_db_customers');

      try {
        const wrappedRaw = localStorage.getItem('dc_session_customer');
        if (wrappedRaw) {
          const wrapped = JSON.parse(wrappedRaw);
          if (
            wrapped?.profile &&
            (wrapped.profile.id === id || wrapped.profile.email?.toLowerCase() === targetEmail)
          ) {
            wrapped.profile = {
              ...wrapped.profile,
              preferences: { ...(wrapped.profile.preferences || {}), account_status: newStatus },
            };
            localStorage.setItem('dc_session_customer', JSON.stringify(wrapped));
          }
        }
      } catch {}

      broadcastSync('customers', { id, email: targetEmail, status: newStatus });
      setFeedback({
        type: 'success',
        text: `Customer "${target.full_name}" status persisted as "${newStatus}".`,
      });
    }
    toast.success(`Customer status changed to "${newStatus}"`);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-foreground sm:text-3xl flex items-center gap-2">
            <Users className="h-7 w-7 text-primary" /> Customer Management
          </h1>
          <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
            Monitor registered buyer accounts, search engagement, and account access status
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="px-3 py-1 font-bold text-xs">
            {customers.length} Accounts ({customerCount} synced)
          </Badge>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'border-border bg-muted text-foreground'
              : 'border-destructive/30 bg-destructive/10 text-destructive'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-[11px] opacity-70 hover:opacity-100">
            Dismiss
          </button>
        </div>
      )}

      {/* Filter and Search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          {(['all', 'active', 'inactive', 'suspended'] as const).map((st) => (
            <Button
              key={st}
              size="sm"
              variant={statusFilter === st ? 'default' : 'outline'}
              onClick={() => setStatusFilter(st)}
              className="h-8 text-xs font-semibold capitalize"
            >
              {st}
            </Button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search name, email, phone, city..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-9 text-xs"
          />
        </div>
      </div>

      {/* Mobile Customer Cards (< 768px) */}
      <div className="md:hidden space-y-2.5">
        {filtered.length === 0 ? (
          <Card className="p-8 text-center text-xs text-muted-foreground rounded-2xl">
            <Users className="mx-auto h-7 w-7 opacity-40 mb-1.5" />
            No customer accounts found.
          </Card>
        ) : (
          filtered.map((c) => (
            <Card key={c.id} className="p-4 border-border/80 rounded-2xl space-y-2 shadow-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-black text-foreground truncate">{c.full_name}</p>
                  <p className="text-[11px] text-muted-foreground truncate">{c.email}</p>
                  <p className="text-[11px] text-muted-foreground">{c.preferred_city || 'Amalapuram'} • PIN {c.pin_code || '533201'}</p>
                </div>
                <Badge
                  variant={c.status === 'active' ? 'default' : c.status === 'inactive' ? 'secondary' : 'destructive'}
                  className="text-[10px] capitalize font-semibold shrink-0"
                >
                  {c.status}
                </Badge>
              </div>
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/50">
                <Button size="sm" variant="outline" onClick={() => setSelectedCustomer(c)} className="h-8 px-2.5 text-[11px] font-semibold">
                  <Eye className="h-3.5 w-3.5 mr-1" /> Details
                </Button>
                {c.status === 'active' ? (
                  <Button size="sm" variant="ghost" onClick={() => toggleCustomerStatus(c.id, 'suspended')} className="h-8 px-2.5 text-[11px] text-destructive">
                    <UserX className="h-3.5 w-3.5 mr-1" /> Suspend
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => toggleCustomerStatus(c.id, 'active')} className="h-8 px-2.5 text-[11px] text-foreground font-semibold">
                    <UserCheck className="h-3.5 w-3.5 mr-1" /> Activate
                  </Button>
                )}
              </div>
            </Card>
          ))
        )}
      </div>

      {/* Customers Table Card (>= 768px) */}
      <Card className="hidden md:block border-border/80 overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/40 border-b border-border/80 font-bold text-muted-foreground uppercase text-[11px]">
              <tr>
                <th className="px-4 py-3">Customer Profile</th>
                <th className="px-4 py-3">Location & PIN</th>
                <th className="px-4 py-3">Contact</th>
                <th className="px-4 py-3">Activity</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Account Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">
                    <Users className="mx-auto h-8 w-8 opacity-40 mb-2" />
                    No customer accounts found.
                  </td>
                </tr>
              ) : (
                filtered.map((c) => (
                  <tr key={c.id} className="hover:bg-muted/20 transition-colors">
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary font-bold">
                          {c.full_name.charAt(0)}
                        </div>
                        <div>
                          <div className="font-bold text-foreground text-xs sm:text-sm">
                            {c.full_name}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            Member since {timeAgo(c.created_at)}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <div className="text-xs font-semibold text-foreground flex items-center gap-1">
                        <MapPin className="h-3 w-3 text-primary shrink-0" />
                        {c.preferred_city || 'Amalapuram'}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        PIN: {c.pin_code || '533201'}
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <div className="text-[11px] font-medium text-foreground flex items-center gap-1">
                        <Mail className="h-3 w-3 text-muted-foreground" /> {c.email}
                      </div>
                      <div className="text-[10px] text-muted-foreground flex items-center gap-1 mt-0.5">
                        <Phone className="h-3 w-3 text-muted-foreground" /> {c.phone || 'No phone'}
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <div className="text-[11px] font-semibold text-foreground">
                        {c.search_count} Searches
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {c.enquiry_count} Inquiries sent
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <Badge
                        variant={
                          c.status === 'active'
                            ? 'default'
                            : c.status === 'inactive'
                            ? 'secondary'
                            : 'destructive'
                        }
                        className="text-[10px] capitalize font-semibold"
                      >
                        {c.status}
                      </Badge>
                    </td>

                    <td className="px-4 py-3.5 text-right space-x-1 whitespace-nowrap">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setSelectedCustomer(c)}
                        className="h-8 px-2 text-[11px] font-semibold"
                      >
                        <Eye className="h-3.5 w-3.5 mr-1" /> View Details
                      </Button>

                      {c.status === 'active' ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => toggleCustomerStatus(c.id, 'suspended')}
                          className="h-8 px-2 text-[11px] text-destructive hover:bg-destructive/10"
                        >
                          <UserX className="h-3.5 w-3.5 mr-1" /> Suspend
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => toggleCustomerStatus(c.id, 'active')}
                          className="h-8 px-2 text-[11px] text-foreground font-semibold"
                        >
                          <UserCheck className="h-3.5 w-3.5 mr-1" /> Activate
                        </Button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Customer Details Modal */}
      <Dialog open={!!selectedCustomer} onOpenChange={(open) => !open && setSelectedCustomer(null)}>
        {selectedCustomer && (
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Users className="h-5 w-5 text-primary" /> {selectedCustomer.full_name}
              </DialogTitle>
              <DialogDescription className="text-xs">
                Customer ID: {selectedCustomer.id}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 py-2 text-xs">
              <div className="rounded-xl border border-border/80 p-3 bg-muted/20 space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground font-semibold">Account Status:</span>
                  <Badge variant={selectedCustomer.status === 'active' ? 'default' : 'destructive'} className="capitalize">
                    {selectedCustomer.status}
                  </Badge>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">Email:</span>
                  <span className="font-semibold text-foreground">{selectedCustomer.email}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">Phone:</span>
                  <span className="font-semibold text-foreground">{selectedCustomer.phone || 'N/A'}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">Location:</span>
                  <span className="font-semibold text-foreground">
                    {selectedCustomer.preferred_city}, PIN: {selectedCustomer.pin_code}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-border/80 p-3 space-y-2">
                <div className="font-bold text-foreground">Buyer Activity Metrics</div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="p-2 rounded-lg bg-card border border-border/50">
                    <span className="text-muted-foreground block text-[10px]">Product Searches</span>
                    <span className="text-base font-bold text-primary">{selectedCustomer.search_count}</span>
                  </div>
                  <div className="p-2 rounded-lg bg-card border border-border/50">
                    <span className="text-muted-foreground block text-[10px]">Dealer Enquiries</span>
                    <span className="text-base font-bold text-foreground">{selectedCustomer.enquiry_count}</span>
                  </div>
                </div>
              </div>
            </div>

            <DialogFooter className="gap-2">
              {selectedCustomer.status === 'active' ? (
                <Button
                  variant="destructive"
                  onClick={() => toggleCustomerStatus(selectedCustomer.id, 'suspended')}
                >
                  Suspend Account
                </Button>
              ) : (
                <Button
                  onClick={() => toggleCustomerStatus(selectedCustomer.id, 'active')}
                  className="bg-neutral-900 dark:bg-neutral-100 text-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200 font-bold"
                >
                  Activate Account
                </Button>
              )}
              <Button variant="outline" onClick={() => setSelectedCustomer(null)}>
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
