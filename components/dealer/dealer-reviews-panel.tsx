'use client';

import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { apiSync } from '@/lib/api-sync';
import { timeAgo } from '@/lib/format';
import type { Dealer, Product, Review } from '@/lib/types';
import {
  CheckCircle2,
  MessageSquareReply,
  Package,
  Send,
  Star,
  Store,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';

type DealerReviewsPanelProps = {
  dealer: Dealer;
  reviews: Review[];
  products: Product[];
  onRefreshReviews?: () => Promise<void>;
};

export function DealerReviewsPanel({
  dealer,
  reviews,
  products,
  onRefreshReviews,
}: DealerReviewsPanelProps) {
  const [filter, setFilter] = useState<'all' | 'product' | 'dealer' | 'unreplied'>('all');
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const productMap = useMemo(() => {
    const map: Record<string, Product> = {};
    products.forEach((p) => {
      map[p.id] = p;
    });
    return map;
  }, [products]);

  const counts = useMemo(() => {
    const visible = reviews.filter((r) => !r.is_hidden && r.is_approved !== false);
    return {
      all: visible.length,
      product: visible.filter((r) => Boolean(r.product_id)).length,
      dealer: visible.filter((r) => !r.product_id).length,
      unreplied: visible.filter((r) => !r.dealer_response).length,
    };
  }, [reviews]);

  const filtered = useMemo(() => {
    return reviews
      .filter((r) => !r.is_hidden && r.is_approved !== false)
      .filter((r) => {
        if (filter === 'product') return Boolean(r.product_id);
        if (filter === 'dealer') return !r.product_id;
        if (filter === 'unreplied') return !r.dealer_response;
        return true;
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }, [reviews, filter]);

  const handleSaveReply = async (reviewId: string) => {
    const text = (replyDrafts[reviewId] || '').trim();
    if (text.length < 2) {
      toast.error('Please enter a reply message.');
      return;
    }
    setSavingId(reviewId);
    try {
      await apiSync.updateReview({
        id: reviewId,
        action: 'dealer_reply',
        dealer_response: text,
      });
      toast.success('Reply published to customer review!');
      setReplyOpenId(null);
      if (onRefreshReviews) await onRefreshReviews();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to publish reply');
    } finally {
      setSavingId(null);
    }
  };

  const handleDeleteReply = async (reviewId: string) => {
    setSavingId(reviewId);
    try {
      await apiSync.updateReview({
        id: reviewId,
        action: 'delete_dealer_reply',
      });
      toast.success('Reply removed.');
      if (onRefreshReviews) await onRefreshReviews();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to remove reply');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <Card id="dealer-reviews" className="p-5 border-border/80 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
            <Star className="h-4 w-4 text-foreground fill-foreground" /> Customer Reviews — Products &amp; Shop ({counts.all})
          </h3>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Live customer ratings and feedback linked to your showroom and products
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'all', label: `All (${counts.all})` },
            { id: 'product', label: `Products (${counts.product})` },
            { id: 'dealer', label: `Shop (${counts.dealer})` },
            { id: 'unreplied', label: `Unreplied (${counts.unreplied})` },
          ].map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              variant={filter === item.id ? 'default' : 'outline'}
              onClick={() => setFilter(item.id as typeof filter)}
              className="h-7 px-2.5 text-[11px] rounded-lg"
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="py-8 text-center text-xs text-muted-foreground border border-dashed border-border rounded-xl">
          No customer reviews in this filter yet.
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((rev) => {
            const linkedProduct = rev.product_id ? productMap[rev.product_id] : null;
            const isReplying = replyOpenId === rev.id;

            return (
              <div
                key={rev.id}
                className="rounded-xl border border-border/80 bg-card p-3.5 space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-foreground">{rev.customer_name}</span>
                      <Badge variant="outline" className="text-[10px] gap-1">
                        {rev.product_id ? (
                          <>
                            <Package className="h-3 w-3" />{' '}
                            {linkedProduct?.name || `Product (${rev.product_id})`}
                          </>
                        ) : (
                          <>
                            <Store className="h-3 w-3" /> {dealer.shop_name} (Shop Review)
                          </>
                        )}
                      </Badge>
                      {rev.is_verified_interaction && (
                        <Badge variant="secondary" className="text-[10px] gap-1">
                          <CheckCircle2 className="h-2.5 w-2.5" /> Verified
                        </Badge>
                      )}
                    </div>
                    <p className="text-[10px] text-muted-foreground">{timeAgo(rev.created_at)}</p>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <Star
                        key={i}
                        className={`h-3.5 w-3.5 ${
                          i < rev.rating ? 'fill-foreground text-foreground' : 'text-muted-foreground/30'
                        }`}
                      />
                    ))}
                  </div>
                </div>

                <p className="text-xs text-foreground bg-muted/30 rounded-lg p-2.5 border border-border/40">
                  {rev.comment || 'No comment provided.'}
                </p>

                {rev.dealer_response && !isReplying && (
                  <div className="rounded-lg border border-border bg-muted/50 p-2.5 flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-[11px] text-foreground flex items-center gap-1">
                        <MessageSquareReply className="h-3 w-3" /> Your Reply
                      </p>
                      <p className="text-foreground mt-0.5">{rev.dealer_response}</p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={savingId === rev.id}
                      onClick={() => handleDeleteReply(rev.id)}
                      className="h-7 px-2 text-destructive"
                      title="Delete reply"
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                )}

                {isReplying ? (
                  <div className="space-y-2 pt-1">
                    <Textarea
                      rows={2}
                      value={replyDrafts[rev.id] ?? rev.dealer_response ?? ''}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({ ...prev, [rev.id]: e.target.value }))
                      }
                      placeholder="Write a helpful showroom response to the customer..."
                      className="text-xs"
                    />
                    <div className="flex items-center justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setReplyOpenId(null)}
                        className="h-8 text-xs"
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={savingId === rev.id}
                        onClick={() => handleSaveReply(rev.id)}
                        className="h-8 text-xs font-bold gap-1 bg-black hover:bg-neutral-800 text-white dark:bg-white dark:text-black"
                      >
                        <Send className="h-3 w-3" /> {savingId === rev.id ? 'Posting...' : 'Post Reply'}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setReplyDrafts((prev) => ({
                          ...prev,
                          [rev.id]: rev.dealer_response || '',
                        }));
                        setReplyOpenId(rev.id);
                      }}
                      className="h-7 px-2.5 text-[11px] gap-1"
                    >
                      <MessageSquareReply className="h-3 w-3" />{' '}
                      {rev.dealer_response ? 'Edit Reply' : 'Reply to Review'}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
