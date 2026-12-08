import path from 'node:path';
import { fileURLToPath } from 'node:url';
import argon2 from 'argon2';
import { nanoid } from 'nanoid';
import { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool, withTransaction } from './pool.js';
import { encryptMessageBody, generateDeviceToken, hashToken } from '../utils/crypto.js';
import { runMigrations } from './migrate.js';

export async function seedDatabase(): Promise<void> {
  await runMigrations();

  const demoSlug = 'demo-duo-room';
  const [existing] = await pool.query<RowDataPacket[]>(
    'SELECT id FROM rooms WHERE slug = ? LIMIT 1',
    [demoSlug]
  );

  if (existing.length > 0) {
    console.log(`[seed] Demo room "${demoSlug}" already exists; skipping.`);
    return;
  }

  const passwordHash = await argon2.hash('duo-love-123', {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });

  await withTransaction(async (conn) => {
    const [roomRes] = await conn.query<ResultSetHeader>(
      'INSERT INTO rooms (slug, name, password_hash) VALUES (?, ?, ?)',
      [demoSlug, 'Just Us', passwordHash]
    );
    const roomId = roomRes.insertId;

    const [m1] = await conn.query<ResultSetHeader>(
      'INSERT INTO members (room_id, name, device_token_hash, last_seen_at) VALUES (?, ?, ?, NOW(3))',
      [roomId, 'Alex', hashToken(generateDeviceToken())]
    );
    const [m2] = await conn.query<ResultSetHeader>(
      'INSERT INTO members (room_id, name, device_token_hash, last_seen_at) VALUES (?, ?, ?, NOW(3))',
      [roomId, 'Sam', hashToken(generateDeviceToken())]
    );

    const sampleMessages: Array<{ memberId: number; text: string }> = [
      { memberId: m1.insertId, text: 'Hey! Made our private room here.' },
      { memberId: m2.insertId, text: 'Love this! Cozy and just the two of us.' },
    ];

    for (const msg of sampleMessages) {
      const enc = encryptMessageBody(msg.text);
      await conn.query(
        `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
         VALUES (?, ?, ?, ?, ?, ?, 'text')`,
        [roomId, msg.memberId, `seed-${nanoid(10)}`, enc.bodyEnc, enc.iv, enc.tag]
      );
    }
  });

  console.log(`[seed] Seeded demo room "${demoSlug}" (password: duo-love-123)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  seedDatabase()
    .then(async () => {
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('[seed] failed:', err);
      await pool.end();
      process.exit(1);
    });
}
