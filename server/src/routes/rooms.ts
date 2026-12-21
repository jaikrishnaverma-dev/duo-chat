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
  decryptMessageBody,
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
  normalizeEmail,
  requireRoomAuth,
  resolveVerifiedMember,
  setSessionCookies,
} from '../middleware/auth.js';
import { createRoomLimiter, joinRoomLimiter } from '../middleware/rateLimit.js';
import { createOrGetMessage } from '../services/messages.js';
import { sendDuoInviteEmail } from '../services/mailer.js';

export const DEFAULT_MAX_MEMBERS = 2;
export const EXTRA_MAX_MEMBERS = 20;

export type RoomType = 'direct' | 'group' | 'flexible';
export type LockMode = 'auto' | 'always' | 'never';

function computeIsGroup(roomType: string, maxMembers: number, memberCount: number): boolean {
  if (roomType === 'group') return true;
  if (roomType === 'direct') return false;
  return maxMembers > DEFAULT_MAX_MEMBERS || memberCount > DEFAULT_MAX_MEMBERS;
}

function computeIsLocked(lockMode: LockMode): boolean {
  // Strictly user-based lock: a chat is only locked if THIS user explicitly locked it with their personal PIN.
  return lockMode === 'always';
}

function summarizeLastMessage(row: RowDataPacket | undefined): {
  text: string;
  type: 'text' | 'media' | 'system';
  isMine: boolean;
  createdAt: string;
} | null {
  if (!row || !row.id) return null;
  const type = String(row.type || 'text') as 'text' | 'media' | 'system';
  if (row.deleted_at) {
    return {
      text: 'This message was deleted',
      type,
      isMine: false,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }
  let raw = '';
  try {
    raw = decryptMessageBody(row.body_enc, row.iv, row.tag);
  } catch {
    raw = 'Encrypted message';
  }
  let text = raw;
  if (type === 'media') {
    try {
      const parsed = JSON.parse(raw) as { mediaType?: string; caption?: string; filename?: string };
      if (parsed.mediaType === 'image') text = parsed.caption ? `Photo · ${parsed.caption}` : 'Photo';
      else if (parsed.mediaType === 'video') text = parsed.caption ? `Video · ${parsed.caption}` : 'Video';
      else if (parsed.mediaType === 'audio') text = 'Voice message';
      else text = parsed.filename || 'Media';
    } catch {
      text = 'Media';
    }
  }
  if (text.length > 90) text = `${text.slice(0, 89)}…`;
  return {
    text,
    type,
    isMine: Boolean(row._isMine),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

const createRoomSchema = z.object({
  roomName: z.string().trim().min(1, 'Room name is required').max(80),
  memberName: z.string().trim().min(1, 'Your name is required').max(40),
  password: z.string().min(4, 'Password must be at least 4 characters').max(128),
  allowExtraMembers: z.boolean().optional().default(false),
  roomType: z.enum(['direct', 'group', 'flexible']).optional(),
});

const createDirectSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(255),
  memberName: z.string().trim().min(1).max(40).optional(),
  label: z.string().trim().max(80).optional(),
});

const createGroupSchema = z.object({
  groupName: z.string().trim().min(1, 'Group name is required').max(80),
  memberName: z.string().trim().min(1).max(40).optional(),
  memberEmails: z.array(z.string().trim().email()).max(49).optional().default([]),
  password: z.string().max(128).optional(),
});

function setNoStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
}

const preferencesSchema = z.object({
  lockMode: z.enum(['auto', 'always', 'never']).optional(),
  isPinned: z.boolean().optional(),
  isMuted: z.boolean().optional(),
  pin: z.string().trim().optional(),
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
    update: {
      maxMembers?: number;
      allowExtraMembers?: boolean;
      memberCount?: number;
      aiName?: string;
      aiPrompt?: string | null;
    },
    systemMessageId?: number
  ) => void | Promise<void>;
  onMessageForwarded?: (params: {
    slug: string;
    roomId: number;
    roomName: string;
    senderId: number;
    senderName: string;
    messageId: number;
    body: string;
    type: 'text' | 'media';
  }) => void | Promise<void>;
}

export function createRoomsRouter(hooks: RoomsRouterHooks = {}): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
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

      // Load caller's saved contacts map so unsaved 1-to-1 chats display email (like WhatsApp phone numbers)
      const contactsMap = new Map<string, string>();
      if (ecoUser) {
        const [contactRows] = await pool.query<RowDataPacket[]>(
          'SELECT contact_email, saved_name FROM user_contacts WHERE owner_email = ?',
          [ecoUser.email]
        );
        for (const cr of contactRows) {
          contactsMap.set(normalizeEmail(String(cr.contact_email)), String(cr.saved_name));
        }
      }

      const rooms: Array<{
        id: number;
        slug: string;
        name: string;
        roomType: RoomType;
        isGroup: boolean;
        isDirect: boolean;
        memberId: number;
        memberName: string;
        partnerName: string | null;
        partnerEmail: string | null;
        savedContactName: string | null;
        memberCount: number;
        maxMembers: number;
        allowExtraMembers: boolean;
        unreadCount: number;
        lockMode: LockMode;
        isLocked: boolean;
        isPinned: boolean;
        isMuted: boolean;
        lastMessage: {
          text: string;
          type: 'text' | 'media' | 'system';
          isMine: boolean;
          createdAt: string;
        } | null;
        pendingInviteEmail: string | null;
        pendingInviteUrl: string | null;
        lastActivityAt: string;
      }> = [];

      for (const verified of matchedMembers) {
        const [roomMetaRows] = await pool.query<RowDataPacket[]>(
          'SELECT max_members, room_type, created_at FROM rooms WHERE id = ? LIMIT 1',
          [verified.roomId]
        );
        const maxMembers = Number(roomMetaRows[0]?.max_members || DEFAULT_MAX_MEMBERS);
        const roomType = String(roomMetaRows[0]?.room_type || 'flexible') as RoomType;

        const [memberRows] = await pool.query<RowDataPacket[]>(
          'SELECT id, name, email FROM members WHERE room_id = ? ORDER BY id ASC',
          [verified.roomId]
        );
        const others = memberRows.filter((m) => Number(m.id) !== verified.memberId);
        const partnerRow = others.length === 1 ? others[0] : null;
        const partnerName =
          others.length === 0
            ? null
            : others.length === 1
              ? String(others[0].name)
              : others.map((m) => {
                  const em = m.email ? normalizeEmail(String(m.email)) : '';
                  return (em && contactsMap.get(em)) || String(m.name);
                }).join(', ');

        const isGroup = computeIsGroup(roomType, maxMembers, memberRows.length);
        const isDirect = !isGroup;

        const [prefRows] = await pool.query<RowDataPacket[]>(
          'SELECT lock_mode, is_pinned, is_muted FROM member_preferences WHERE room_id = ? AND member_id = ? LIMIT 1',
          [verified.roomId, verified.memberId]
        );
        const lockMode = (prefRows[0]?.lock_mode
          ? String(prefRows[0].lock_mode)
          : 'never') as LockMode;
        const isPinned = Boolean(prefRows[0]?.is_pinned);
        const isMuted = Boolean(prefRows[0]?.is_muted);
        const isLocked = computeIsLocked(lockMode);

        const [unreadRows] = await pool.query<RowDataPacket[]>(
          `SELECT COUNT(*) AS cnt
           FROM messages msg
           LEFT JOIN receipts rc ON rc.message_id = msg.id AND rc.member_id = ?
           WHERE msg.room_id = ?
             AND msg.member_id <> ?
             AND msg.type <> 'system'
             AND msg.deleted_at IS NULL
             AND rc.read_at IS NULL`,
          [verified.memberId, verified.roomId, verified.memberId]
        );
        const unreadCount = Number(unreadRows[0]?.cnt || 0);

        const [lastMsgRows] = await pool.query<RowDataPacket[]>(
          `SELECT id, member_id, body_enc, iv, tag, type, created_at, deleted_at
           FROM messages
           WHERE room_id = ?
           ORDER BY id DESC
           LIMIT 1`,
          [verified.roomId]
        );
        const latestRow = lastMsgRows[0];
        if (latestRow) {
          latestRow._isMine = Number(latestRow.member_id) === verified.memberId;
        }
        const lastAt = latestRow?.created_at
          ? new Date(latestRow.created_at).toISOString()
          : roomMetaRows[0]?.created_at
            ? new Date(roomMetaRows[0].created_at).toISOString()
            : new Date().toISOString();

        const lastMessage = isLocked ? null : summarizeLastMessage(latestRow);

        let pendingInviteEmail: string | null = null;
        let pendingInviteUrl: string | null = null;
        if (others.length === 0) {
          const [invRows] = await pool.query<RowDataPacket[]>(
            'SELECT invited_email, invite_token FROM room_invites WHERE room_id = ? AND accepted_at IS NULL ORDER BY id DESC LIMIT 1',
            [verified.roomId]
          );
          if (invRows[0]) {
            pendingInviteEmail = String(invRows[0].invited_email);
            pendingInviteUrl = `${config.APP_URL.replace(/\/$/, '')}/i/${String(invRows[0].invite_token)}`;
          }
        }

        const partnerEmail = isDirect
          ? partnerRow?.email
            ? normalizeEmail(String(partnerRow.email))
            : pendingInviteEmail
              ? normalizeEmail(pendingInviteEmail)
              : null
          : null;
        const savedContactName = partnerEmail ? contactsMap.get(partnerEmail) || null : null;

        rooms.push({
          id: verified.roomId,
          slug: verified.roomSlug,
          name: verified.roomName,
          roomType,
          isGroup,
          isDirect,
          memberId: verified.memberId,
          memberName: verified.memberName,
          partnerName,
          partnerEmail,
          savedContactName,
          memberCount: memberRows.length,
          maxMembers,
          allowExtraMembers:
            roomType !== 'direct' && maxMembers > Math.max(DEFAULT_MAX_MEMBERS, memberRows.length),
          unreadCount,
          lockMode,
          isLocked,
          isPinned,
          isMuted,
          lastMessage,
          pendingInviteEmail,
          pendingInviteUrl,
          lastActivityAt: lastAt,
        });
      }

      rooms.sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime();
      });

      let pendingInvites: Array<{
        token: string;
        roomSlug: string;
        roomName: string;
        roomType: RoomType;
        inviterName: string;
        createdAt: string;
      }> = [];

      if (ecoUser) {
        const [invRows] = await pool.query<RowDataPacket[]>(
          `SELECT i.invite_token, i.created_at,
                  r.id AS room_id, r.slug AS room_slug, r.name AS room_name, r.room_type,
                  (SELECT m.name FROM members m WHERE m.room_id = r.id ORDER BY m.id ASC LIMIT 1) AS inviter_name
           FROM room_invites i
           INNER JOIN rooms r ON r.id = i.room_id
           WHERE i.invited_email = ? AND i.accepted_at IS NULL
           ORDER BY i.created_at DESC`,
          [ecoUser.email]
        );
        pendingInvites = invRows
          .filter((row) => !seenRoomIds.has(Number(row.room_id)))
          .map((row) => ({
            token: String(row.invite_token),
            roomSlug: String(row.room_slug),
            roomName: String(row.room_name),
            roomType: String(row.room_type || 'direct') as RoomType,
            inviterName: row.inviter_name ? String(row.inviter_name) : 'Someone',
            createdAt: new Date(row.created_at).toISOString(),
          }));
      }

      res.json({ rooms, pendingInvites });
    })
  );

  router.post(
    '/direct',
    createRoomLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App to start a 1-to-1 chat.' });
        return;
      }

      const parsed = createDirectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid email' });
        return;
      }

      const targetEmail = normalizeEmail(parsed.data.email);
      if (targetEmail === ecoUser.email) {
        res.status(400).json({ error: 'You cannot start a 1-to-1 chat with your own email.' });
        return;
      }

      const creatorName = (parsed.data.memberName || ecoUser.name || ecoUser.email.split('@')[0])
        .trim()
        .slice(0, 40);
      const roomLabel = (parsed.data.label || targetEmail.split('@')[0] || 'Private Chat')
        .trim()
        .slice(0, 80);

      const [existingRows] = await pool.query<RowDataPacket[]>(
        `SELECT r.id, r.slug, r.name,
                m1.id AS my_member_id, m1.name AS my_member_name, m1.device_token_hash AS my_token_hash,
                (SELECT i.invite_token FROM room_invites i WHERE i.room_id = r.id AND i.accepted_at IS NULL LIMIT 1) AS invite_token
         FROM rooms r
         INNER JOIN members m1 ON m1.room_id = r.id AND (m1.email = ? OR m1.spent_user_id = ?)
         WHERE r.room_type = 'direct'
           AND (
             EXISTS (SELECT 1 FROM members m2 WHERE m2.room_id = r.id AND m2.id <> m1.id AND m2.email = ?)
             OR EXISTS (SELECT 1 FROM room_invites i2 WHERE i2.room_id = r.id AND i2.invited_email = ?)
           )
         LIMIT 1`,
        [ecoUser.email, ecoUser.spentUserId, targetEmail, targetEmail]
      );

      if (existingRows.length > 0) {
        const ex = existingRows[0];
        setSessionCookies(res, {
          memberId: Number(ex.my_member_id),
          roomId: Number(ex.id),
          roomSlug: String(ex.slug),
          deviceTokenHash: String(ex.my_token_hash),
        });
        const invToken = ex.invite_token ? String(ex.invite_token) : null;
        res.json({
          alreadyExists: true,
          room: {
            id: Number(ex.id),
            slug: String(ex.slug),
            name: String(ex.name),
            roomType: 'direct',
            isDirect: true,
            isGroup: false,
          },
          shareUrl: invToken
            ? `${config.APP_URL.replace(/\/$/, '')}/i/${invToken}`
            : `${config.APP_URL.replace(/\/$/, '')}/r/${String(ex.slug)}`,
        });
        return;
      }

      const slug = nanoid(12);
      const inviteToken = nanoid(24);
      const randomPassword = nanoid(32);
      const passwordHash = await argon2.hash(randomPassword, {
        type: argon2.argon2id,
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1,
      });
      const deviceToken = generateDeviceToken();
      const deviceTokenHash = hashToken(deviceToken);

      const created = await withTransaction(async (conn) => {
        const [roomRes] = await conn.query<ResultSetHeader>(
          "INSERT INTO rooms (slug, name, room_type, password_hash, password_enabled, max_members) VALUES (?, ?, 'direct', ?, 1, 2)",
          [slug, roomLabel, passwordHash]
        );
        const roomId = roomRes.insertId;

        const [memberRes] = await conn.query<ResultSetHeader>(
          'INSERT INTO members (room_id, name, spent_user_id, email, device_token_hash, last_seen_at) VALUES (?, ?, ?, ?, ?, NOW(3))',
          [roomId, creatorName, ecoUser.spentUserId, ecoUser.email, deviceTokenHash]
        );
        const memberId = memberRes.insertId;

        await conn.query('UPDATE rooms SET creator_member_id = ? WHERE id = ?', [memberId, roomId]);

        await conn.query(
          'INSERT INTO room_invites (room_id, invited_email, invited_by_email, invite_token) VALUES (?, ?, ?, ?)',
          [roomId, targetEmail, ecoUser.email, inviteToken]
        );

        const sysBody = encryptMessageBody(
          `Private 1-to-1 chat created. Only you and ${targetEmail} can join.`
        );
        await conn.query(
          `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
           VALUES (?, ?, ?, ?, ?, ?, 'system')`,
          [roomId, memberId, `sys-dm-${nanoid(10)}`, sysBody.bodyEnc, sysBody.iv, sysBody.tag]
        );

        return { roomId, memberId };
      });

      setSessionCookies(res, {
        memberId: created.memberId,
        roomId: created.roomId,
        roomSlug: slug,
        deviceTokenHash,
      });

      const shareUrl = `${config.APP_URL.replace(/\/$/, '')}/i/${inviteToken}`;
      const emailRes = await sendDuoInviteEmail({
        toEmail: targetEmail,
        inviterName: creatorName,
        roomName: roomLabel,
        roomType: 'direct',
        inviteUrl: shareUrl,
      });

      res.status(201).json({
        alreadyExists: false,
        room: {
          id: created.roomId,
          slug,
          name: roomLabel,
          roomType: 'direct',
          isDirect: true,
          isGroup: false,
          maxMembers: 2,
          memberCount: 1,
        },
        member: { id: created.memberId, name: creatorName },
        invitedEmail: targetEmail,
        shareUrl,
        emailSent: emailRes.sent,
      });
    })
  );

  // Passwordless WhatsApp-style group creation: just name + pick members / emails!
  router.post(
    '/group',
    createRoomLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App to create a group.' });
        return;
      }

      const parsed = createGroupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input' });
        return;
      }

      const { groupName, memberEmails, password } = parsed.data;
      if (password && password.length > 0 && password.length < 4) {
        res.status(400).json({ error: 'Password must be at least 4 characters (or leave empty).' });
        return;
      }

      const creatorName = (parsed.data.memberName || ecoUser.name || ecoUser.email.split('@')[0])
        .trim()
        .slice(0, 40);
      const uniqueEmails = Array.from(
        new Set(memberEmails.map(normalizeEmail).filter((e) => e && e !== ecoUser.email))
      );

      const slug = nanoid(12);
      const hasPassword = Boolean(password && password.length >= 4);
      const secretForHash = hasPassword ? password! : nanoid(32);
      const passwordHash = await argon2.hash(secretForHash, {
        type: argon2.argon2id,
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1,
      });
      const deviceToken = generateDeviceToken();
      const deviceTokenHash = hashToken(deviceToken);

      const groupInvites: Array<{ email: string; token: string }> = [];
      const created = await withTransaction(async (conn) => {
        const [roomRes] = await conn.query<ResultSetHeader>(
          "INSERT INTO rooms (slug, name, room_type, password_hash, password_enabled, max_members) VALUES (?, ?, 'group', ?, ?, 50)",
          [slug, groupName, passwordHash, hasPassword ? 1 : 0]
        );
        const roomId = roomRes.insertId;

        const [memberRes] = await conn.query<ResultSetHeader>(
          'INSERT INTO members (room_id, name, spent_user_id, email, device_token_hash, last_seen_at) VALUES (?, ?, ?, ?, ?, NOW(3))',
          [roomId, creatorName, ecoUser.spentUserId, ecoUser.email, deviceTokenHash]
        );
        const memberId = memberRes.insertId;

        await conn.query('UPDATE rooms SET creator_member_id = ? WHERE id = ?', [memberId, roomId]);

        for (const email of uniqueEmails) {
          const tok = nanoid(24);
          groupInvites.push({ email, token: tok });
          await conn.query(
            'INSERT INTO room_invites (room_id, invited_email, invited_by_email, invite_token) VALUES (?, ?, ?, ?)',
            [roomId, email, ecoUser.email, tok]
          );
        }

        const sysText =
          uniqueEmails.length > 0
            ? `${creatorName} created group "${groupName}" and invited ${uniqueEmails.join(', ')}`
            : `${creatorName} created group "${groupName}"`;
        const sysBody = encryptMessageBody(sysText);
        await conn.query(
          `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
           VALUES (?, ?, ?, ?, ?, ?, 'system')`,
          [roomId, memberId, `sys-grp-${nanoid(10)}`, sysBody.bodyEnc, sysBody.iv, sysBody.tag]
        );

        return { roomId, memberId };
      });

      if (groupInvites.length > 0) {
        const base = config.APP_URL.replace(/\/$/, '');
        await Promise.allSettled(
          groupInvites.map((inv) =>
            sendDuoInviteEmail({
              toEmail: inv.email,
              inviterName: creatorName,
              roomName: groupName,
              roomType: 'group',
              inviteUrl: `${base}/i/${inv.token}`,
            })
          )
        );
      }

      setSessionCookies(res, {
        memberId: created.memberId,
        roomId: created.roomId,
        roomSlug: slug,
        deviceTokenHash,
      });

      res.status(201).json({
        room: {
          id: created.roomId,
          slug,
          name: groupName,
          roomType: 'group',
          isGroup: true,
          isDirect: false,
          maxMembers: 50,
          memberCount: 1,
        },
        invitedEmails: uniqueEmails,
        shareUrl: `${config.APP_URL.replace(/\/$/, '')}/r/${slug}`,
      });
    })
  );

  router.post('/', createRoomLimiter, asyncHandler(async (req: Request, res: Response) => {
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input' });
      return;
    }

    const { roomName, memberName, password, allowExtraMembers, roomType: requestedType } = parsed.data;
    const roomType: RoomType =
      requestedType === 'direct'
        ? 'direct'
        : requestedType === 'group' || allowExtraMembers
          ? 'group'
          : 'flexible';
    const maxMembers =
      roomType === 'direct'
        ? DEFAULT_MAX_MEMBERS
        : roomType === 'group'
          ? EXTRA_MAX_MEMBERS
          : DEFAULT_MAX_MEMBERS;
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
        'INSERT INTO rooms (slug, name, room_type, password_hash, max_members) VALUES (?, ?, ?, ?, ?)',
        [slug, roomName, roomType, passwordHash, maxMembers]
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
    setNoStore(res);
    const slugCheck = slugParamSchema.safeParse(req.params.slug);
    if (!slugCheck.success) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    const slug = slugCheck.data;

    const [roomRows] = await pool.query<RowDataPacket[]>(
      `SELECT r.id, r.slug, r.name, r.room_type, r.max_members, r.password_enabled, r.ai_name, r.ai_prompt, r.creator_member_id, r.created_at,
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
    const roomType = String(roomRow.room_type || 'flexible') as RoomType;
    const isGroup = computeIsGroup(roomType, maxMembers, memberCount);
    const isDirect = !isGroup;
    const allowExtraMembers =
      roomType !== 'direct' && maxMembers > Math.max(DEFAULT_MAX_MEMBERS, memberCount);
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
    // Load caller's saved contact names so group member list displays saved names where available
    const contactsMap = new Map<string, string>();
    if (ecoUser) {
      const [cRows] = await pool.query<RowDataPacket[]>(
        'SELECT contact_email, saved_name FROM user_contacts WHERE owner_email = ?',
        [ecoUser.email]
      );
      for (const cr of cRows) {
        contactsMap.set(normalizeEmail(String(cr.contact_email)), String(cr.saved_name));
      }
    }

    const members = memberRows.map((m) => {
      const mEmail = m.email ? normalizeEmail(String(m.email)) : null;
      const isVerified = Boolean(mEmail && m.spent_user_id);
      const savedName = mEmail ? contactsMap.get(mEmail) || null : null;
      return {
        id: Number(m.id),
        name: String(m.name),
        displayName: savedName || String(m.name),
        email: mEmail,
        savedName,
        emailVerified: isVerified,
        isAdmin: creatorMemberId !== null && Number(m.id) === creatorMemberId,
        isMe: Number(m.id) === verified.memberId,
        joinedAt: m.joined_at,
        lastSeenAt: m.last_seen_at,
      };
    });

    const [prefRows] = await pool.query<RowDataPacket[]>(
      'SELECT lock_mode, is_pinned, is_muted FROM member_preferences WHERE room_id = ? AND member_id = ? LIMIT 1',
      [verified.roomId, verified.memberId]
    );
    const lockMode = (prefRows[0]?.lock_mode ? String(prefRows[0].lock_mode) : 'never') as LockMode;
    const isPinned = Boolean(prefRows[0]?.is_pinned);
    const isMuted = Boolean(prefRows[0]?.is_muted);
    const isLocked = computeIsLocked(lockMode);

    let partnerEmail: string | null = null;
    let savedContactName: string | null = null;
    if (isDirect) {
      if (partner?.email) {
        partnerEmail = normalizeEmail(String(partner.email));
      } else {
        const [invRows] = await pool.query<RowDataPacket[]>(
          'SELECT invited_email FROM room_invites WHERE room_id = ? AND accepted_at IS NULL ORDER BY id DESC LIMIT 1',
          [verified.roomId]
        );
        if (invRows[0]?.invited_email) {
          partnerEmail = normalizeEmail(String(invRows[0].invited_email));
        }
      }
      if (ecoUser && partnerEmail) {
        const [cRows] = await pool.query<RowDataPacket[]>(
          'SELECT saved_name FROM user_contacts WHERE owner_email = ? AND contact_email = ? LIMIT 1',
          [ecoUser.email, partnerEmail]
        );
        if (cRows[0]?.saved_name) {
          savedContactName = String(cRows[0].saved_name);
        }
      }
    }

    res.json({
      room: {
        id: Number(roomRow.id),
        slug: String(roomRow.slug),
        name: String(roomRow.name),
        roomType,
        isGroup,
        isDirect,
        canConvertToGroup: roomType === 'flexible',
        memberCount,
        maxMembers,
        allowExtraMembers,
        passwordEnabled: Number(roomRow.password_enabled ?? 1) === 1,
        aiName: roomRow.ai_name ? String(roomRow.ai_name) : 'Duo AI',
        aiPrompt: roomRow.ai_prompt ? String(roomRow.ai_prompt) : null,
        isFull,
        isCreator,
        lockMode,
        isLocked,
        isPinned,
        isMuted,
        partnerEmail,
        savedContactName,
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
      'SELECT id, slug, name, password_hash, password_enabled FROM rooms WHERE slug = ? LIMIT 1',
      [slug]
    );
    if (roomRows.length === 0) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }

    const room = roomRows[0];
    const passwordRequired = Number(room.password_enabled ?? 1) === 1;
    if (passwordRequired) {
      const validPassword = await argon2.verify(String(room.password_hash), password);
      if (!validPassword) {
        res.status(401).json({ error: 'Incorrect password' });
        return;
      }
    } else if (!ecoUser) {
      // Passwordless groups require a verified Spent App account
      res.status(401).json({ error: 'Please sign in with Spent App to join this group.' });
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
            'SELECT id, slug, name, room_type, max_members, creator_member_id FROM rooms WHERE id = ? FOR UPDATE',
            [auth.roomId]
          );
          if (roomRows.length === 0) {
            throw new Error('ROOM_NOT_FOUND');
          }
          const roomRow = roomRows[0];

          if (String(roomRow.room_type) === 'direct' && allowExtraMembers) {
            throw new Error('DIRECT_LOCKED');
          }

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
        if (err instanceof Error && err.message === 'DIRECT_LOCKED') {
          res.status(403).json({
            error: '1-to-1 private chats cannot be converted into groups. Create a new group instead.',
          });
          return;
        }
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

  // Forward a message into another chat/group that the caller belongs to
  router.post(
    '/:slug/forward',
    asyncHandler(async (req: Request, res: Response) => {
      const slugCheck = slugParamSchema.safeParse(req.params.slug);
      if (!slugCheck.success) {
        res.status(400).json({ error: 'Invalid room link' });
        return;
      }
      const targetSlug = slugCheck.data;
      const bodyRaw = typeof req.body?.body === 'string' ? req.body.body : '';
      const msgType = req.body?.type === 'media' ? 'media' : 'text';
      if (!bodyRaw.trim() || bodyRaw.length > 4000) {
        res.status(400).json({ error: 'Message content is required (max 4000 chars).' });
        return;
      }

      const [roomRows] = await pool.query<RowDataPacket[]>(
        'SELECT id, slug, name FROM rooms WHERE slug = ? LIMIT 1',
        [targetSlug]
      );
      if (roomRows.length === 0) {
        res.status(404).json({ error: 'Target chat not found.' });
        return;
      }
      const targetRoomId = Number(roomRows[0].id);
      const targetRoomName = String(roomRows[0].name);

      // Verify caller belongs to target room via room cookie OR Eco-Login identity
      let verified = await resolveVerifiedMember(
        targetSlug,
        extractTokenFromCookies(req.cookies, targetSlug)
      );
      if (!verified) {
        const ecoUser = extractEcoUserFromCookies(req.cookies);
        if (ecoUser) {
          const [matched] = await pool.query<RowDataPacket[]>(
            `SELECT id, name
             FROM members
             WHERE room_id = ? AND (email = ? OR spent_user_id = ?)
             ORDER BY id ASC LIMIT 1`,
            [targetRoomId, ecoUser.email, ecoUser.spentUserId]
          );
          if (matched.length > 0) {
            verified = {
              memberId: Number(matched[0].id),
              roomId: targetRoomId,
              roomSlug: targetSlug,
              deviceTokenHash: '',
              memberName: String(matched[0].name),
              roomName: targetRoomName,
            };
          }
        }
      }

      if (!verified) {
        res.status(403).json({ error: 'You are not a member of that chat.' });
        return;
      }

      const { message } = await createOrGetMessage({
        roomId: verified.roomId,
        memberId: verified.memberId,
        clientId: `fwd-${nanoid(12)}`,
        body: bodyRaw,
        type: msgType,
      });

      if (hooks.onMessageForwarded) {
        await hooks.onMessageForwarded({
          slug: verified.roomSlug,
          roomId: verified.roomId,
          roomName: verified.roomName,
          senderId: verified.memberId,
          senderName: verified.memberName,
          messageId: message.id,
          body: bodyRaw,
          type: msgType,
        });
      }

      res.status(201).json({ ok: true, message });
    })
  );

  // Admin: remove a member from a group (blocked on private 1-to-1 chats)
  router.delete(
    '/:slug/members/:memberId',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const targetId = Number(req.params.memberId);
      if (!Number.isFinite(targetId) || targetId <= 0) {
        res.status(400).json({ error: 'Invalid member ID' });
        return;
      }
      if (targetId === auth.memberId) {
        res.status(400).json({ error: 'You cannot remove yourself from here.' });
        return;
      }

      try {
        const result = await withTransaction(async (conn) => {
          const [roomRows] = await conn.query<RowDataPacket[]>(
            'SELECT id, slug, room_type, max_members, creator_member_id FROM rooms WHERE id = ? FOR UPDATE',
            [auth.roomId]
          );
          if (roomRows.length === 0) throw new Error('ROOM_NOT_FOUND');
          const roomRow = roomRows[0];
          if (String(roomRow.room_type) === 'direct') throw new Error('DIRECT_FORBIDDEN');

          let creatorId =
            roomRow.creator_member_id !== null && roomRow.creator_member_id !== undefined
              ? Number(roomRow.creator_member_id)
              : null;
          if (creatorId === null) {
            const [first] = await conn.query<RowDataPacket[]>(
              'SELECT id FROM members WHERE room_id = ? ORDER BY id ASC LIMIT 1',
              [auth.roomId]
            );
            creatorId = first[0] ? Number(first[0].id) : null;
          }
          if (creatorId !== auth.memberId) throw new Error('NOT_ADMIN');

          const [targetRows] = await conn.query<RowDataPacket[]>(
            'SELECT id, name FROM members WHERE id = ? AND room_id = ? LIMIT 1',
            [targetId, auth.roomId]
          );
          if (targetRows.length === 0) throw new Error('MEMBER_NOT_FOUND');
          const targetName = String(targetRows[0].name);

          await conn.query('DELETE FROM members WHERE id = ? AND room_id = ?', [
            targetId,
            auth.roomId,
          ]);

          const [cntRows] = await conn.query<RowDataPacket[]>(
            'SELECT COUNT(*) AS cnt FROM members WHERE room_id = ?',
            [auth.roomId]
          );
          const memberCount = Number(cntRows[0].cnt);
          const maxMembers = Number(roomRow.max_members || 20);

          const sysBody = encryptMessageBody(`${auth.memberName} removed ${targetName}`);
          const [sysRes] = await conn.query<ResultSetHeader>(
            `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
             VALUES (?, ?, ?, ?, ?, ?, 'system')`,
            [
              auth.roomId,
              auth.memberId,
              `sys-rem-${nanoid(10)}`,
              sysBody.bodyEnc,
              sysBody.iv,
              sysBody.tag,
            ]
          );

          return {
            removedName: targetName,
            memberCount,
            maxMembers,
            allowExtraMembers: maxMembers > Math.max(DEFAULT_MAX_MEMBERS, memberCount),
            systemMessageId: sysRes.insertId,
          };
        });

        if (hooks.onRoomUpdated) {
          await hooks.onRoomUpdated(
            auth.roomSlug,
            {
              maxMembers: result.maxMembers,
              allowExtraMembers: result.allowExtraMembers,
              memberCount: result.memberCount,
            },
            result.systemMessageId
          );
        }

        res.json({ ok: true, removedId: targetId, memberCount: result.memberCount });
      } catch (err) {
        if (err instanceof Error && err.message === 'NOT_ADMIN') {
          res.status(403).json({ error: 'Only the group admin can remove members.' });
          return;
        }
        if (err instanceof Error && err.message === 'DIRECT_FORBIDDEN') {
          res.status(403).json({ error: 'Cannot remove members from a private 1-to-1 chat.' });
          return;
        }
        if (err instanceof Error && err.message === 'MEMBER_NOT_FOUND') {
          res.status(404).json({ error: 'Member not found in this group.' });
          return;
        }
        if (err instanceof Error && err.message === 'ROOM_NOT_FOUND') {
          res.status(404).json({ error: 'Room not found.' });
          return;
        }
        throw err;
      }
    })
  );

  // Admin: add/invite a member by email to a group (blocked on private 1-to-1 chats)
  router.post(
    '/:slug/members',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const rawEmail = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
      if (!rawEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
        res.status(400).json({ error: 'Enter a valid email address.' });
        return;
      }

      const [roomRows] = await pool.query<RowDataPacket[]>(
        'SELECT id, slug, room_type, creator_member_id FROM rooms WHERE id = ? LIMIT 1',
        [auth.roomId]
      );
      if (roomRows.length === 0) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }
      if (String(roomRows[0].room_type) === 'direct') {
        res.status(403).json({ error: 'Cannot add members to a private 1-to-1 chat.' });
        return;
      }
      let creatorId =
        roomRows[0].creator_member_id !== null && roomRows[0].creator_member_id !== undefined
          ? Number(roomRows[0].creator_member_id)
          : null;
      if (creatorId === null) {
        const [first] = await pool.query<RowDataPacket[]>(
          'SELECT id FROM members WHERE room_id = ? ORDER BY id ASC LIMIT 1',
          [auth.roomId]
        );
        creatorId = first[0] ? Number(first[0].id) : null;
      }
      if (creatorId !== auth.memberId) {
        res.status(403).json({ error: 'Only the group admin can add members.' });
        return;
      }

      const [already] = await pool.query<RowDataPacket[]>(
        'SELECT id FROM members WHERE room_id = ? AND email = ? LIMIT 1',
        [auth.roomId, rawEmail]
      );
      if (already.length > 0) {
        res.status(409).json({ error: 'This email is already in the group.' });
        return;
      }

      const ecoUser = extractEcoUserFromCookies(req.cookies);
      const token = nanoid(24);
      await pool.query(
        `INSERT INTO room_invites (room_id, invited_email, invited_by_email, invite_token)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE invite_token = VALUES(invite_token), accepted_at = NULL`,
        [auth.roomId, rawEmail, ecoUser?.email ?? null, token]
      );

      const sysBody = encryptMessageBody(`${auth.memberName} invited ${rawEmail} to the group`);
      await pool.query(
        `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
         VALUES (?, ?, ?, ?, ?, ?, 'system')`,
        [auth.roomId, auth.memberId, `sys-add-${nanoid(10)}`, sysBody.bodyEnc, sysBody.iv, sysBody.tag]
      );

      const shareUrl = `${config.APP_URL.replace(/\/$/, '')}/i/${token}`;
      const emailRes = await sendDuoInviteEmail({
        toEmail: rawEmail,
        inviterName: auth.memberName,
        roomName: auth.roomName,
        roomType: 'group',
        inviteUrl: shareUrl,
      });

      res.status(201).json({
        ok: true,
        invitedEmail: rawEmail,
        shareUrl,
        emailSent: emailRes.sent,
      });
    })
  );

  // Admin: add, change, or remove the group password anytime
  router.patch(
    '/:slug/password',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const enabled = Boolean(req.body?.enabled);
      const newPassword = typeof req.body?.password === 'string' ? req.body.password : '';

      const [roomRows] = await pool.query<RowDataPacket[]>(
        'SELECT id, room_type, creator_member_id FROM rooms WHERE id = ? LIMIT 1',
        [auth.roomId]
      );
      if (roomRows.length === 0) {
        res.status(404).json({ error: 'Room not found.' });
        return;
      }
      if (String(roomRows[0].room_type) === 'direct') {
        res.status(403).json({ error: 'Private 1-to-1 chats do not use join passwords.' });
        return;
      }
      let creatorId =
        roomRows[0].creator_member_id !== null && roomRows[0].creator_member_id !== undefined
          ? Number(roomRows[0].creator_member_id)
          : null;
      if (creatorId === null) {
        const [first] = await pool.query<RowDataPacket[]>(
          'SELECT id FROM members WHERE room_id = ? ORDER BY id ASC LIMIT 1',
          [auth.roomId]
        );
        creatorId = first[0] ? Number(first[0].id) : null;
      }
      if (creatorId !== auth.memberId) {
        res.status(403).json({ error: 'Only the group admin can change the group password.' });
        return;
      }

      if (enabled && newPassword.length < 4) {
        res.status(400).json({ error: 'Password must be at least 4 characters.' });
        return;
      }

      const secretForHash = enabled ? newPassword : nanoid(32);
      const passwordHash = await argon2.hash(secretForHash, {
        type: argon2.argon2id,
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1,
      });

      await pool.query('UPDATE rooms SET password_hash = ?, password_enabled = ? WHERE id = ?', [
        passwordHash,
        enabled ? 1 : 0,
        auth.roomId,
      ]);

      const sysBody = encryptMessageBody(
        enabled
          ? `${auth.memberName} updated the group password`
          : `${auth.memberName} removed the group password`
      );
      await pool.query(
        `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
         VALUES (?, ?, ?, ?, ?, ?, 'system')`,
        [auth.roomId, auth.memberId, `sys-pwd-${nanoid(10)}`, sysBody.bodyEnc, sysBody.iv, sysBody.tag]
      );

      res.json({ ok: true, passwordEnabled: enabled });
    })
  );

  // Any member can rename the AI assistant in a group chat
  router.patch(
    '/:slug/ai-name',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const rawName = typeof req.body?.aiName === 'string' ? req.body.aiName.trim() : '';
      const aiName = rawName.slice(0, 40);
      if (!aiName) {
        res.status(400).json({ error: 'AI name cannot be empty.' });
        return;
      }

      const [roomRows] = await pool.query<RowDataPacket[]>(
        'SELECT id, slug, room_type FROM rooms WHERE id = ? LIMIT 1',
        [auth.roomId]
      );
      if (roomRows.length === 0) {
        res.status(404).json({ error: 'Room not found.' });
        return;
      }

      await pool.query('UPDATE rooms SET ai_name = ? WHERE id = ?', [aiName, auth.roomId]);

      const sysBody = encryptMessageBody(`${auth.memberName} named the AI "${aiName}"`);
      const [sysRes] = await pool.query<ResultSetHeader>(
        `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
         VALUES (?, ?, ?, ?, ?, ?, 'system')`,
        [auth.roomId, auth.memberId, `sys-ainame-${nanoid(10)}`, sysBody.bodyEnc, sysBody.iv, sysBody.tag]
      );

      if (hooks.onRoomUpdated) {
        await hooks.onRoomUpdated(auth.roomSlug, { aiName }, sysRes.insertId);
      }

      res.json({ ok: true, aiName });
    })
  );

  // Admin-only: customize the AI's role/persona prompt for a specific group chat
  router.patch(
    '/:slug/ai-prompt',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const rawPrompt = typeof req.body?.aiPrompt === 'string' ? req.body.aiPrompt.trim() : '';
      if (rawPrompt.length > 400) {
        res.status(400).json({ error: 'AI role prompt must be 400 characters or fewer.' });
        return;
      }
      const aiPrompt = rawPrompt.length > 0 ? rawPrompt : null;

      const [roomRows] = await pool.query<RowDataPacket[]>(
        'SELECT id, slug, room_type, creator_member_id FROM rooms WHERE id = ? LIMIT 1',
        [auth.roomId]
      );
      if (roomRows.length === 0) {
        res.status(404).json({ error: 'Room not found.' });
        return;
      }
      if (String(roomRows[0].room_type) === 'direct') {
        res.status(403).json({ error: 'Custom AI role prompts are only for group chats.' });
        return;
      }

      let creatorId =
        roomRows[0].creator_member_id !== null && roomRows[0].creator_member_id !== undefined
          ? Number(roomRows[0].creator_member_id)
          : null;
      if (creatorId === null) {
        const [first] = await pool.query<RowDataPacket[]>(
          'SELECT id FROM members WHERE room_id = ? ORDER BY id ASC LIMIT 1',
          [auth.roomId]
        );
        creatorId = first[0] ? Number(first[0].id) : null;
      }
      if (creatorId !== auth.memberId) {
        res.status(403).json({ error: 'Only the group admin can update the AI role prompt.' });
        return;
      }

      await pool.query('UPDATE rooms SET ai_prompt = ? WHERE id = ?', [aiPrompt, auth.roomId]);

      const sysBody = encryptMessageBody(
        aiPrompt
          ? `${auth.memberName} updated the AI role prompt`
          : `${auth.memberName} reset the AI role prompt to default`
      );
      const [sysRes] = await pool.query<ResultSetHeader>(
        `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
         VALUES (?, ?, ?, ?, ?, ?, 'system')`,
        [
          auth.roomId,
          auth.memberId,
          `sys-aiprompt-${nanoid(10)}`,
          sysBody.bodyEnc,
          sysBody.iv,
          sysBody.tag,
        ]
      );

      if (hooks.onRoomUpdated) {
        await hooks.onRoomUpdated(auth.roomSlug, { aiPrompt }, sysRes.insertId);
      }

      res.json({ ok: true, aiPrompt });
    })
  );

  router.patch(
    '/:slug/preferences',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const parsed = preferencesSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid preferences' });
        return;
      }
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      const { lockMode, isPinned, isMuted, pin } = parsed.data;

      if (lockMode !== undefined) {
        const normalizedTarget: LockMode = lockMode === 'always' ? 'always' : 'never';

        if (normalizedTarget === 'always') {
          if (!ecoUser) {
            res
              .status(401)
              .json({ error: 'Please sign in with Spent App to lock chats with a PIN.' });
            return;
          }
          const [pinRows] = await pool.query<RowDataPacket[]>(
            'SELECT id FROM user_lock_pins WHERE owner_email = ? LIMIT 1',
            [ecoUser.email]
          );
          if (pinRows.length === 0) {
            res.status(409).json({
              error: 'Create a Chat Lock PIN first.',
              code: 'PIN_REQUIRED',
            });
            return;
          }
        } else {
          // Unlocking: if currently locked for this user and they have a PIN, verify it
          const [currPref] = await pool.query<RowDataPacket[]>(
            'SELECT lock_mode FROM member_preferences WHERE room_id = ? AND member_id = ? LIMIT 1',
            [auth.roomId, auth.memberId]
          );
          const wasLocked = String(currPref[0]?.lock_mode || 'never') === 'always';
          if (wasLocked && ecoUser) {
            const [pinRows] = await pool.query<RowDataPacket[]>(
              'SELECT pin_hash FROM user_lock_pins WHERE owner_email = ? LIMIT 1',
              [ecoUser.email]
            );
            if (pinRows.length > 0) {
              if (!pin || !/^\d{4,6}$/.test(pin)) {
                res.status(401).json({
                  error: 'Enter your Chat Lock PIN to unlock this chat.',
                  code: 'PIN_VERIFY_REQUIRED',
                });
                return;
              }
              const okPin = await argon2.verify(String(pinRows[0].pin_hash), pin);
              if (!okPin) {
                res.status(401).json({ error: 'Incorrect PIN.' });
                return;
              }
            }
          }
        }
      }

      const nextLockMode: LockMode | null =
        lockMode === undefined ? null : lockMode === 'always' ? 'always' : 'never';

      await pool.query(
        `INSERT INTO member_preferences (room_id, member_id, owner_email, lock_mode, is_pinned, is_muted)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           owner_email = COALESCE(VALUES(owner_email), owner_email),
           lock_mode = COALESCE(?, lock_mode),
           is_pinned = COALESCE(?, is_pinned),
           is_muted = COALESCE(?, is_muted)`,
        [
          auth.roomId,
          auth.memberId,
          ecoUser?.email ?? null,
          nextLockMode ?? 'never',
          isPinned ? 1 : 0,
          isMuted ? 1 : 0,
          nextLockMode,
          isPinned !== undefined ? (isPinned ? 1 : 0) : null,
          isMuted !== undefined ? (isMuted ? 1 : 0) : null,
        ]
      );

      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT lock_mode, is_pinned, is_muted FROM member_preferences WHERE room_id = ? AND member_id = ? LIMIT 1',
        [auth.roomId, auth.memberId]
      );
      const finalLockMode = (rows[0]?.lock_mode ? String(rows[0].lock_mode) : 'never') as LockMode;

      res.json({
        ok: true,
        lockMode: finalLockMode,
        isLocked: computeIsLocked(finalLockMode),
        isPinned: Boolean(rows[0]?.is_pinned),
        isMuted: Boolean(rows[0]?.is_muted),
      });
    })
  );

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
