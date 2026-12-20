import webpush from 'web-push';
import { RowDataPacket } from 'mysql2/promise';
import { config } from '../config/env.js';
import { pool } from '../db/pool.js';

let vapidConfigured = false;
if (config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    config.VAPID_SUBJECT || 'mailto:hello@example.com',
    config.VAPID_PUBLIC_KEY,
    config.VAPID_PRIVATE_KEY
  );
  vapidConfigured = true;
}

export function isPushEnabled(): boolean {
  return vapidConfigured;
}

function summarizePushBody(body: string, type: string): string {
  if (type === 'media') {
    try {
      const parsed = JSON.parse(body) as { mediaType?: string };
      if (parsed.mediaType === 'image') return 'Sent a photo';
      if (parsed.mediaType === 'video') return 'Sent a video';
      if (parsed.mediaType === 'audio') return 'Sent a voice note';
    } catch {
      return 'Sent media';
    }
    return 'Sent media';
  }
  return body.length > 120 ? `${body.slice(0, 117)}...` : body;
}

async function dispatchToSubscriptions(
  subs: RowDataPacket[],
  buildPayload: (hidePreview: boolean) => string,
  options: { ttl?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' } = {}
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;

  await Promise.all(
    subs.map(async (sub) => {
      const hidePreview = Boolean(sub.hide_preview);
      const payload = buildPayload(hidePreview);

      try {
        await webpush.sendNotification(
          {
            endpoint: String(sub.endpoint),
            keys: {
              p256dh: String(sub.p256dh),
              auth: String(sub.auth),
            },
          },
          payload,
          {
            TTL: options.ttl ?? 86400,
            ...(options.urgency ? { urgency: options.urgency } : {}),
          }
        );
        sent += 1;
      } catch (err: unknown) {
        failed += 1;
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode: number }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          await pool
            .query('DELETE FROM push_subscriptions WHERE id = ?', [sub.id])
            .catch(() => undefined);
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[push] send failed (status=${statusCode}): ${msg}`);
        }
      }
    })
  );

  return { sent, failed };
}

export async function sendPushToMember(params: {
  roomId: number;
  roomSlug: string;
  roomName: string;
  messageId?: number;
  senderId: number;
  senderName: string;
  recipientId: number;
  body: string;
  type: string;
}): Promise<void> {
  if (!vapidConfigured) return;

  const [subs] = await pool.query<RowDataPacket[]>(
    'SELECT id, endpoint, p256dh, auth, hide_preview FROM push_subscriptions WHERE member_id = ?',
    [params.recipientId]
  );

  if (subs.length === 0) return;

  const previewText = summarizePushBody(params.body, params.type);
  const tag = params.messageId ? `duo-msg-${params.messageId}` : `duo-${params.roomSlug}`;

  const result = await dispatchToSubscriptions(
    subs,
    (hidePreview) =>
      JSON.stringify({
        title: hidePreview ? params.roomName : params.senderName,
        body: hidePreview ? 'New message 💌' : previewText,
        url: `/r/${params.roomSlug}`,
        tag,
        renotify: true,
        vibrate: [120, 60, 120],
      }),
    { ttl: 86400, urgency: 'high' }
  );

  if (result.sent > 0 || result.failed > 0) {
    console.log(
      `[push] msg room=${params.roomSlug} recipient=${params.recipientId} sent=${result.sent} failed=${result.failed}`
    );
  }
}

export async function sendTestPushToMember(params: {
  memberId: number;
  roomSlug: string;
  roomName: string;
}): Promise<{ sent: number; failed: number }> {
  if (!vapidConfigured) {
    return { sent: 0, failed: 0 };
  }
  const [subs] = await pool.query<RowDataPacket[]>(
    'SELECT id, endpoint, p256dh, auth, hide_preview FROM push_subscriptions WHERE member_id = ?',
    [params.memberId]
  );
  if (subs.length === 0) {
    return { sent: 0, failed: 0 };
  }
  return dispatchToSubscriptions(subs, (hidePreview) =>
    JSON.stringify({
      title: params.roomName,
      body: hidePreview ? 'New message 💌' : 'Notifications are working! 💌',
      url: `/r/${params.roomSlug}`,
      tag: `duo-test-${params.roomSlug}`,
      vibrate: [120, 60, 120],
    })
  );
}

export async function sendRingPushToMember(params: {
  roomSlug: string;
  roomName: string;
  senderName: string;
  recipientId: number;
}): Promise<{ sent: number; failed: number }> {
  if (!vapidConfigured) {
    return { sent: 0, failed: 0 };
  }
  const [subs] = await pool.query<RowDataPacket[]>(
    'SELECT id, endpoint, p256dh, auth, hide_preview FROM push_subscriptions WHERE member_id = ?',
    [params.recipientId]
  );
  if (subs.length === 0) {
    return { sent: 0, failed: 0 };
  }
  return dispatchToSubscriptions(
    subs,
    (hidePreview) =>
      JSON.stringify({
        title: hidePreview ? params.roomName : `${params.senderName} rang you`,
        body: hidePreview ? 'Someone rang you 🔔' : 'Come check your Duo chat 💌',
        url: `/r/${params.roomSlug}?ring=1`,
        tag: `duo-ring-${params.roomSlug}`,
        requireInteraction: true,
        renotify: true,
        vibrate: [500, 200, 500, 200, 500, 200, 500],
      }),
    { ttl: 120, urgency: 'high' }
  );
}
