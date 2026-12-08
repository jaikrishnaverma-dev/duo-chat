import { Router, Request, Response } from 'express';
import argon2 from 'argon2';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pool, withTransaction } from '../db/pool.js';
import { config } from '../config/env.js';
import {
  encryptMessageBody,
  generateDeviceToken,
  hashToken,
} from '../utils/crypto.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import {
  AuthenticatedRequest,
  clearSessionCookies,
  extractTokenFromCookies,
  requireRoomAuth,
  resolveVerifiedMember,
  setSessionCookies,
} from '../middleware/auth.js';
import { createRoomLimiter, joinRoomLimiter } from '../middleware/rateLimit.js';

const createRoomSchema = z.object({
  roomName: z.string().trim().min(1, 'Room name is required').max(80),
  memberName: z.string().trim().min(1, 'Your name is required').max(40),
  password: z.string().min(4, 'Password must be at least 4 characters').max(128),
});

const joinRoomSchema = z.object({
  memberName: z.string().trim().min(1, 'Your name is required').max(40),
  password: z.string().min(1, 'Password is required').max(128),
});

const slugParamSchema = z.string().regex(/^[A-Za-z0-9_-]{8,32}$/);

export interface RoomsRouterHooks {
  onRoomDeleted?: (slug: string) => void;
  onPartnerJoined?: (
    slug: string,
    partner: { id: number; name: string },
    systemMessageId?: number
  ) => void | Promise<void>;
}

export function createRoomsRouter(hooks: RoomsRouterHooks = {}): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (req: Request, res: Response) => {
      const cookies = (req.cookies || {}) as Record<string, string | undefined>;
      const candidates: Array<{ slug?: string; token: string }> = [];

      for (const [key, val] of Object.entries(cookies)) {
        if (!val) continue;
        const match = key.match(/^duo_r_([A-Za-z0-9_-]{8,32})$/);
        if (match) {
          candidates.push({ slug: match[1], token: val });
        }
      }
      if (cookies.duo_session) {
        candidates.push({ token: cookies.duo_session });
      }

      const seenRoomIds = new Set<number>();
      const rooms: Array<{
        id: number;
        slug: string;
        name: string;
        memberId: number;
        memberName: string;
        partnerName: string | null;
        memberCount: number;
        lastActivityAt: string;
      }> = [];

      for (const cand of candidates) {
        const verified = await resolveVerifiedMember(cand.token, cand.slug);
        if (!verified) continue;
        if (seenRoomIds.has(verified.roomId)) continue;
        seenRoomIds.add(verified.roomId);

        const [memberRows] = await pool.query<RowDataPacket[]>(
          'SELECT id, name FROM members WHERE room_id = ? ORDER BY id ASC',
          [verified.roomId]
        );
        const partner = memberRows.find((m) => Number(m.id) !== verified.memberId) || null;

        const [lastRows] = await pool.query<RowDataPacket[]>(
          `SELECT COALESCE(MAX(m.created_at), r.created_at) AS lastAt
           FROM rooms r
           LEFT JOIN messages m ON m.room_id = r.id
           WHERE r.id = ?
           GROUP BY r.id, r.created_at`,
          [verified.roomId]
        );

        const lastAt = lastRows[0]?.lastAt
          ? new Date(lastRows[0].lastAt).toISOString()
          : new Date().toISOString();

        rooms.push({
          id: verified.roomId,
          slug: verified.roomSlug,
          name: verified.roomName,
          memberId: verified.memberId,
          memberName: verified.memberName,
          partnerName: partner ? String(partner.name) : null,
          memberCount: memberRows.length,
          lastActivityAt: lastAt,
        });
      }

      rooms.sort(
        (a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime()
      );

      res.json({ rooms });
    })
  );

  router.post('/', createRoomLimiter, asyncHandler(async (req: Request, res: Response) => {
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input' });
      return;
    }

    const { roomName, memberName, password } = parsed.data;
    const slug = nanoid(12);
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });

    const deviceToken = generateDeviceToken();
    const deviceTokenHash = hashToken(deviceToken);

    const { roomId, memberId } = await withTransaction(async (conn) => {
      const [roomRes] = await conn.query<ResultSetHeader>(
        'INSERT INTO rooms (slug, name, password_hash) VALUES (?, ?, ?)',
        [slug, roomName, passwordHash]
      );
      const createdRoomId = roomRes.insertId;

      const [memberRes] = await conn.query<ResultSetHeader>(
        'INSERT INTO members (room_id, name, device_token_hash, last_seen_at) VALUES (?, ?, ?, NOW(3))',
        [createdRoomId, memberName, deviceTokenHash]
      );
      const createdMemberId = memberRes.insertId;

      const sysBody = encryptMessageBody(`${memberName} created "${roomName}"`);
      await conn.query(
        `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
         VALUES (?, ?, ?, ?, ?, ?, 'system')`,
        [
          createdRoomId,
          createdMemberId,
          `sys-create-${nanoid(10)}`,
          sysBody.bodyEnc,
          sysBody.iv,
          sysBody.tag,
        ]
      );

      return { roomId: createdRoomId, memberId: createdMemberId };
    });

    setSessionCookies(res, {
      memberId,
      roomId,
      roomSlug: slug,
      deviceTokenHash,
    });

    res.status(201).json({
      room: {
        id: roomId,
        slug,
        name: roomName,
        memberCount: 1,
        isFull: false,
      },
      member: {
        id: memberId,
        name: memberName,
      },
      shareUrl: `${config.APP_URL.replace(/\/$/, '')}/r/${slug}`,
    });
  }));

  router.get('/:slug', asyncHandler(async (req: Request, res: Response) => {
    const slugCheck = slugParamSchema.safeParse(req.params.slug);
    if (!slugCheck.success) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    const slug = slugCheck.data;

    const [roomRows] = await pool.query<RowDataPacket[]>(
      `SELECT r.id, r.slug, r.name, r.created_at,
              (SELECT COUNT(*) FROM members m WHERE m.room_id = r.id) AS memberCount
       FROM rooms r
       WHERE r.slug = ?
       LIMIT 1`,
      [slug]
    );

    if (roomRows.length === 0) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }

    const roomRow = roomRows[0];
    const memberCount = Number(roomRow.memberCount);
    const token = extractTokenFromCookies(req.cookies, slug);
    const verified = await resolveVerifiedMember(token, slug);

    if (!verified) {
      res.json({
        room: {
          slug: String(roomRow.slug),
          name: String(roomRow.name),
          memberCount,
          isFull: memberCount >= 2,
        },
        isMember: false,
      });
      return;
    }

    const [memberRows] = await pool.query<RowDataPacket[]>(
      'SELECT id, name, joined_at, last_seen_at FROM members WHERE room_id = ? ORDER BY id ASC',
      [verified.roomId]
    );

    const me = memberRows.find((m) => Number(m.id) === verified.memberId);
    const partner = memberRows.find((m) => Number(m.id) !== verified.memberId) || null;

    res.json({
      room: {
        id: Number(roomRow.id),
        slug: String(roomRow.slug),
        name: String(roomRow.name),
        memberCount,
        isFull: memberCount >= 2,
        createdAt: roomRow.created_at,
      },
      isMember: true,
      me: me
        ? { id: Number(me.id), name: String(me.name), joinedAt: me.joined_at }
        : { id: verified.memberId, name: verified.memberName },
      partner: partner
        ? {
            id: Number(partner.id),
            name: String(partner.name),
            joinedAt: partner.joined_at,
            lastSeenAt: partner.last_seen_at,
          }
        : null,
    });
  }));

  router.post('/:slug/join', joinRoomLimiter, asyncHandler(async (req: Request, res: Response) => {
    const slugCheck = slugParamSchema.safeParse(req.params.slug);
    if (!slugCheck.success) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    const slug = slugCheck.data;

    // If already a verified member of this room, return existing session
    const existingToken = extractTokenFromCookies(req.cookies, slug);
    const existingMember = await resolveVerifiedMember(existingToken, slug);
    if (existingMember) {
      res.json({
        room: {
          id: existingMember.roomId,
          slug: existingMember.roomSlug,
          name: existingMember.roomName,
        },
        member: {
          id: existingMember.memberId,
          name: existingMember.memberName,
        },
        rejoined: true,
      });
      return;
    }

    const parsed = joinRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input' });
      return;
    }

    const { memberName, password } = parsed.data;

    const [roomRows] = await pool.query<RowDataPacket[]>(
      'SELECT id, slug, name, password_hash FROM rooms WHERE slug = ? LIMIT 1',
      [slug]
    );
    if (roomRows.length === 0) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }

    const room = roomRows[0];
    const validPassword = await argon2.verify(String(room.password_hash), password);
    if (!validPassword) {
      res.status(401).json({ error: 'Incorrect password' });
      return;
    }

    const deviceToken = generateDeviceToken();
    const deviceTokenHash = hashToken(deviceToken);

    try {
      const result = await withTransaction(async (conn) => {
        const [lockedRooms] = await conn.query<RowDataPacket[]>(
          'SELECT id, slug, name FROM rooms WHERE id = ? FOR UPDATE',
          [room.id]
        );
        if (lockedRooms.length === 0) {
          const err = new Error('ROOM_NOT_FOUND');
          throw err;
        }

        const [countRows] = await conn.query<RowDataPacket[]>(
          'SELECT COUNT(*) AS cnt FROM members WHERE room_id = ?',
          [room.id]
        );
        const count = Number(countRows[0].cnt);
        if (count >= 2) {
          const err = new Error('ROOM_FULL');
          throw err;
        }

        const [memberRes] = await conn.query<ResultSetHeader>(
          'INSERT INTO members (room_id, name, device_token_hash, last_seen_at) VALUES (?, ?, ?, NOW(3))',
          [room.id, memberName, deviceTokenHash]
        );
        const memberId = memberRes.insertId;

        const sysBody = encryptMessageBody(`${memberName} joined the room`);
        const [sysRes] = await conn.query<ResultSetHeader>(
          `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
           VALUES (?, ?, ?, ?, ?, ?, 'system')`,
          [
            room.id,
            memberId,
            `sys-join-${nanoid(10)}`,
            sysBody.bodyEnc,
            sysBody.iv,
            sysBody.tag,
          ]
        );

        return {
          roomId: Number(room.id),
          roomSlug: String(room.slug),
          roomName: String(room.name),
          memberId,
          memberCount: count + 1,
          systemMessageId: sysRes.insertId,
        };
      });

      setSessionCookies(res, {
        memberId: result.memberId,
        roomId: result.roomId,
        roomSlug: result.roomSlug,
        deviceTokenHash,
      });

      if (hooks.onPartnerJoined) {
        await hooks.onPartnerJoined(
          result.roomSlug,
          { id: result.memberId, name: memberName },
          result.systemMessageId
        );
      }

      res.status(200).json({
        room: {
          id: result.roomId,
          slug: result.roomSlug,
          name: result.roomName,
          memberCount: result.memberCount,
          isFull: result.memberCount >= 2,
        },
        member: {
          id: result.memberId,
          name: memberName,
        },
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'ROOM_FULL') {
        res.status(403).json({
          error: 'This room is full. Only 2 people can join a Duo room.',
        });
        return;
      }
      if (err instanceof Error && err.message === 'ROOM_NOT_FOUND') {
        res.status(404).json({ error: 'Room not found' });
        return;
      }
      throw err;
    }
  }));

  router.post(
    '/:slug/verify-password',
    requireRoomAuth,
    joinRoomLimiter,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!password) {
        res.status(400).json({ error: 'Password is required' });
        return;
      }

      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT password_hash FROM rooms WHERE id = ? LIMIT 1',
        [auth.roomId]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: 'Room not found' });
        return;
      }

      const valid = await argon2.verify(String(rows[0].password_hash), password);
      if (!valid) {
        res.status(401).json({ error: 'Incorrect password' });
        return;
      }

      res.json({ ok: true });
    })
  );

  router.delete('/:slug', requireRoomAuth, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const auth = req.auth!;
    await pool.query('DELETE FROM rooms WHERE id = ?', [auth.roomId]);

    // Remove uploaded media directory for this room if present
    const roomUploadDir = path.join(config.uploadDirResolved, String(auth.roomId));
    await fs.rm(roomUploadDir, { recursive: true, force: true }).catch(() => undefined);

    clearSessionCookies(res, auth.roomSlug);
    if (hooks.onRoomDeleted) {
      hooks.onRoomDeleted(auth.roomSlug);
    }

    res.json({ ok: true, deletedSlug: auth.roomSlug });
  }));

  router.post(
    '/:slug/forget',
    asyncHandler(async (req: Request, res: Response) => {
      const slugCheck = slugParamSchema.safeParse(req.params.slug);
      if (slugCheck.success) {
        clearSessionCookies(res, slugCheck.data);
      }
      res.json({ ok: true });
    })
  );

  return router;
}
