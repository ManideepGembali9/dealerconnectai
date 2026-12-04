
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  formatINR,
  getDiscountPercent,
  getEffectivePrice,
} from '@/lib/format';
import { broadcastSync } from '@/lib/firebase-db';
import { supabase } from '@/lib/supabase';
import type { Dealer, Product } from '@/lib/types';
import { DollarSign, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

type Module06Props = {
  dealer: Dealer;
  products: Product[];
  onRefreshProducts: () => Promise<void>;
};

type PriceEdit = {
  price: number;
  discount: number | null;
};

type Feedback = {
  type: 'success' | 'error';
  text: string;
};

export function Module06DealerPricing({
  dealer,
  products,
  onRefreshProducts,
}: Module06Props) {
  const [search, setSearch] = useState('');
  const [priceEdits, setPriceEdits] = useState<
    Record<string, PriceEdit>
  >({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const filteredProducts = useMemo(() => {
    const query = search.trim().toLowerCase();

    if (!query) return products;

    return products.filter((product) => {
      return (
        product.name.toLowerCase().includes(query) ||
        product.brand?.name?.toLowerCase().includes(query) ||
        product.category?.name?.toLowerCase().includes(query)
      );
    });
  }, [products, search]);

  const getCurrentPrice = (product: Product) =>
    priceEdits[product.id]?.price ?? product.price;

  const getCurrentDiscount = (product: Product) =>
    priceEdits[product.id] !== undefined
      ? priceEdits[product.id].discount
      : product.discount_price;

  const updatePriceEdit = (
    product: Product,
    changes: Partial<PriceEdit>
  ) => {
    setPriceEdits((previous) => {
      const current: PriceEdit = previous[product.id] ?? {
        price: product.price,
        discount: product.discount_price ?? null,
      };

      return {
        ...previous,
        [product.id]: {
          ...current,
          ...changes,
        },
      };
    });

    setFeedback(null);
  };

  const handlePriceUpdate = async (product: Product) => {
    const edit = priceEdits[product.id];

    if (!edit || savingId !== null) return;

    if (!Number.isFinite(edit.price) || edit.price <= 0) {
      toast.error('Enter a valid product price.');
      return;
    }

    if (
      edit.discount !== null &&
      (!Number.isFinite(edit.discount) ||
        edit.discount < 0 ||
        edit.discount > edit.price)
    ) {
      toast.error(
        'Offer price must be between zero and the product price.'
      );
      return;
    }

    setSavingId(product.id);
    setFeedback(null);

    try {
      const { data, error } = await supabase
        .from('products')
        .update({
          price: edit.price,
          discount_price: edit.discount,
        })
        .eq('id', product.id)
        .eq('dealer_id', dealer.id)
        .select('id')
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        throw new Error(
          'Product was not updated. Check dealer ownership and permissions.'
        );
      }

      broadcastSync('products', {
        id: product.id,
        dealer_id: dealer.id,
        price: edit.price,
        discount_price: edit.discount,
      });

      setPriceEdits((previous) => {
        const next = { ...previous };
        delete next[product.id];
        return next;
      });

      await onRefreshProducts();

      setFeedback({
        type: 'success',
        text: `Pricing updated for "${product.name}".`,
      });

      toast.success(`Pricing updated for ${product.name}`);
    } catch (error) {
      console.error('Dealer pricing update failed:', error);

      const message =
        error instanceof Error
          ? error.message
          : 'Failed to update product pricing.';

      setFeedback({
        type: 'error',
        text: message,
      });

      toast.error(message);
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-black tracking-tight text-foreground sm:text-3xl">
          <DollarSign className="h-7 w-7" />
          Price Management
        </h1>

        <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
          Manage your shop prices, promotional offers and customer savings.
        </p>
      </div>

      {feedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${feedback.type === 'success'
            ? 'border-border bg-muted text-foreground'
            : 'border-destructive/30 bg-destructive/10 text-destructive'
            }`}
        >
          <span>{feedback.text}</span>

          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] opacity-70 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="relative w-full sm:w-80">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />

        <Input
          placeholder="Search products..."
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="h-9 pl-9 text-xs"
        />
      </div>

      {filteredProducts.length === 0 ? (
        <Card className="p-8 text-center">
          <p className="text-sm font-semibold text-foreground">
            No products found
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Try another search or add products to your shop.
          </p>
        </Card>
      ) : (
        <>
          {/* Mobile pricing cards */}
          <div className="space-y-2.5 md:hidden">
            {filteredProducts.map((product) => {
              const currentPrice = getCurrentPrice(product);
              const currentDiscount = getCurrentDiscount(product);
              const effectivePrice = getEffectivePrice(
                currentPrice,
                currentDiscount
              );
              const hasChanged =
                priceEdits[product.id] !== undefined;

              return (
                <Card
                  key={product.id}
                  className="space-y-3 rounded-2xl border-border p-3.5 shadow-sm"
                >
                  <div>
                    <p className="truncate text-sm font-black text-foreground">
                      {product.name}
                    </p>

                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Effective price:{' '}
                      <strong className="text-foreground">
                        {formatINR(effectivePrice)}
                      </strong>
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Label className="text-[10px] font-bold">
                        MRP (₹)
                      </Label>

                      <Input
                        type="number"
                        value={currentPrice}
                        onChange={(event) =>
                          updatePriceEdit(product, {
                            price:
                              event.target.value === ''
                                ? 0
                                : Number(event.target.value),
                          })
                        }
                        className="mt-1 h-9 text-xs font-bold"
                        min={0}
                        step="0.01"
                      />
                    </div>

                    <div>
                      <Label className="text-[10px] font-bold">
                        Offer Price (₹)
                      </Label>

                      <Input
                        type="number"
                        value={currentDiscount ?? ''}
                        placeholder="No offer"
                        onChange={(event) =>
                          updatePriceEdit(product, {
                            discount:
                              event.target.value === ''
                                ? null
                                : Number(event.target.value),
                          })
                        }
                        className="mt-1 h-9 text-xs font-bold"
                        min={0}
                        step="0.01"
                      />
                    </div>
                  </div>

                  <Button
                    size="sm"
                    disabled={!hasChanged || savingId !== null}
                    onClick={() => handlePriceUpdate(product)}
                    className="h-9 w-full text-xs font-bold"
                  >
                    {savingId === product.id
                      ? 'Saving...'
                      : 'Update Price'}
                  </Button>
                </Card>
              );
            })}
          </div>

          {/* Desktop pricing table */}
          <Card className="hidden overflow-hidden border-border shadow-sm md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-muted/40 text-[11px] font-bold uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3">Product</th>
                    <th className="px-4 py-3">MRP (₹)</th>
                    <th className="px-4 py-3">Offer Price (₹)</th>
                    <th className="px-4 py-3">Discount</th>
                    <th className="px-4 py-3">Effective Price</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-border/60">
                  {filteredProducts.map((product) => {
                    const currentPrice = getCurrentPrice(product);
                    const currentDiscount =
                      getCurrentDiscount(product);
                    const effectivePrice = getEffectivePrice(
                      currentPrice,
                      currentDiscount
                    );
                    const discountPercent = getDiscountPercent(
                      currentPrice,
                      currentDiscount
                    );
                    const hasChanged =
                      priceEdits[product.id] !== undefined;

                    return (
                      <tr
                        key={product.id}
                        className="transition-colors hover:bg-muted/20"
                      >
                        <td className="px-4 py-3.5">
                          <span className="block text-xs font-bold text-foreground sm:text-sm">
                            {product.name}
                          </span>

                          <span className="text-[10px] text-muted-foreground">
                            {product.brand?.name || 'General'} ·{' '}
                            {product.category?.name || 'General'}
                          </span>
                        </td>

                        <td className="px-4 py-3.5">
                          <Input
                            type="number"
                            value={currentPrice}
                            onChange={(event) =>
                              updatePriceEdit(product, {
                                price:
                                  event.target.value === ''
                                    ? 0
                                    : Number(event.target.value),
                              })
                            }
                            className="h-8 w-28 text-xs font-bold"
                            min={0}
                            step="0.01"
                          />
                        </td>

                        <td className="px-4 py-3.5">
                          <Input
                            type="number"
                            value={currentDiscount ?? ''}
                            placeholder="No discount"
                            onChange={(event) =>
                              updatePriceEdit(product, {
                                discount:
                                  event.target.value === ''
                                    ? null
                                    : Number(event.target.value),
                              })
                            }
                            className="h-8 w-28 text-xs font-bold"
                            min={0}
                            step="0.01"
                          />
                        </td>

                        <td className="px-4 py-3.5">
                          {discountPercent > 0 ? (
                            <Badge className="text-[10px] font-bold">
                              {discountPercent}% OFF
                            </Badge>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">
                              Regular price
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3.5 text-xs font-bold text-foreground sm:text-sm">
                          {formatINR(effectivePrice)}
                        </td>

                        <td className="px-4 py-3.5 text-right">
                          <Button
                            size="sm"
                            disabled={
                              !hasChanged || savingId !== null
                            }
                            onClick={() =>
                              handlePriceUpdate(product)
                            }
                            className="h-8 px-3 text-[11px] font-bold"
                          >
                            {savingId === product.id
                              ? 'Saving...'
                              : 'Update Price'}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
