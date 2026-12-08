const CACHE_NAME = 'dealerconnect-static-v3';
const PUBLIC_STATIC_ASSETS = [
  '/offline.html',
  '/manifest.json',
  '/manifest-dealer.json',
  '/manifest-admin.json',
  '/icon.svg',
  '/icon-192.svg',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png',
  '/icons/dealer-192x192.png',
  '/icons/dealer-512x512.png',
  '/icons/admin-192x192.png',
  '/icons/admin-512x512.png',
];

const PRIVATE_PREFIXES = [
  '/api/',
  '/admin',
  '/dealer',
  '/profile',
  '/customer/',
  '/messages',
  '/notifications',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PUBLIC_STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return;

  // Security guard: NEVER cache API routes, auth cookies, or private portal/account pages
  const isPrivatePath = PRIVATE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
  if (isPrivatePath || request.headers.has('authorization')) {
    if (request.mode === 'navigate') {
      event.respondWith(fetch(request).catch(() => caches.match('/offline.html')));
    }
    return;
  }

  // Navigations always fetch network directly (never persist HTML containing user/account state)
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('/offline.html')));
    return;
  }

  // Only cache immutable public static assets cleanly
  const isStaticAsset =
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.endsWith('.svg') ||
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.json') ||
    request.destination === 'font' ||
    request.destination === 'style';

  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((res) => {
            const cc = res.headers.get('cache-control') || '';
            if (res.ok && !cc.includes('no-store') && !cc.includes('private')) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return res;
          })
          .catch(() => cached);
      })
    );
  }
});

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      try {
        payload = { body: event.data.text() };
      } catch {
        payload = {};
      }
    }
  }

  const appName =
    typeof payload.appName === 'string' && payload.appName.trim()
      ? payload.appName.trim()
      : 'Local Shop Product Finder';
  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim()
      : appName;
  const rawBody =
    typeof payload.body === 'string' && payload.body.trim()
      ? payload.body.trim()
      : typeof payload.message === 'string' && payload.message.trim()
      ? payload.message.trim()
      : 'You have a new update.';
  const body = rawBody.includes(appName) ? rawBody : `${rawBody}\n${appName}`;

  const recipientRole = payload.recipientRole === 'dealer' ? 'dealer' : 'customer';
  const defaultUrl =
    recipientRole === 'dealer'
      ? '/dealer?tab=06-notifications'
      : '/customer/notifications';
  const targetUrl =
    typeof payload.url === 'string' && payload.url.trim()
      ? payload.url.trim()
      : defaultUrl;
  const defaultIcon =
    recipientRole === 'dealer'
      ? '/icons/dealer-192x192.png'
      : '/icons/icon-192x192.png';
  const icon =
    typeof payload.icon === 'string' && payload.icon.trim()
      ? payload.icon.trim()
      : defaultIcon;

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon,
      badge:
        typeof payload.badge === 'string' && payload.badge.trim()
          ? payload.badge.trim()
          : '/icons/icon-192x192.png',
      tag:
        typeof payload.tag === 'string' && payload.tag.trim()
          ? payload.tag.trim()
          : `lspf-push-${Date.now()}`,
      renotify: true,
      data: {
        url: targetUrl,
        appName,
        recipientRole,
        notificationId: payload.notificationId || null,
      },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const fallbackUrl =
    data.recipientRole === 'dealer'
      ? '/dealer?tab=06-notifications'
      : '/customer/notifications';
  const rawUrl =
    typeof data.url === 'string' && data.url.trim() ? data.url.trim() : fallbackUrl;
  const fullTargetUrl = new URL(rawUrl, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (clientList) => {
        const sameOriginClients = clientList.filter(
          (c) => typeof c.url === 'string' && c.url.startsWith(self.location.origin)
        );
        const exactClient = sameOriginClients.find((c) => c.url === fullTargetUrl);
        const targetClient = exactClient || sameOriginClients[0];

        if (targetClient) {
          if (targetClient.url !== fullTargetUrl && typeof targetClient.navigate === 'function') {
            await targetClient.navigate(fullTargetUrl).catch(() => {});
          }
          if (typeof targetClient.focus === 'function') {
            return targetClient.focus();
          }
        }

        if (typeof self.clients.openWindow === 'function') {
          return self.clients.openWindow(fullTargetUrl);
        }
        return undefined;
      })
  );
});
