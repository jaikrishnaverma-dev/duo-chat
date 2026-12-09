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

test('Phase 1: create room, 2-member lock, 5-attempt lockout, and room delete', async () => {
  // 1. Create room (member 1)
  const createRes = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      roomName: 'Test Sanctuary',
      memberName: 'Alice',
      password: 'secret-password',
    }),
  });
  assert.equal(createRes.status, 201);
  const createData = await createRes.json();
  assert.equal(createData.room.slug.length, 12);
  assert.equal(createData.room.memberCount, 1);
  const member1Cookie = extractCookies(createRes);
  assert.ok(member1Cookie.includes(`duo_r_${createData.room.slug}=`));

  const slug = createData.room.slug;

  // 2. Partner wrong password 5 times -> 6th attempt returns 429
  for (let i = 0; i < 5; i++) {
    const badRes = await fetch(`${baseUrl}/api/rooms/${slug}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.55' },
      body: JSON.stringify({ memberName: 'Bob', password: 'wrong' }),
    });
    assert.equal(badRes.status, 401);
  }
  const lockedRes = await fetch(`${baseUrl}/api/rooms/${slug}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.55' },
    body: JSON.stringify({ memberName: 'Bob', password: 'secret-password' }),
  });
  assert.equal(lockedRes.status, 429);

  // 3. Partner joins with correct password (different IP or fresh test room)
  const createRes2 = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      roomName: 'Lock Test',
      memberName: 'Alice',
      password: 'correct-horse-battery',
    }),
  });
  assert.equal(createRes2.status, 201);
  const slug2 = (await createRes2.json()).room.slug;
  const aliceCookie = extractCookies(createRes2);

  const joinRes = await fetch(`${baseUrl}/api/rooms/${slug2}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Bob', password: 'correct-horse-battery' }),
  });
  assert.equal(joinRes.status, 200);
  const joinData = await joinRes.json();
  assert.equal(joinData.room.isFull, true);

  // 4. Third device attempts to join -> blocked with 403
  const thirdRes = await fetch(`${baseUrl}/api/rooms/${slug2}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Eve', password: 'correct-horse-battery' }),
  });
  assert.equal(thirdRes.status, 403);

  // 4b. Authenticated member verifies room password for app lock screen
  const badVerify = await fetch(`${baseUrl}/api/rooms/${slug2}/verify-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
    body: JSON.stringify({ password: 'wrong-password' }),
  });
  assert.equal(badVerify.status, 401);

  const okVerify = await fetch(`${baseUrl}/api/rooms/${slug2}/verify-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
    body: JSON.stringify({ password: 'correct-horse-battery' }),
  });
  assert.equal(okVerify.status, 200);

  // 4c. Listing all rooms user is involved in via multi-room cookies
  const listRes = await fetch(`${baseUrl}/api/rooms`, {
    headers: { Cookie: `${member1Cookie}; ${aliceCookie}` },
  });
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.rooms.length, 2);

  // 5. Cleanup both rooms via DELETE
  const del1 = await fetch(`${baseUrl}/api/rooms/${slug}`, {
    method: 'DELETE',
    headers: { Cookie: member1Cookie },
  });
  assert.equal(del1.status, 200);

  const del2 = await fetch(`${baseUrl}/api/rooms/${slug2}`, {
    method: 'DELETE',
    headers: { Cookie: aliceCookie },
  });
  assert.equal(del2.status, 200);

  const afterDel = await fetch(`${baseUrl}/api/rooms/${slug2}`);
  assert.equal(afterDel.status, 404);
});

test('Phase 1b: creator opt-in allows extra members and locks cleanly without kicking existing ones', async () => {
  // 1. Default 2-person room created by Alice
  const createRes = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      roomName: 'Flexible Room',
      memberName: 'Alice',
      password: 'group-secret-password',
    }),
  });
  assert.equal(createRes.status, 201);
  const createData = await createRes.json();
  assert.equal(createData.room.maxMembers, 2);
  assert.equal(createData.room.allowExtraMembers, false);
  const slug = createData.room.slug;
  const aliceCookie = extractCookies(createRes);

  // 2. Bob joins (now 2/2, full)
  const bobJoin = await fetch(`${baseUrl}/api/rooms/${slug}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Bob', password: 'group-secret-password' }),
  });
  assert.equal(bobJoin.status, 200);
  const bobCookie = extractCookies(bobJoin);

  // 3. Carol blocked initially
  const carolBlocked = await fetch(`${baseUrl}/api/rooms/${slug}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Carol', password: 'group-secret-password' }),
  });
  assert.equal(carolBlocked.status, 403);

  // 4. Non-creator (Bob) cannot open room for extra members
  const nonCreatorToggle = await fetch(`${baseUrl}/api/rooms/${slug}/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: bobCookie },
    body: JSON.stringify({ allowExtraMembers: true }),
  });
  assert.equal(nonCreatorToggle.status, 403);

  // 5. Creator (Alice) enables extra members
  const creatorOpen = await fetch(`${baseUrl}/api/rooms/${slug}/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
    body: JSON.stringify({ allowExtraMembers: true }),
  });
  assert.equal(creatorOpen.status, 200);
  const openData = await creatorOpen.json();
  assert.equal(openData.allowExtraMembers, true);
  assert.equal(openData.isFull, false);
  assert.ok(openData.maxMembers > 2);

  // 6. Carol can now join via shared link & password
  const carolJoin = await fetch(`${baseUrl}/api/rooms/${slug}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Carol', password: 'group-secret-password' }),
  });
  assert.equal(carolJoin.status, 200);
  const carolData = await carolJoin.json();
  assert.equal(carolData.room.memberCount, 3);
  assert.equal(carolData.room.isFull, false);

  // 7. Alice info includes all 3 members + isCreator
  const infoRes = await fetch(`${baseUrl}/api/rooms/${slug}`, {
    headers: { Cookie: aliceCookie },
  });
  assert.equal(infoRes.status, 200);
  const infoData = await infoRes.json();
  assert.equal(infoData.room.isCreator, true);
  assert.equal(infoData.members.length, 3);

  // 8. Creator locks room to new members; Dave is blocked, existing 3 stay
  const creatorLock = await fetch(`${baseUrl}/api/rooms/${slug}/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
    body: JSON.stringify({ allowExtraMembers: false }),
  });
  assert.equal(creatorLock.status, 200);
  const lockData = await creatorLock.json();
  assert.equal(lockData.allowExtraMembers, false);
  assert.equal(lockData.maxMembers, 3);
  assert.equal(lockData.isFull, true);

  const daveBlocked = await fetch(`${baseUrl}/api/rooms/${slug}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Dave', password: 'group-secret-password' }),
  });
  assert.equal(daveBlocked.status, 403);

  await fetch(`${baseUrl}/api/rooms/${slug}`, {
    method: 'DELETE',
    headers: { Cookie: aliceCookie },
  });
});
