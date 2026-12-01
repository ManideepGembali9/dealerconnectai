'use client';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatINR,getDiscountPercent,getEffectivePrice } from '@/lib/format';
import { broadcastSync } from '@/lib/firebase-db';
import { supabase } from '@/lib/supabase';
import type { Dealer,Product } from '@/lib/types';
import {
  DollarSign,Search
} from 'lucide-react';
import { useMemo,useState } from 'react';
import { toast } from 'sonner';

type Module06Props = {
  dealer: Dealer;
  products: Product[];
  onRefreshProducts: () => Promise<void>;
};

export function Module06DealerPricing({ dealer, products, onRefreshProducts }: Module06Props) {
  const [search, setSearch] = useState('');
  const [priceEdits, setPriceEdits] = useState<Record<string, { price: number; discount: number | null }>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      if (search) {
        const q = search.toLowerCase();
        return (
          p.name.toLowerCase().includes(q) ||
          p.brand?.name?.toLowerCase().includes(q) ||
          p.category?.name?.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [products, search]);

  const handlePriceUpdate = async (p: Product) => {
    const edit = priceEdits[p.id];
    if (!edit) return;

    setSavingId(p.id);
    try {
      const { error } = await supabase
        .from('products')
        .update({
          price: edit.price,
          discount_price: edit.discount,
        })
        .eq('id', p.id)
        .eq('dealer_id', dealer.id);

      if (error) throw error;
      broadcastSync('products', { id: p.id, price: edit.price, discount_price: edit.discount });
      setPriceEdits((prev) => {
        const next = { ...prev };
        delete next[p.id];
        return next;
      });
      setFeedback({ type: 'success', text: `Pricing updated for "${p.name}".` });
      toast.success(`Pricing updated for ${p.name}`);
      await onRefreshProducts();
    } catch {
      setFeedback({ type: 'error', text: 'Failed to update price' });
      toast.error('Failed to update price');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-black tracking-tight text-foreground sm:text-3xl flex items-center gap-2">
          <DollarSign className="h-7 w-7 text-foreground" /> Price Management
        </h1>
        <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
          Set shop showroom retail prices, promotional discount offers & calculate buyer savings
        </p>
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

      {/* Search Input */}
      <div className="relative w-full sm:w-80">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          placeholder="Search items for price adjustment..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-9 h-9 text-xs"
        />
      </div>

      {/* Mobile Pricing Cards (< 768px) */}
      <div className="md:hidden space-y-2.5">
        {filteredProducts.map((p) => {
          const currentPrice = priceEdits[p.id]?.price !== undefined ? priceEdits[p.id].price : p.price;
          const currentDiscount = priceEdits[p.id] !== undefined ? priceEdits[p.id].discount : p.discount_price;
          const effective = getEffectivePrice(currentPrice, currentDiscount);
          const hasChanged = priceEdits[p.id] !== undefined;
          return (
            <Card key={p.id} className="p-3.5 border-border/80 rounded-2xl space-y-2.5 shadow-xs">
              <div>
                <p className="text-sm font-black text-foreground truncate">{p.name}</p>
                <p className="text-[11px] text-muted-foreground">Effective: <strong className="text-foreground">{formatINR(effective)}</strong></p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-[10px] font-bold">MRP (₹)</Label>
                  <Input
                    type="number"
                    value={currentPrice}
                    onChange={(e) => setPriceEdits((prev) => ({ ...prev, [p.id]: { price: parseFloat(e.target.value) || 0, discount: currentDiscount } }))}
                    className="h-9 text-xs font-bold mt-0.5"
                    min={0}
                  />
                </div>
                <div>
                  <Label className="text-[10px] font-bold">Offer (₹)</Label>
                  <Input
                    type="number"
                    value={currentDiscount || ''}
                    placeholder="None"
                    onChange={(e) => setPriceEdits((prev) => ({ ...prev, [p.id]: { price: currentPrice, discount: e.target.value ? parseFloat(e.target.value) : null } }))}
                    className="h-9 text-xs font-bold mt-0.5"
                    min={0}
                  />
                </div>
              </div>
              <Button
                size="sm"
                disabled={!hasChanged || savingId === p.id}
                onClick={() => handlePriceUpdate(p)}
                className="w-full h-9 text-xs font-bold bg-black hover:bg-neutral-800 dark:bg-white dark:hover:bg-neutral-200 dark:text-black text-white"
              >
                {savingId === p.id ? 'Saving...' : 'Update Price'}
              </Button>
            </Card>
          );
        })}
      </div>

      {/* Pricing Table Card (>= 768px) */}
      <Card className="hidden md:block border-border/80 overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/40 border-b border-border/80 font-bold text-muted-foreground uppercase text-[11px]">
              <tr>
                <th className="px-4 py-3">Product Name</th>
                <th className="px-4 py-3">Store Price (MRP ₹)</th>
                <th className="px-4 py-3">Offer Price (₹)</th>
                <th className="px-4 py-3">Calculated Discount</th>
                <th className="px-4 py-3">Buyer Effective Price</th>
                <th className="px-4 py-3 text-right">Save Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {filteredProducts.map((p) => {
                const currentPrice = priceEdits[p.id]?.price !== undefined ? priceEdits[p.id].price : p.price;
                const currentDiscount =
                  priceEdits[p.id] !== undefined ? priceEdits[p.id].discount : p.discount_price;
                const effective = getEffectivePrice(currentPrice, currentDiscount);
                const discountPct = getDiscountPercent(currentPrice, currentDiscount);
                const hasChanged = priceEdits[p.id] !== undefined;

                return (
                  <tr key={p.id} className="hover:bg-muted/20 transition-colors">
                    <td className="px-4 py-3.5">
                      <span className="font-bold text-foreground text-xs sm:text-sm block">
                        {p.name}
                      </span>
                      <span className="text-[10px] text-muted-foreground">
                        {p.brand?.name || 'General'} • {p.category?.name || 'General'}
                      </span>
                    </td>

                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-1">
                        <span className="text-muted-foreground font-semibold">₹</span>
                        <Input
                          type="number"
                          value={currentPrice}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value) || 0;
                            setPriceEdits((prev) => ({
                              ...prev,
                              [p.id]: { price: val, discount: currentDiscount },
                            }));
                          }}
                          className="h-8 w-28 text-xs font-bold"
                          min={0}
                        />
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-1">
                        <span className="text-muted-foreground font-semibold">₹</span>
                        <Input
                          type="number"
                          value={currentDiscount || ''}
                          placeholder="No discount"
                          onChange={(e) => {
                            const val = e.target.value ? parseFloat(e.target.value) : null;
                            setPriceEdits((prev) => ({
                              ...prev,
                              [p.id]: { price: currentPrice, discount: val },
                            }));
                          }}
                          className="h-8 w-28 text-xs font-bold"
                          min={0}
                        />
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      {discountPct > 0 ? (
                        <Badge className="bg-neutral-900 dark:bg-neutral-100 font-bold text-[10px]">
                          {discountPct}% OFF
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground text-[11px]">Regular MRP</span>
                      )}
                    </td>

                    <td className="px-4 py-3.5 font-bold text-foreground text-xs sm:text-sm">
                      {formatINR(effective)}
                    </td>

                    <td className="px-4 py-3.5 text-right">
                      <Button
                        size="sm"
                        disabled={!hasChanged || savingId === p.id}
                        onClick={() => handlePriceUpdate(p)}
                        className="h-8 px-3 text-[11px] font-bold bg-black hover:bg-neutral-800 dark:bg-white dark:hover:bg-neutral-200 dark:text-black text-white disabled:opacity-40"
                      >
                        {savingId === p.id ? 'Saving...' : 'Update Price'}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
