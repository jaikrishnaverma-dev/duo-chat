import { api } from './api';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function subscribeToPush(
  roomSlug: string,
  hidePreview: boolean
): Promise<{ ok: boolean; error?: string }> {
  if (!isPushSupported()) {
    return { ok: false, error: 'Push notifications are not supported on this browser.' };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, error: 'Notification permission was denied.' };
  }

  const vapid = await api.getVapidPublicKey();
  if (!vapid.enabled || !vapid.publicKey) {
    return { ok: false, error: 'Push notifications are not configured on the server.' };
  }

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapid.publicKey) as unknown as BufferSource,
    });
  }

  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    return { ok: false, error: 'Invalid browser push subscription keys.' };
  }

  await api.subscribePush({
    roomSlug,
    hidePreview,
    subscription: {
      endpoint: json.endpoint,
      keys: {
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
      },
    },
  });

  return { ok: true };
}

/**
 * If the user has already granted Notification permission on this device/PWA,
 * automatically register/re-associate their push subscription with the current room member.
 */
export async function syncPushIfGranted(roomSlug: string, hidePreview: boolean): Promise<boolean> {
  if (!isPushSupported()) return false;
  if (Notification.permission !== 'granted') return false;
  try {
    const res = await subscribeToPush(roomSlug, hidePreview);
    return res.ok;
  } catch {
    return false;
  }
}

export async function showLocalNotification(params: {
  title: string;
  body: string;
  url: string;
  tag: string;
}): Promise<void> {
  if (!isPushSupported() || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(params.title, {
      body: params.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: params.tag,
      data: { url: params.url },
    });
  } catch {
    // ignore if browser blocks local notification
  }
}

export function sendUnfocusBeacon(roomSlug: string): void {
  if (typeof window === 'undefined') return;
  const payload = JSON.stringify({ roomSlug });
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    const blob = new Blob([payload], { type: 'application/json' });
    if (navigator.sendBeacon('/api/push/unfocus', blob)) {
      return;
    }
  }
  fetch('/api/push/unfocus', {
    method: 'POST',
    credentials: 'include',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  }).catch(() => undefined);
}

export async function unsubscribeFromPush(roomSlug: string): Promise<void> {
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  await api.unsubscribePush(roomSlug, sub.endpoint).catch(() => undefined);
}
