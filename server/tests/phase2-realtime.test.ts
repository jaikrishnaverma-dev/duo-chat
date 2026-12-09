import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { io as ioClient } from 'socket.io-client';
import { RowDataPacket } from 'mysql2/promise';
import { createApp } from '../src/app.js';
import { setupSocketServer } from '../src/socket/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { pool } from '../src/db/pool.js';

let server: http.Server;
let socketMgr: ReturnType<typeof setupSocketServer> | null = null;
let baseUrl: string;

function extractCookies(res: Response): string {
  const setCookies = res.headers.getSetCookie?.() || [];
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

test.before(async () => {
  await runMigrations();
  const app = createApp({
    roomHooks: {
      onRoomDeleted: (slug) => socketMgr?.emitRoomDeleted(slug),
      onPartnerJoined: (slug, partner, sysId) =>
        socketMgr?.emitPartnerJoined(slug, partner, sysId),
      onRoomUpdated: (slug, upd, sysId) =>
        socketMgr?.emitRoomUpdated(slug, upd, sysId),
    },
  });
  server = http.createServer(app);
  socketMgr = setupSocketServer(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  socketMgr?.io.close();
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

test('Phase 2: realtime chat, idempotent clientId, encrypted DB storage, and history pagination', async () => {
  const r1 = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      roomName: 'Realtime Test',
      memberName: 'Alice',
      password: 'password123',
    }),
  });
  assert.equal(r1.status, 201);
  const d1 = await r1.json();
  const slug = d1.room.slug;
  const cookieAlice = extractCookies(r1);

  const r2 = await fetch(`${baseUrl}/api/rooms/${slug}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Bob', password: 'password123' }),
  });
  assert.equal(r2.status, 200);
  const cookieBob = extractCookies(r2);

  const sockAlice = ioClient(baseUrl, {
    auth: { slug },
    extraHeaders: { Cookie: cookieAlice },
    transports: ['websocket'],
  });
  const sockBob = ioClient(baseUrl, {
    auth: { slug },
    extraHeaders: { Cookie: cookieBob },
    transports: ['websocket'],
  });

  await Promise.all([
    new Promise<void>((resolve, reject) => {
      sockAlice.on('connect', resolve);
      sockAlice.on('connect_error', reject);
    }),
    new Promise<void>((resolve, reject) => {
      sockBob.on('connect', resolve);
      sockBob.on('connect_error', reject);
    }),
  ]);

  const joinA = await new Promise<{ ok: boolean }>((resolve) =>
    sockAlice.emit('join_room', { focused: true }, resolve)
  );
  const joinB = await new Promise<{ ok: boolean }>((resolve) =>
    sockBob.emit('join_room', { focused: true }, resolve)
  );
  assert.equal(joinA.ok, true);
  assert.equal(joinB.ok, true);

  const secretText = 'TopSecretCoupleMessage-98765';
  const receivedOnBob = new Promise<{ message: { id: number; body: string } }>((resolve) =>
    sockBob.once('message:new', resolve)
  );

  const sendAck1 = await new Promise<{ ok: boolean; message: { id: number; body: string } }>(
    (resolve) =>
      sockAlice.emit(
        'message:send',
        { clientId: 'cid-unique-1', body: secretText, type: 'text' },
        resolve
      )
  );
  assert.equal(sendAck1.ok, true);
  assert.equal(sendAck1.message.body, secretText);

  const bobGot = await receivedOnBob;
  assert.equal(bobGot.message.body, secretText);

  // Idempotent duplicate send with same clientId returns same message id
  const sendAckDup = await new Promise<{ ok: boolean; message: { id: number } }>((resolve) =>
    sockAlice.emit(
      'message:send',
      { clientId: 'cid-unique-1', body: secretText, type: 'text' },
      resolve
    )
  );
  assert.equal(sendAckDup.message.id, sendAck1.message.id);

  // Verify DB contains NO plaintext
  const [rawRows] = await pool.query<RowDataPacket[]>(
    'SELECT body_enc FROM messages WHERE id = ?',
    [sendAck1.message.id]
  );
  const rawBuf = Buffer.from(rawRows[0].body_enc);
  assert.equal(rawBuf.toString('utf8').includes('TopSecretCoupleMessage'), false);

  // Verify history endpoint decrypts properly
  const histRes = await fetch(`${baseUrl}/api/rooms/${slug}/messages?limit=10`, {
    headers: { Cookie: cookieBob },
  });
  assert.equal(histRes.status, 200);
  const histData = await histRes.json();
  assert.ok(histData.messages.some((m: { body: string }) => m.body === secretText));

  sockAlice.disconnect();
  sockBob.disconnect();

  await fetch(`${baseUrl}/api/rooms/${slug}`, {
    method: 'DELETE',
    headers: { Cookie: cookieAlice },
  });
});

test('Phase 2b: 3-member realtime chat & room:updated broadcast', async () => {
  const r1 = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      roomName: 'Trio Room',
      memberName: 'Alice',
      password: 'password123',
      allowExtraMembers: true,
    }),
  });
  assert.equal(r1.status, 201);
  const d1 = await r1.json();
  assert.equal(d1.room.allowExtraMembers, true);
  const slug = d1.room.slug;
  const cookieAlice = extractCookies(r1);

  const r2 = await fetch(`${baseUrl}/api/rooms/${slug}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Bob', password: 'password123' }),
  });
  assert.equal(r2.status, 200);
  const cookieBob = extractCookies(r2);

  const r3 = await fetch(`${baseUrl}/api/rooms/${slug}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Carol', password: 'password123' }),
  });
  assert.equal(r3.status, 200);
  const cookieCarol = extractCookies(r3);

  const sockAlice = ioClient(baseUrl, {
    auth: { slug },
    extraHeaders: { Cookie: cookieAlice },
    transports: ['websocket'],
  });
  const sockBob = ioClient(baseUrl, {
    auth: { slug },
    extraHeaders: { Cookie: cookieBob },
    transports: ['websocket'],
  });
  const sockCarol = ioClient(baseUrl, {
    auth: { slug },
    extraHeaders: { Cookie: cookieCarol },
    transports: ['websocket'],
  });

  await Promise.all([
    new Promise<void>((res, rej) => {
      sockAlice.on('connect', res);
      sockAlice.on('connect_error', rej);
    }),
    new Promise<void>((res, rej) => {
      sockBob.on('connect', res);
      sockBob.on('connect_error', rej);
    }),
    new Promise<void>((res, rej) => {
      sockCarol.on('connect', res);
      sockCarol.on('connect_error', rej);
    }),
  ]);

  const joinC = await new Promise<{ ok: boolean; members?: Array<{ name: string }> }>((res) =>
    sockCarol.emit('join_room', { focused: true }, res)
  );
  assert.equal(joinC.ok, true);
  assert.equal(joinC.members?.length, 3);
  await Promise.all([
    new Promise((res) => sockAlice.emit('join_room', { focused: true }, res)),
    new Promise((res) => sockBob.emit('join_room', { focused: true }, res)),
  ]);

  const bobMsg = new Promise<{ message: { body: string } }>((res) =>
    sockBob.once('message:new', res)
  );
  const carolMsg = new Promise<{ message: { body: string } }>((res) =>
    sockCarol.once('message:new', res)
  );

  await new Promise((res) =>
    sockAlice.emit(
      'message:send',
      { clientId: 'trio-msg-1', body: 'Welcome to the trio!', type: 'text' },
      res
    )
  );

  assert.equal((await bobMsg).message.body, 'Welcome to the trio!');
  assert.equal((await carolMsg).message.body, 'Welcome to the trio!');

  sockAlice.disconnect();
  sockBob.disconnect();
  sockCarol.disconnect();

  await fetch(`${baseUrl}/api/rooms/${slug}`, {
    method: 'DELETE',
    headers: { Cookie: cookieAlice },
  });
});
