import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { pool } from '../src/db/pool.js';

let server: http.Server;
let baseUrl: string;

function extractCookies(res: Response): string {
  const setCookies = res.headers.getSetCookie?.() || [];
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

test.before(async () => {
  await runMigrations();
  const app = createApp();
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

test('Phase 6: security headers, CORS denial, malformed JSON, path traversal guard', async () => {
  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(health.headers.get('content-security-policy'));
  assert.equal(health.headers.get('x-powered-by'), null);

  // Disallowed CORS origin -> 403
  const corsRes = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://evil.example.com' },
  });
  assert.equal(corsRes.status, 403);

  // Malformed JSON -> 400
  const badJson = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not-valid-json',
  });
  assert.equal(badJson.status, 400);

  // Create room + path traversal check on media route
  const r1 = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomName: 'Hardening', memberName: 'Alice', password: 'password123' }),
  });
  const slug = (await r1.json()).room.slug;
  const cookie = extractCookies(r1);

  const travRes = await fetch(`${baseUrl}/api/rooms/${slug}/media/..%2F..%2Fpackage.json`, {
    headers: { Cookie: cookie },
  });
  assert.equal(travRes.status, 400);

  await fetch(`${baseUrl}/api/rooms/${slug}`, {
    method: 'DELETE',
    headers: { Cookie: cookie },
  });
});
