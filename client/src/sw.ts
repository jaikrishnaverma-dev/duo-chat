/// <reference lib="webworker" />
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkFirst } from 'workbox-strategies';

declare let self: ServiceWorkerGlobalScope;

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// SPA navigation fallback, excluding API and Socket.io paths
const navRoute = new NavigationRoute(
  new NetworkFirst({
    cacheName: 'duo-pages',
    networkTimeoutSeconds: 3,
  }),
  {
    denylist: [/^\/api\//, /^\/socket\.io\//],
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
