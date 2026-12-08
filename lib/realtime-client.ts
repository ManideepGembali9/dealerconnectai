'use client';

import { useEffect, useRef } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import type { RealtimeTopic } from './server-db';
import { createSupabaseBrowserClient, isSupabaseConfigured } from './supabase/client';

export type ClientRealtimeEvent = {
  id: string;
  topic: RealtimeTopic;
  action: 'created' | 'updated' | 'deleted' | 'status_changed' | 'moderated' | 'replied' | 'reset';
  recordId?: string;
  dealerId?: string | null;
  productId?: string | null;
  customerId?: string | null;
  customerEmail?: string | null;
  recipientRole?: 'customer' | 'dealer' | 'admin' | 'all';
  timestamp: string;
};

type ListenerEntry = {
  topics: RealtimeTopic[] | 'all';
  onEvent: (evt?: ClientRealtimeEvent) => void;
  onReconnect?: () => void;
};

const REALTIME_CHANNEL_NAME = 'dealerconnect-live-sync';
const BROADCAST_CHANNEL_NAME = 'dc_sync_channel';

const SUPABASE_TABLE_TOPICS: Array<{ table: string; topic: RealtimeTopic }> = [
  { table: 'notifications', topic: 'notifications' },
  { table: 'enquiries', topic: 'enquiries' },
  { table: 'messages', topic: 'enquiries' },
  { table: 'products', topic: 'products' },
  { table: 'dealer_inventory', topic: 'products' },
  { table: 'dealers', topic: 'dealers' },
  { table: 'reviews', topic: 'reviews' },
  { table: 'categories', topic: 'categories' },
  { table: 'brands', topic: 'brands' },
  { table: 'customer_favorites', topic: 'customer_state' },
];

const listeners = new Map<number, ListenerEntry>();
let nextListenerId = 1;
let sharedChannel: RealtimeChannel | null = null;
let sharedBroadcastChannel: BroadcastChannel | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let hasConnectedOnce = false;
let hasDisconnected = false;
let windowHooksBound = false;

function dispatchToListeners(event: ClientRealtimeEvent) {
  listeners.forEach((entry) => {
    if (entry.topics === 'all' || entry.topics.includes(event.topic)) {
      try {
        entry.onEvent(event);
      } catch {
        // ignore listener failure
      }
    }
  });
}

function dispatchReconnect() {
  listeners.forEach((entry) => {
    try {
      entry.onReconnect?.();
      if (!entry.onReconnect) entry.onEvent();
    } catch {
      // ignore listener failure
    }
  });
}

function mapSupabaseEventType(
  eventType: string | undefined
): ClientRealtimeEvent['action'] {
  if (eventType === 'INSERT') return 'created';
  if (eventType === 'DELETE') return 'deleted';
  return 'updated';
}

function cleanupConnection() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (sharedChannel) {
    const channelToRemove = sharedChannel;
    sharedChannel = null;
    try {
      if (isSupabaseConfigured()) {
        const supabase = createSupabaseBrowserClient();
        void supabase.removeChannel(channelToRemove);
      } else {
        void channelToRemove.unsubscribe();
      }
    } catch {
      // ignore channel cleanup error
    }
  }

  if (sharedBroadcastChannel) {
    try {
      sharedBroadcastChannel.close();
    } catch {
      // ignore BroadcastChannel close error
    }
    sharedBroadcastChannel = null;
  }
}

function ensureCrossTabBroadcastChannel() {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  if (sharedBroadcastChannel) return;

  try {
    const bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    bc.onmessage = (msg) => {
      const payload = msg?.data as ClientRealtimeEvent | undefined;
      if (payload?.topic) {
        dispatchToListeners(payload);
      }
    };
    sharedBroadcastChannel = bc;
  } catch {
    // BroadcastChannel unavailable in restricted contexts
  }
}

function connectSupabaseRealtime() {
  if (typeof window === 'undefined' || listeners.size === 0) return;
  ensureCrossTabBroadcastChannel();

  if (!isSupabaseConfigured() || sharedChannel) return;

  try {
    const supabase = createSupabaseBrowserClient();
    const channel = supabase.channel(REALTIME_CHANNEL_NAME, {
      config: {
        broadcast: { self: false },
      },
    });

    for (const mapping of SUPABASE_TABLE_TOPICS) {
      channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: mapping.table },
        (payload) => {
          const rec = (payload.new || payload.old || {}) as Record<string, unknown>;
          dispatchToListeners({
            id: `pg-${mapping.table}-${Date.now()}`,
            topic: mapping.topic,
            action: mapSupabaseEventType(payload.eventType),
            recordId: typeof rec.id === 'string' ? rec.id : undefined,
            dealerId: typeof rec.dealer_id === 'string' ? rec.dealer_id : null,
            productId: typeof rec.product_id === 'string' ? rec.product_id : null,
            customerId: typeof rec.customer_id === 'string' ? rec.customer_id : null,
            timestamp: new Date().toISOString(),
          });
        }
      );
    }

    channel.on('broadcast', { event: 'sync' }, (msg) => {
      const payload = msg?.payload as ClientRealtimeEvent | undefined;
      if (payload?.topic) {
        dispatchToListeners(payload);
      }
    });

    sharedChannel = channel;
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        const shouldRefresh = hasConnectedOnce && hasDisconnected;
        hasConnectedOnce = true;
        hasDisconnected = false;
        reconnectAttempt = 0;
        if (shouldRefresh) {
          dispatchReconnect();
        }
      } else if (
        status === 'CHANNEL_ERROR' ||
        status === 'TIMED_OUT' ||
        status === 'CLOSED'
      ) {
        hasDisconnected = true;
        if (sharedChannel === channel) {
          sharedChannel = null;
          try {
            void supabase.removeChannel(channel);
          } catch {
            // ignore
          }
        }
        if (listeners.size === 0 || reconnectTimer) return;
        const delay = Math.min(1500 * Math.pow(2, reconnectAttempt), 15000);
        reconnectAttempt += 1;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectSupabaseRealtime();
        }, delay);
      }
    });
  } catch {
    // ignore Supabase browser client initialization failure
  }
}

function ensureWindowHooks() {
  if (typeof window === 'undefined' || windowHooksBound) return;
  windowHooksBound = true;

  window.addEventListener('online', () => {
    hasDisconnected = true;
    cleanupConnection();
    connectSupabaseRealtime();
    dispatchReconnect();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && listeners.size > 0) {
      connectSupabaseRealtime();
      dispatchReconnect();
    }
  });

  window.addEventListener('storage', (e) => {
    if (e.key === 'dc_sync_signal' && e.newValue) {
      try {
        const parsed = JSON.parse(e.newValue) as { type?: RealtimeTopic; topic?: RealtimeTopic };
        const topic = parsed.topic || parsed.type;
        if (topic) {
          dispatchToListeners({
            id: `ls-${Date.now()}`,
            topic,
            action: 'updated',
            timestamp: new Date().toISOString(),
          });
        }
      } catch {
        // ignore malformed signal
      }
    }
  });

  window.addEventListener('pagehide', () => {
    cleanupConnection();
  });

  window.addEventListener('beforeunload', () => {
    cleanupConnection();
  });

  window.addEventListener('pageshow', (evt) => {
    if (evt.persisted && listeners.size > 0) {
      cleanupConnection();
      connectSupabaseRealtime();
      dispatchReconnect();
    }
  });
}

export function publishRealtimeBroadcast(
  topic: RealtimeTopic,
  partial?: Partial<ClientRealtimeEvent>
): void {
  if (typeof window === 'undefined') return;
  const event: ClientRealtimeEvent = {
    id: partial?.id || `bc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    topic,
    action: partial?.action || 'updated',
    recordId: partial?.recordId,
    dealerId: partial?.dealerId ?? null,
    productId: partial?.productId ?? null,
    customerId: partial?.customerId ?? null,
    customerEmail: partial?.customerEmail ?? null,
    recipientRole: partial?.recipientRole,
    timestamp: partial?.timestamp || new Date().toISOString(),
  };

  if (sharedBroadcastChannel) {
    try {
      sharedBroadcastChannel.postMessage(event);
    } catch {
      // ignore cross-tab post error
    }
  }

  if (sharedChannel) {
    try {
      void sharedChannel.send({
        type: 'broadcast',
        event: 'sync',
        payload: event,
      });
    } catch {
      // ignore broadcast send error when offline
    }
  }
}

export function forceRealtimeReconnect() {
  if (typeof window === 'undefined') return;
  hasDisconnected = true;
  cleanupConnection();
  connectSupabaseRealtime();
}

export function subscribeRealtime(entry: ListenerEntry): () => void {
  const id = nextListenerId++;
  listeners.set(id, entry);
  ensureWindowHooks();
  connectSupabaseRealtime();

  return () => {
    listeners.delete(id);
    if (listeners.size === 0) {
      cleanupConnection();
    }
  };
}

export function useRealtimeSync(
  topics: RealtimeTopic[] | 'all',
  onSync: (event?: ClientRealtimeEvent) => void,
  options?: {
    enabled?: boolean;
    debounceMs?: number;
    onReconnect?: () => void;
  }
) {
  const onSyncRef = useRef(onSync);
  const onReconnectRef = useRef(options?.onReconnect);
  onSyncRef.current = onSync;
  onReconnectRef.current = options?.onReconnect;

  const enabled = options?.enabled !== false;
  const debounceMs = options?.debounceMs ?? 80;
  const topicsKey = topics === 'all' ? 'all' : topics.join(',');

  useEffect(() => {
    if (!enabled) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const parsedTopics: RealtimeTopic[] | 'all' =
      topicsKey === 'all' ? 'all' : (topicsKey.split(',') as RealtimeTopic[]);

    const scheduleSync = (evt?: ClientRealtimeEvent) => {
      if (debounceMs <= 0) {
        onSyncRef.current(evt);
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onSyncRef.current(evt);
      }, debounceMs);
    };

    const unsub = subscribeRealtime({
      topics: parsedTopics,
      onEvent: (evt) => scheduleSync(evt),
      onReconnect: () => {
        if (onReconnectRef.current) onReconnectRef.current();
        else scheduleSync();
      },
    });

    const handleLocalSync = (e: Event) => {
      const detail = (e as CustomEvent)?.detail as {
        topic?: RealtimeTopic | 'reconnect';
        type?: RealtimeTopic;
      } | undefined;
      const resolvedTopic = detail?.topic || detail?.type;
      if (
        !resolvedTopic ||
        resolvedTopic === 'reconnect' ||
        parsedTopics === 'all' ||
        parsedTopics.includes(resolvedTopic)
      ) {
        scheduleSync(
          resolvedTopic && resolvedTopic !== 'reconnect'
            ? ({ topic: resolvedTopic } as ClientRealtimeEvent)
            : undefined
        );
      }
    };

    window.addEventListener('dc-sync-event', handleLocalSync);

    return () => {
      if (timer) clearTimeout(timer);
      unsub();
      window.removeEventListener('dc-sync-event', handleLocalSync);
    };
  }, [enabled, debounceMs, topicsKey]);
}
