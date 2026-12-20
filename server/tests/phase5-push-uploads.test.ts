import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { RowDataPacket } from 'mysql2/promise';
import sharp from 'sharp';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { pool } from '../src/db/pool.js';

let server: http.Server;
let baseUrl: string;
const unfocusedCalls: Array<{ roomId: number; memberId: number }> = [];

function extractCookies(res: Response): string {
  const setCookies = res.headers.getSetCookie?.() || [];
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

test.before(async () => {
  await runMigrations();
  const app = createApp({
    pushHooks: {
      onMemberUnfocused: (roomId, memberId) => {
        unfocusedCalls.push({ roomId, memberId });
      },
    },
  });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

test('Phase 5: push subscription CRUD, media upload + thumbnail + auth gating + room cleanup', async () => {
  const r1 = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomName: 'Phase 5', memberName: 'Alice', password: 'password123' }),
  });
  const slug = (await r1.json()).room.slug;
  const cookie = extractCookies(r1);

  // 1. Push subscribe + preference update + unsubscribe
  const vapidRes = await fetch(`${baseUrl}/api/push/vapid-public-key`);
  assert.equal(vapidRes.status, 200);

  const subRes = await fetch(`${baseUrl}/api/push/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      roomSlug: slug,
      hidePreview: true,
      subscription: {
        endpoint: 'https://push.example.com/sub-123',
        keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7Dk', auth: 'tBHItJI5svbpez7KI4CCXg' },
      },
    }),
  });
  assert.equal(subRes.status, 201);

  const prefRes = await fetch(`${baseUrl}/api/push/preferences`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ roomSlug: slug, hidePreview: false }),
  });
  assert.equal(prefRes.status, 200);

  // 2. Upload PNG -> creates image + webp thumbnail
  const pngBuf = await sharp({
    create: { width: 100, height: 80, channels: 3, background: { r: 224, g: 109, b: 83 } },
  })
    .png()
    .toBuffer();

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(pngBuf)], { type: 'image/png' }), 'test.png');

  const upRes = await fetch(`${baseUrl}/api/rooms/${slug}/upload`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: form,
  });
  assert.equal(upRes.status, 201);
  const upData = await upRes.json();
  assert.equal(upData.mediaType, 'image');
  assert.ok(upData.url);
  assert.ok(upData.thumbUrl);

  // Unauthenticated access to media must fail with 401
  const unauthMedia = await fetch(`${baseUrl}${upData.url}`);
  assert.equal(unauthMedia.status, 401);

  // Authenticated member can fetch media and thumbnail
  const authMedia = await fetch(`${baseUrl}${upData.url}`, { headers: { Cookie: cookie } });
  assert.equal(authMedia.status, 200);
  assert.equal(authMedia.headers.get('x-content-type-options'), 'nosniff');

  const authThumb = await fetch(`${baseUrl}${upData.thumbUrl}`, { headers: { Cookie: cookie } });
  assert.equal(authThumb.status, 200);

  // Unsupported MIME type rejected
  const badForm = new FormData();
  badForm.append('file', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 'evil.html');
  const badUp = await fetch(`${baseUrl}/api/rooms/${slug}/upload`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: badForm,
  });
  assert.equal(badUp.status, 415);

  // Room deletion removes media
  const delRes = await fetch(`${baseUrl}/api/rooms/${slug}`, {
    method: 'DELETE',
    headers: { Cookie: cookie },
  });
  assert.equal(delRes.status, 200);

  const afterDel = await fetch(`${baseUrl}${upData.url}`, { headers: { Cookie: cookie } });
  assert.equal(afterDel.status, 401);
});

test('Phase 5b: same device endpoint can subscribe to multiple rooms and unfocus hook triggers', async () => {
  const sharedEndpoint = `https://fcm.googleapis.com/fcm/send/shared-device-${Date.now()}`;
  const subKeys = {
    p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7Dk',
    auth: 'tBHItJI5svbpez7KI4CCXg',
  };

  const r1 = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomName: 'Room One', memberName: 'Jai', password: 'password123' }),
  });
  const d1 = await r1.json();
  const slug1 = d1.room.slug;
  const cookie1 = extractCookies(r1);

  const r2 = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomName: 'Room Two', memberName: 'Jai', password: 'password123' }),
  });
  const d2 = await r2.json();
  const slug2 = d2.room.slug;
  const cookie2 = extractCookies(r2);

  // Subscribe both rooms with the same device endpoint
  const s1 = await fetch(`${baseUrl}/api/push/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({
      roomSlug: slug1,
      hidePreview: false,
      subscription: { endpoint: sharedEndpoint, keys: subKeys },
    }),
  });
  assert.equal(s1.status, 201);

  const s2 = await fetch(`${baseUrl}/api/push/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
    body: JSON.stringify({
      roomSlug: slug2,
      hidePreview: true,
      subscription: { endpoint: sharedEndpoint, keys: subKeys },
    }),
  });
  assert.equal(s2.status, 201);

  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT member_id FROM push_subscriptions WHERE endpoint = ? ORDER BY member_id ASC',
    [sharedEndpoint]
  );
  assert.equal(rows.length, 2);

  // Unsubscribing room 1 keeps room 2 intact
  const delSub1 = await fetch(`${baseUrl}/api/push/subscribe`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({ roomSlug: slug1, endpoint: sharedEndpoint }),
  });
  assert.equal(delSub1.status, 200);

  const [rowsAfter] = await pool.query<RowDataPacket[]>(
    'SELECT member_id FROM push_subscriptions WHERE endpoint = ?',
    [sharedEndpoint]
  );
  assert.equal(rowsAfter.length, 1);
  assert.equal(Number(rowsAfter[0].member_id), d2.member.id);

  // Unfocus endpoint invokes onMemberUnfocused hook immediately
  unfocusedCalls.length = 0;
  const unfocusRes = await fetch(`${baseUrl}/api/push/unfocus`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
    body: JSON.stringify({ roomSlug: slug2 }),
  });
  assert.equal(unfocusRes.status, 200);
  assert.deepEqual(unfocusedCalls, [{ roomId: d2.room.id, memberId: d2.member.id }]);

  await fetch(`${baseUrl}/api/rooms/${slug1}`, { method: 'DELETE', headers: { Cookie: cookie1 } });
  await fetch(`${baseUrl}/api/rooms/${slug2}`, { method: 'DELETE', headers: { Cookie: cookie2 } });
});
