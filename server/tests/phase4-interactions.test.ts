import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { io as ioClient } from 'socket.io-client';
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

test('Phase 4: reply, edit, delete, reactions, typing, presence, and read receipts', async () => {
  const r1 = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomName: 'Phase 4', memberName: 'Alice', password: 'password123' }),
  });
  const slug = (await r1.json()).room.slug;
  const cookieAlice = extractCookies(r1);

  const r2 = await fetch(`${baseUrl}/api/rooms/${slug}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Bob', password: 'password123' }),
  });
  const cookieBob = extractCookies(r2);

  const sockA = ioClient(baseUrl, { auth: { slug }, extraHeaders: { Cookie: cookieAlice }, transports: ['websocket'] });
  const sockB = ioClient(baseUrl, { auth: { slug }, extraHeaders: { Cookie: cookieBob }, transports: ['websocket'] });

  await Promise.all([
    new Promise<void>((resolve) => sockA.on('connect', resolve)),
    new Promise<void>((resolve) => sockB.on('connect', resolve)),
  ]);

  await new Promise((r) => sockA.emit('join_room', { focused: true }, r));
  await new Promise((r) => sockB.emit('join_room', { focused: true }, r));

  // Send message from Alice
  const msg1Ack = await new Promise<{ ok: boolean; message: { id: number; body: string } }>((r) =>
    sockA.emit('message:send', { clientId: 'p4-msg-1', body: 'Hello love', type: 'text' }, r)
  );
  assert.equal(msg1Ack.ok, true);
  const msg1Id = msg1Ack.message.id;

  // Bob replies to msg1
  const replyAck = await new Promise<{
    ok: boolean;
    message: { id: number; replyTo: number; replyPreview: { body: string } };
  }>((r) =>
    sockB.emit(
      'message:send',
      { clientId: 'p4-msg-2', body: 'Hey you!', type: 'text', replyTo: msg1Id },
      r
    )
  );
  assert.equal(replyAck.ok, true);
  assert.equal(replyAck.message.replyTo, msg1Id);
  assert.equal(replyAck.message.replyPreview.body, 'Hello love');

  // Bob toggles ❤️ reaction on msg1 (add then remove)
  const reactAdd = await new Promise<{ ok: boolean; reactions: Array<{ emoji: string }> }>((r) =>
    sockB.emit('reaction:toggle', { messageId: msg1Id, emoji: '❤️' }, r)
  );
  assert.equal(reactAdd.reactions.length, 1);
  assert.equal(reactAdd.reactions[0].emoji, '❤️');

  const reactDel = await new Promise<{ ok: boolean; reactions: Array<{ emoji: string }> }>((r) =>
    sockB.emit('reaction:toggle', { messageId: msg1Id, emoji: '❤️' }, r)
  );
  assert.equal(reactDel.reactions.length, 0);

  // Alice edits msg1; Bob cannot edit Alice's msg1
  const badEdit = await new Promise<{ ok: boolean }>((r) =>
    sockB.emit('message:edit', { messageId: msg1Id, body: 'Hacked' }, r)
  );
  assert.equal(badEdit.ok, false);

  const goodEdit = await new Promise<{ ok: boolean; message: { body: string; editedAt: string } }>((r) =>
    sockA.emit('message:edit', { messageId: msg1Id, body: 'Hello darling' }, r)
  );
  assert.equal(goodEdit.ok, true);
  assert.equal(goodEdit.message.body, 'Hello darling');
  assert.ok(goodEdit.message.editedAt);

  // Typing indicator
  const typingSeen = new Promise<{ typing: boolean }>((resolve) =>
    sockB.once('typing:update', resolve)
  );
  await new Promise((r) => sockA.emit('typing:start', r));
  assert.equal((await typingSeen).typing, true);
  await new Promise((r) => sockA.emit('typing:stop', r));

  // Read receipt from Bob to Alice
  const readReceiptOnAlice = new Promise<{ readAt?: string; messageIds: number[] }>((resolve) =>
    sockA.once('receipt:updated', resolve)
  );
  const readAck = await new Promise<{ ok: boolean }>((r) =>
    sockB.emit('receipt:read', { upToMessageId: msg1Id }, r)
  );
  assert.equal(readAck.ok, true);
  const receiptEvent = await readReceiptOnAlice;
  assert.ok(receiptEvent.readAt);
  assert.ok(receiptEvent.messageIds.includes(msg1Id));

  // Delete message
  const delAck = await new Promise<{ ok: boolean; deletedAt: string }>((r) =>
    sockA.emit('message:delete', { messageId: msg1Id }, r)
  );
  assert.equal(delAck.ok, true);
  assert.ok(delAck.deletedAt);

  // Ring partner event + ring history message + cooldown enforcement
  const ringReceived = new Promise<{ fromName: string }>((resolve) =>
    sockB.once('ring:incoming', resolve)
  );
  const ringSysMsgOnBob = new Promise<{ message: { type: string; body: string } }>((resolve) =>
    sockB.once('message:new', resolve)
  );
  const ringAck = await new Promise<{
    ok: boolean;
    online?: boolean;
    message?: { type: string; body: string };
  }>((r) => sockA.emit('ring:partner', r));
  assert.equal(ringAck.ok, true);
  assert.equal(ringAck.online, true);
  assert.equal(ringAck.message?.type, 'system');
  assert.equal(ringAck.message?.body, 'Alice rang Bob');
  assert.equal((await ringReceived).fromName, 'Alice');
  assert.equal((await ringSysMsgOnBob).message.body, 'Alice rang Bob');

  const ringCooldownAck = await new Promise<{ ok: boolean; error?: string }>((r) =>
    sockA.emit('ring:partner', r)
  );
  assert.equal(ringCooldownAck.ok, false);

  // Bob taps "I'm here" -> Alice receives ring:acknowledged and "Bob is here" system message
  const aliceAckNotif = new Promise<{ byName: string; status?: string }>((resolve) =>
    sockA.once('ring:acknowledged', resolve)
  );
  const ackRes = await new Promise<{ ok: boolean; message?: { body: string } }>((r) =>
    sockB.emit('ring:ack', { status: 'here' }, r)
  );
  assert.equal(ackRes.ok, true);
  assert.equal(ackRes.message?.body, 'Bob is here');
  assert.equal((await aliceAckNotif).byName, 'Bob');

  // Bob taps "Decline" -> Alice receives status 'declined' and "Bob declined the ring" system message
  const aliceDecNotif = new Promise<{ byName: string; status?: string }>((resolve) =>
    sockA.once('ring:acknowledged', resolve)
  );
  const decRes = await new Promise<{ ok: boolean; message?: { body: string } }>((r) =>
    sockB.emit('ring:ack', { status: 'declined' }, r)
  );
  assert.equal(decRes.ok, true);
  assert.equal(decRes.message?.body, 'Bob declined the ring');
  assert.equal((await aliceDecNotif).status, 'declined');

  sockA.disconnect();
  sockB.disconnect();
  await fetch(`${baseUrl}/api/rooms/${slug}`, { method: 'DELETE', headers: { Cookie: cookieAlice } });
});
