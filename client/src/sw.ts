/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkFirst } from 'workbox-strategies';
import { savePendingShare } from './lib/shareTarget';

declare let self: ServiceWorkerGlobalScope;

self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// Intercept Web Share Target POST before Workbox routing
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname === '/share-target' && event.request.method === 'POST') {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const title = formData.get('title');
          const text = formData.get('text');
          const sharedUrl = formData.get('url');
          const mediaEntries = [
            ...formData.getAll('media'),
            ...formData.getAll('files'),
          ];
          const files = mediaEntries.filter(
            (entry): entry is File => entry instanceof File && entry.size > 0
          );

          await savePendingShare({
            title: typeof title === 'string' ? title : undefined,
            text: typeof text === 'string' ? text : undefined,
            url: typeof sharedUrl === 'string' ? sharedUrl : undefined,
            files,
          });
        } catch (err) {
          console.error('[sw] share-target error:', err);
        }

        return Response.redirect('/?share=1', 303);
      })()
    );
  }
});

// SPA navigation fallback, excluding API, Socket.io, and share-target paths
const navRoute = new NavigationRoute(
  new NetworkFirst({
    cacheName: 'duo-pages',
    networkTimeoutSeconds: 3,
  }),
  {
    denylist: [/^\/api\//, /^\/socket\.io\//, /^\/share-target/],
  }
);
registerRoute(navRoute);

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let data: {
    title?: string;
    body?: string;
    url?: string;
    tag?: string;
    vibrate?: number[];
    requireInteraction?: boolean;
    renotify?: boolean;
  } = {};

  try {
    data = event.data.json();
  } catch {
    data = { title: 'Duo', body: event.data.text() };
  }

  const title = data.title || 'Duo';
  const options: NotificationOptions & {
    vibrate?: number[];
    renotify?: boolean;
  } = {
    body: data.body || 'New message 💌',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag || 'duo-message',
    vibrate: data.vibrate || [120, 60, 120],
    requireInteraction: Boolean(data.requireInteraction),
    renotify: Boolean(data.renotify),
    data: { url: data.url || '/' },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data?.url as string) || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        const url = new URL(client.url);
        if (url.origin === self.location.origin) {
          if ('focus' in client) {
            client.focus();
          }
          if ('navigate' in client && `${url.pathname}${url.search}` !== targetUrl) {
            return client.navigate(targetUrl);
          }
          return client;
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
