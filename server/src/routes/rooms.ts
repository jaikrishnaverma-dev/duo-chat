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
  extractEcoUserFromCookies,
  extractTokenFromCookies,
  requireRoomAuth,
  resolveVerifiedMember,
  setSessionCookies,
} from '../middleware/auth.js';
import { createRoomLimiter, joinRoomLimiter } from '../middleware/rateLimit.js';

export const DEFAULT_MAX_MEMBERS = 2;
export const EXTRA_MAX_MEMBERS = 20;

const createRoomSchema = z.object({
  roomName: z.string().trim().min(1, 'Room name is required').max(80),
  memberName: z.string().trim().min(1, 'Your name is required').max(40),
  password: z.string().min(4, 'Password must be at least 4 characters').max(128),
  allowExtraMembers: z.boolean().optional().default(false),
});

const roomSettingsSchema = z.object({
  allowExtraMembers: z.boolean(),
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
  onRoomUpdated?: (
    slug: string,
    update: { maxMembers: number; allowExtraMembers: boolean; memberCount: number },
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
      const matchedMembers: Array<{
        memberId: number;
        roomId: number;
        roomSlug: string;
        roomName: string;
        memberName: string;
        email: string | null;
      }> = [];

      for (const cand of candidates) {
        const verified = await resolveVerifiedMember(cand.token, cand.slug);
        if (!verified) continue;
        if (seenRoomIds.has(verified.roomId)) continue;
        seenRoomIds.add(verified.roomId);
        matchedMembers.push({
          memberId: verified.memberId,
          roomId: verified.roomId,
          roomSlug: verified.roomSlug,
          roomName: verified.roomName,
          memberName: verified.memberName,
          email: null,
        });
      }

      // Also include every room linked to the signed-in Spent App email / user ID
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (ecoUser) {
        const [ecoRows] = await pool.query<RowDataPacket[]>(
          `SELECT m.id AS memberId, m.name AS memberName, m.email AS email,
                  r.id AS roomId, r.slug AS roomSlug, r.name AS roomName
           FROM members m
           INNER JOIN rooms r ON r.id = m.room_id
           WHERE m.email = ? OR m.spent_user_id = ?`,
          [ecoUser.email, ecoUser.spentUserId]
        );
        for (const row of ecoRows) {
          const rId = Number(row.roomId);
          if (seenRoomIds.has(rId)) continue;
          seenRoomIds.add(rId);
          matchedMembers.push({
            memberId: Number(row.memberId),
            roomId: rId,
            roomSlug: String(row.roomSlug),
            roomName: String(row.roomName),
            memberName: String(row.memberName),
            email: row.email ? String(row.email) : null,
          });
        }
      }

      const rooms: Array<{
        id: number;
        slug: string;
        name: string;
        memberId: number;
        memberName: string;
        partnerName: string | null;
        memberCount: number;
        maxMembers: number;
        allowExtraMembers: boolean;
        lastActivityAt: string;
      }> = [];

      for (const verified of matchedMembers) {

        const [roomMetaRows] = await pool.query<RowDataPacket[]>(
          'SELECT max_members FROM rooms WHERE id = ? LIMIT 1',
          [verified.roomId]
        );
        const maxMembers = Number(roomMetaRows[0]?.max_members || DEFAULT_MAX_MEMBERS);

        const [memberRows] = await pool.query<RowDataPacket[]>(
          'SELECT id, name FROM members WHERE room_id = ? ORDER BY id ASC',
          [verified.roomId]
        );
        const others = memberRows.filter((m) => Number(m.id) !== verified.memberId);
        const partnerName =
          others.length === 0
            ? null
            : others.length === 1
              ? String(others[0].name)
              : others.map((m) => String(m.name)).join(', ');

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
          partnerName,
          memberCount: memberRows.length,
          maxMembers,
          allowExtraMembers: maxMembers > Math.max(DEFAULT_MAX_MEMBERS, memberRows.length),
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

    const { roomName, memberName, password, allowExtraMembers } = parsed.data;
    const maxMembers = allowExtraMembers ? EXTRA_MAX_MEMBERS : DEFAULT_MAX_MEMBERS;
    const slug = nanoid(12);
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });

    const deviceToken = generateDeviceToken();
    const deviceTokenHash = hashToken(deviceToken);
    const ecoUser = extractEcoUserFromCookies(req.cookies);

    const { roomId, memberId } = await withTransaction(async (conn) => {
      const [roomRes] = await conn.query<ResultSetHeader>(
        'INSERT INTO rooms (slug, name, password_hash, max_members) VALUES (?, ?, ?, ?)',
        [slug, roomName, passwordHash, maxMembers]
      );
      const createdRoomId = roomRes.insertId;

      const [memberRes] = await conn.query<ResultSetHeader>(
        'INSERT INTO members (room_id, name, spent_user_id, email, device_token_hash, last_seen_at) VALUES (?, ?, ?, ?, ?, NOW(3))',
        [
          createdRoomId,
          memberName,
          ecoUser ? ecoUser.spentUserId : null,
          ecoUser ? ecoUser.email : null,
          deviceTokenHash,
        ]
      );
      const createdMemberId = memberRes.insertId;

      await conn.query('UPDATE rooms SET creator_member_id = ? WHERE id = ?', [
        createdMemberId,
        createdRoomId,
      ]);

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
        maxMembers,
        allowExtraMembers,
        isFull: false,
        isCreator: true,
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
      `SELECT r.id, r.slug, r.name, r.max_members, r.creator_member_id, r.created_at,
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
    const maxMembers = Number(roomRow.max_members || DEFAULT_MAX_MEMBERS);
    const allowExtraMembers = maxMembers > Math.max(DEFAULT_MAX_MEMBERS, memberCount);
    const isFull = memberCount >= maxMembers;
    const token = extractTokenFromCookies(req.cookies, slug);
    let verified = await resolveVerifiedMember(token, slug);
    const ecoUser = extractEcoUserFromCookies(req.cookies);

    // Cross-device auto-restore: if this device has no room cookie yet, match by verified Spent email/id
    if (!verified && ecoUser) {
      const [matchedRows] = await pool.query<RowDataPacket[]>(
        `SELECT m.id AS memberId, m.name AS memberName, m.device_token_hash AS deviceTokenHash,
                r.id AS roomId, r.slug AS roomSlug, r.name AS roomName
         FROM members m
         INNER JOIN rooms r ON r.id = m.room_id
         WHERE r.id = ? AND (m.email = ? OR m.spent_user_id = ?)
         LIMIT 1`,
        [roomRow.id, ecoUser.email, ecoUser.spentUserId]
      );
      if (matchedRows.length > 0) {
        const m = matchedRows[0];
        verified = {
          memberId: Number(m.memberId),
          roomId: Number(m.roomId),
          roomSlug: String(m.roomSlug),
          deviceTokenHash: String(m.deviceTokenHash),
          memberName: String(m.memberName),
          roomName: String(m.roomName),
        };
        // Keep existing device_token_hash so other devices stay signed in
        setSessionCookies(res, {
          memberId: verified.memberId,
          roomId: verified.roomId,
          roomSlug: verified.roomSlug,
          deviceTokenHash: verified.deviceTokenHash,
        });
      }
    }

    if (!verified) {
      res.json({
        room: {
          slug: String(roomRow.slug),
          name: String(roomRow.name),
          memberCount,
          maxMembers,
          allowExtraMembers,
          isFull,
        },
        isMember: false,
      });
      return;
    }

    const [memberRows] = await pool.query<RowDataPacket[]>(
      'SELECT id, name, email, spent_user_id, joined_at, last_seen_at FROM members WHERE room_id = ? ORDER BY id ASC',
      [verified.roomId]
    );

    const creatorMemberId =
      roomRow.creator_member_id !== null && roomRow.creator_member_id !== undefined
        ? Number(roomRow.creator_member_id)
        : memberRows[0]
          ? Number(memberRows[0].id)
          : null;
    const isCreator = creatorMemberId !== null && creatorMemberId === verified.memberId;

    const me = memberRows.find((m) => Number(m.id) === verified.memberId);
    const partner = memberRows.find((m) => Number(m.id) !== verified.memberId) || null;
    const myEmail = me?.email ? String(me.email) : null;
    const emailTakenByOther = Boolean(
      ecoUser &&
        memberRows.some(
          (m) =>
            Number(m.id) !== verified.memberId &&
            ((m.email && String(m.email) === ecoUser.email) ||
              (m.spent_user_id && Number(m.spent_user_id) === ecoUser.spentUserId))
        )
    );
    const canLinkAccount = Boolean(ecoUser && !myEmail && !emailTakenByOther);
    const members = memberRows.map((m) => ({
      id: Number(m.id),
      name: String(m.name),
      joinedAt: m.joined_at,
      lastSeenAt: m.last_seen_at,
    }));

    res.json({
      room: {
        id: Number(roomRow.id),
        slug: String(roomRow.slug),
        name: String(roomRow.name),
        memberCount,
        maxMembers,
        allowExtraMembers,
        isFull,
        isCreator,
        createdAt: roomRow.created_at,
      },
      isMember: true,
      canLinkAccount,
      me: me
        ? {
            id: Number(me.id),
            name: String(me.name),
            email: myEmail,
            joinedAt: me.joined_at,
          }
        : { id: verified.memberId, name: verified.memberName, email: null },
      partner: partner
        ? {
            id: Number(partner.id),
            name: String(partner.name),
            joinedAt: partner.joined_at,
            lastSeenAt: partner.last_seen_at,
          }
        : null,
      members,
    });
  }));

  router.post('/:slug/join', joinRoomLimiter, asyncHandler(async (req: Request, res: Response) => {
    const slugCheck = slugParamSchema.safeParse(req.params.slug);
    if (!slugCheck.success) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    const slug = slugCheck.data;

    // If already a verified member of this room by cookie, return existing session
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

    // If signed in with Spent App and already in this room by email/spent_user_id, rejoin without creating a duplicate member
    const ecoUser = extractEcoUserFromCookies(req.cookies);
    if (ecoUser) {
      const [existingEmailRows] = await pool.query<RowDataPacket[]>(
        `SELECT m.id AS memberId, m.name AS memberName, m.device_token_hash AS deviceTokenHash,
                r.id AS roomId, r.slug AS roomSlug, r.name AS roomName
         FROM members m
         INNER JOIN rooms r ON r.id = m.room_id
         WHERE r.slug = ? AND (m.email = ? OR m.spent_user_id = ?)
         LIMIT 1`,
        [slug, ecoUser.email, ecoUser.spentUserId]
      );
      if (existingEmailRows.length > 0) {
        const m = existingEmailRows[0];
        setSessionCookies(res, {
          memberId: Number(m.memberId),
          roomId: Number(m.roomId),
          roomSlug: String(m.roomSlug),
          deviceTokenHash: String(m.deviceTokenHash),
        });
        res.json({
          room: {
            id: Number(m.roomId),
            slug: String(m.roomSlug),
            name: String(m.roomName),
          },
          member: {
            id: Number(m.memberId),
            name: String(m.memberName),
          },
          rejoined: true,
        });
        return;
      }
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
          'SELECT id, slug, name, max_members FROM rooms WHERE id = ? FOR UPDATE',
          [room.id]
        );
        if (lockedRooms.length === 0) {
          const err = new Error('ROOM_NOT_FOUND');
          throw err;
        }

        const maxMembers = Number(lockedRooms[0].max_members || DEFAULT_MAX_MEMBERS);
        const [countRows] = await conn.query<RowDataPacket[]>(
          'SELECT COUNT(*) AS cnt FROM members WHERE room_id = ?',
          [room.id]
        );
        const count = Number(countRows[0].cnt);
        if (count >= maxMembers) {
          const err = new Error('ROOM_FULL') as Error & { maxMembers?: number };
          err.maxMembers = maxMembers;
          throw err;
        }

        const [memberRes] = await conn.query<ResultSetHeader>(
          'INSERT INTO members (room_id, name, spent_user_id, email, device_token_hash, last_seen_at) VALUES (?, ?, ?, ?, ?, NOW(3))',
          [
            room.id,
            memberName,
            ecoUser ? ecoUser.spentUserId : null,
            ecoUser ? ecoUser.email : null,
            deviceTokenHash,
          ]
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
          maxMembers,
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
          maxMembers: result.maxMembers,
          allowExtraMembers:
            result.maxMembers > Math.max(DEFAULT_MAX_MEMBERS, result.memberCount),
          isFull: result.memberCount >= result.maxMembers,
        },
        member: {
          id: result.memberId,
          name: memberName,
        },
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'ROOM_FULL') {
        const cap = (err as Error & { maxMembers?: number }).maxMembers ?? DEFAULT_MAX_MEMBERS;
        res.status(403).json({
          error:
            cap <= 2
              ? 'This room is full. Only 2 people can join a Duo room.'
              : `This room is full (${cap} members max).`,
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

  router.patch(
    '/:slug/settings',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const parsed = roomSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings payload' });
        return;
      }

      const { allowExtraMembers } = parsed.data;

      try {
        const updated = await withTransaction(async (conn) => {
          const [roomRows] = await conn.query<RowDataPacket[]>(
            'SELECT id, slug, name, max_members, creator_member_id FROM rooms WHERE id = ? FOR UPDATE',
            [auth.roomId]
          );
          if (roomRows.length === 0) {
            throw new Error('ROOM_NOT_FOUND');
          }
          const roomRow = roomRows[0];

          let creatorId =
            roomRow.creator_member_id !== null && roomRow.creator_member_id !== undefined
              ? Number(roomRow.creator_member_id)
              : null;
          if (creatorId === null) {
            const [firstRows] = await conn.query<RowDataPacket[]>(
              'SELECT id FROM members WHERE room_id = ? ORDER BY id ASC LIMIT 1',
              [auth.roomId]
            );
            creatorId = firstRows[0] ? Number(firstRows[0].id) : null;
          }

          if (creatorId !== auth.memberId) {
            throw new Error('NOT_CREATOR');
          }

          const [countRows] = await conn.query<RowDataPacket[]>(
            'SELECT COUNT(*) AS cnt FROM members WHERE room_id = ?',
            [auth.roomId]
          );
          const memberCount = Number(countRows[0].cnt);
          const newMaxMembers = allowExtraMembers
            ? EXTRA_MAX_MEMBERS
            : Math.max(DEFAULT_MAX_MEMBERS, memberCount);

          await conn.query('UPDATE rooms SET max_members = ? WHERE id = ?', [
            newMaxMembers,
            auth.roomId,
          ]);

          const sysText = allowExtraMembers
            ? `${auth.memberName} opened the room for extra members`
            : `${auth.memberName} closed the room to new members`;
          const sysBody = encryptMessageBody(sysText);
          const [sysRes] = await conn.query<ResultSetHeader>(
            `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
             VALUES (?, ?, ?, ?, ?, ?, 'system')`,
            [
              auth.roomId,
              auth.memberId,
              `sys-cap-${nanoid(10)}`,
              sysBody.bodyEnc,
              sysBody.iv,
              sysBody.tag,
            ]
          );

          return {
            maxMembers: newMaxMembers,
            memberCount,
            allowExtraMembers: newMaxMembers > Math.max(DEFAULT_MAX_MEMBERS, memberCount),
            systemMessageId: sysRes.insertId,
          };
        });

        if (hooks.onRoomUpdated) {
          await hooks.onRoomUpdated(
            auth.roomSlug,
            {
              maxMembers: updated.maxMembers,
              allowExtraMembers: updated.allowExtraMembers,
              memberCount: updated.memberCount,
            },
            updated.systemMessageId
          );
        }

        res.json({
          ok: true,
          maxMembers: updated.maxMembers,
          allowExtraMembers: updated.allowExtraMembers,
          memberCount: updated.memberCount,
          isFull: updated.memberCount >= updated.maxMembers,
        });
      } catch (err) {
        if (err instanceof Error && err.message === 'NOT_CREATOR') {
          res.status(403).json({ error: 'Only the room creator can change who can join' });
          return;
        }
        if (err instanceof Error && err.message === 'ROOM_NOT_FOUND') {
          res.status(404).json({ error: 'Room not found' });
          return;
        }
        throw err;
      }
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
    '/:slug/link',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App first.' });
        return;
      }

      try {
        await withTransaction(async (conn) => {
          const [rows] = await conn.query<RowDataPacket[]>(
            'SELECT id, email, spent_user_id FROM members WHERE room_id = ? FOR UPDATE',
            [auth.roomId]
          );
          const me = rows.find((m) => Number(m.id) === auth.memberId);
          if (!me) {
            throw new Error('MEMBER_NOT_FOUND');
          }
          if (me.email) {
            throw new Error('ALREADY_LINKED');
          }
          const conflict = rows.some(
            (m) =>
              Number(m.id) !== auth.memberId &&
              ((m.email && String(m.email) === ecoUser.email) ||
                (m.spent_user_id && Number(m.spent_user_id) === ecoUser.spentUserId))
          );
          if (conflict) {
            throw new Error('EMAIL_ALREADY_IN_ROOM');
          }

          await conn.query(
            'UPDATE members SET email = ?, spent_user_id = ? WHERE id = ?',
            [ecoUser.email, ecoUser.spentUserId, auth.memberId]
          );
        });

        res.json({ ok: true, email: ecoUser.email });
      } catch (err) {
        if (err instanceof Error && err.message === 'EMAIL_ALREADY_IN_ROOM') {
          res.status(409).json({
            error: 'This email is already linked to another member in this room.',
          });
          return;
        }
        if (err instanceof Error && err.message === 'ALREADY_LINKED') {
          res.status(409).json({ error: 'This member is already linked to an email account.' });
          return;
        }
        if (err instanceof Error && err.message === 'MEMBER_NOT_FOUND') {
          res.status(404).json({ error: 'Member not found.' });
          return;
        }
        throw err;
      }
    })
  );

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
