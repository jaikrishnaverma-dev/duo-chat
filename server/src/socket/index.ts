import http from 'node:http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import cookie from 'cookie';
import { z } from 'zod';
import { RowDataPacket } from 'mysql2/promise';
import { config } from '../config/env.js';
import { pool } from '../db/pool.js';
import { extractTokenFromCookies, resolveVerifiedMember } from '../middleware/auth.js';
import { createOrGetMessage, getMessageById } from '../services/messages.js';
import { answerInlineAiMention, answerSoloCompanion } from '../services/ai.js';
import { decryptMessageBody, encryptMessageBody } from '../utils/crypto.js';

interface SocketAuthData {
  memberId: number;
  roomId: number;
  roomSlug: string;
  memberName: string;
  roomName: string;
  focused: boolean;
}

const sendSchema = z.object({
  clientId: z.string().min(4).max(64),
  body: z.string().min(1).max(8000),
  type: z.enum(['text', 'media']).default('text'),
  replyTo: z.number().int().positive().nullable().optional(),
});

const editSchema = z.object({
  messageId: z.number().int().positive(),
  body: z.string().trim().min(1).max(8000),
});

const deleteSchema = z.object({
  messageId: z.number().int().positive(),
});

const reactionSchema = z.object({
  messageId: z.number().int().positive(),
  emoji: z.string().min(1).max(16),
});

const readSchema = z.object({
  upToMessageId: z.number().int().positive(),
});

const presenceSchema = z.object({
  focused: z.boolean(),
});

export interface SocketManager {
  io: SocketIOServer;
  emitRoomDeleted: (slug: string) => void;
  emitPartnerJoined: (slug: string, partner: { id: number; name: string }, systemMessageId?: number) => Promise<void>;
  emitRoomUpdated: (
    slug: string,
    update: {
      maxMembers?: number;
      allowExtraMembers?: boolean;
      memberCount?: number;
      aiName?: string;
      aiPrompt?: string | null;
    },
    systemMessageId?: number
  ) => Promise<void>;
  markMemberUnfocused: (roomId: number, memberId: number) => void;
  hasFocusedSocket: (roomId: number, memberId: number) => boolean;
  emitForwardedMessage: (params: {
    slug: string;
    roomId: number;
    roomName: string;
    senderId: number;
    senderName: string;
    messageId: number;
    body: string;
    type: 'text' | 'media';
  }) => Promise<void>;
}

export type OnPushTrigger = (params: {
  roomId: number;
  roomSlug: string;
  roomName: string;
  messageId: number;
  senderId: number;
  senderName: string;
  recipientId: number;
  body: string;
  type: string;
}) => Promise<void>;

export type OnRingTrigger = (params: {
  roomSlug: string;
  roomName: string;
  senderName: string;
  recipientId: number;
}) => Promise<{ sent: number; failed: number }>;

export function setupSocketServer(
  httpServer: http.Server,
  onPushTrigger?: OnPushTrigger,
  onRingTrigger?: OnRingTrigger
): SocketManager {
  const allowedOrigins = config.CLIENT_ORIGIN.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
    pingInterval: 10_000,
    pingTimeout: 8_000,
  });

  // Track roomId -> memberId -> Set<socketId>
  const activeMembers = new Map<number, Map<number, Set<string>>>();
  const socketFocus = new Map<string, boolean>();
  const lastRingAt = new Map<string, number>();

  interface ActiveCallState {
    callId: string;
    mode: 'audio' | 'video';
    startedByMemberId: number;
    startedByName: string;
    startedAt: number;
    // memberId -> { name, socketId }
    participants: Map<number, { name: string; socketId: string }>;
  }
  const activeCalls = new Map<number, ActiveCallState>();

  function serializeCallState(call: ActiveCallState | undefined) {
    if (!call) return null;
    return {
      callId: call.callId,
      mode: call.mode,
      startedByMemberId: call.startedByMemberId,
      startedByName: call.startedByName,
      startedAt: call.startedAt,
      participants: Array.from(call.participants.entries()).map(([id, info]) => ({
        memberId: id,
        name: info.name,
      })),
    };
  }

  function addPresence(roomId: number, memberId: number, socketId: string, focused: boolean) {
    let roomMap = activeMembers.get(roomId);
    if (!roomMap) {
      roomMap = new Map();
      activeMembers.set(roomId, roomMap);
    }
    let sockets = roomMap.get(memberId);
    if (!sockets) {
      sockets = new Set();
      roomMap.set(memberId, sockets);
    }
    sockets.add(socketId);
    socketFocus.set(socketId, focused);
  }

  function removePresence(roomId: number, memberId: number, socketId: string): boolean {
    socketFocus.delete(socketId);
    const roomMap = activeMembers.get(roomId);
    if (!roomMap) return false;
    const sockets = roomMap.get(memberId);
    if (!sockets) return false;
    sockets.delete(socketId);
    if (sockets.size === 0) {
      roomMap.delete(memberId);
      if (roomMap.size === 0) {
        activeMembers.delete(roomId);
      }
      return true; // went completely offline
    }
    return false;
  }

  function getOnlineMemberIds(roomId: number): number[] {
    const roomMap = activeMembers.get(roomId);
    if (!roomMap) return [];
    return Array.from(roomMap.keys());
  }

  function hasFocusedSocket(roomId: number, memberId: number): boolean {
    const sockets = activeMembers.get(roomId)?.get(memberId);
    if (!sockets || sockets.size === 0) return false;
    for (const sid of sockets) {
      if (socketFocus.get(sid)) return true;
    }
    return false;
  }

  function isMemberOnline(roomId: number, memberId: number): boolean {
    const sockets = activeMembers.get(roomId)?.get(memberId);
    return Boolean(sockets && sockets.size > 0);
  }

  async function getOtherMemberIds(roomId: number, myId: number): Promise<number[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id FROM members WHERE room_id = ? AND id <> ? ORDER BY id ASC',
      [roomId, myId]
    );
    return rows.map((r) => Number(r.id));
  }

  io.use(async (socket, next) => {
    try {
      const cookies = cookie.parse(socket.handshake.headers.cookie || '');
      const slug =
        typeof socket.handshake.auth?.slug === 'string'
          ? socket.handshake.auth.slug
          : typeof socket.handshake.query?.slug === 'string'
            ? socket.handshake.query.slug
            : undefined;

      const token = extractTokenFromCookies(cookies, slug);
      const verified = await resolveVerifiedMember(token, slug);
      if (!verified) {
        next(new Error('Unauthorized'));
        return;
      }

      socket.data.auth = {
        memberId: verified.memberId,
        roomId: verified.roomId,
        roomSlug: verified.roomSlug,
        memberName: verified.memberName,
        roomName: verified.roomName,
        focused: true,
      } satisfies SocketAuthData;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const auth = socket.data.auth as SocketAuthData;
    const roomChannel = `room:${auth.roomSlug}`;

    socket.on('join_room', async (payload: { focused?: boolean } | undefined, ack?: (res: unknown) => void) => {
      try {
        const focused = typeof payload?.focused === 'boolean' ? payload.focused : true;
        await socket.join(roomChannel);
        addPresence(auth.roomId, auth.memberId, socket.id, focused);

        await pool.query('UPDATE members SET last_seen_at = NOW(3) WHERE id = ?', [auth.memberId]);

        // Mark partner's undelivered messages as delivered
        const [undelivered] = await pool.query<RowDataPacket[]>(
          `SELECT m.id
           FROM messages m
           LEFT JOIN receipts r ON r.message_id = m.id AND r.member_id = ?
           WHERE m.room_id = ? AND m.member_id <> ? AND (r.delivered_at IS NULL)`,
          [auth.memberId, auth.roomId, auth.memberId]
        );

        if (undelivered.length > 0) {
          const now = new Date();
          const values = undelivered.map((u) => [Number(u.id), auth.memberId, now]);
          await pool.query(
            `INSERT INTO receipts (message_id, member_id, delivered_at)
             VALUES ?
             ON DUPLICATE KEY UPDATE delivered_at = COALESCE(delivered_at, VALUES(delivered_at))`,
            [values]
          );
          io.to(roomChannel).emit('receipt:updated', {
            memberId: auth.memberId,
            messageIds: undelivered.map((u) => Number(u.id)),
            deliveredAt: now.toISOString(),
          });
        }

        const [memberRows] = await pool.query<RowDataPacket[]>(
          'SELECT id, name, joined_at, last_seen_at FROM members WHERE room_id = ? ORDER BY id ASC',
          [auth.roomId]
        );

        const me = memberRows.find((m) => Number(m.id) === auth.memberId) || null;
        const partnerRow = memberRows.find((m) => Number(m.id) !== auth.memberId) || null;

        socket.to(roomChannel).emit('presence:update', {
          memberId: auth.memberId,
          online: true,
          focused,
          lastSeenAt: new Date().toISOString(),
        });

        const members = memberRows.map((m) => ({
          id: Number(m.id),
          name: String(m.name),
          joinedAt: m.joined_at ? new Date(m.joined_at).toISOString() : undefined,
          lastSeenAt: m.last_seen_at ? new Date(m.last_seen_at).toISOString() : null,
        }));

        ack?.({
          ok: true,
          onlineMemberIds: getOnlineMemberIds(auth.roomId),
          activeCall: serializeCallState(activeCalls.get(auth.roomId)),
          me: me ? { id: Number(me.id), name: String(me.name) } : null,
          partner: partnerRow
            ? {
                id: Number(partnerRow.id),
                name: String(partnerRow.name),
                lastSeenAt: partnerRow.last_seen_at
                  ? new Date(partnerRow.last_seen_at).toISOString()
                  : null,
              }
            : null,
          members,
        });
      } catch (err) {
        console.error('[socket] join_room error:', err);
        ack?.({ ok: false, error: 'Failed to join room' });
      }
    });

    socket.on('message:send', async (payload: unknown, ack?: (res: unknown) => void) => {
      try {
        const parsed = sendSchema.safeParse(payload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid message payload' });
          return;
        }

        const { clientId, body, type, replyTo } = parsed.data;
        const { message, created } = await createOrGetMessage({
          roomId: auth.roomId,
          memberId: auth.memberId,
          clientId,
          body,
          type,
          replyTo: replyTo ?? null,
        });

        if (created) {
          const otherIds = await getOtherMemberIds(auth.roomId, auth.memberId);
          const onlineOtherIds = otherIds.filter((rid) => isMemberOnline(auth.roomId, rid));

          if (onlineOtherIds.length > 0) {
            const now = new Date();
            const receiptValues = onlineOtherIds.map((rid) => [message.id, rid, now]);
            await pool.query(
              `INSERT INTO receipts (message_id, member_id, delivered_at)
               VALUES ?
               ON DUPLICATE KEY UPDATE delivered_at = COALESCE(delivered_at, VALUES(delivered_at))`,
              [receiptValues]
            );
            message.receipt = {
              deliveredAt: now.toISOString(),
              readAt: null,
            };
          }

          io.to(roomChannel).emit('message:new', { message });

          if (onPushTrigger) {
            for (const rid of otherIds) {
              if (!hasFocusedSocket(auth.roomId, rid)) {
                onPushTrigger({
                  roomId: auth.roomId,
                  roomSlug: auth.roomSlug,
                  roomName: auth.roomName,
                  messageId: message.id,
                  senderId: auth.memberId,
                  senderName: auth.memberName,
                  recipientId: rid,
                  body,
                  type,
                }).catch((err) => console.error('[push] trigger error:', err));
              }
            }
          }
        }

        ack?.({ ok: true, message });

        // Inline @ai (or @<aiName>) trigger OR solo-mode companion reply when only 1 person is online
        if (created && type === 'text' && !clientId.startsWith('ai-')) {
          const [roomAiRows] = await pool.query<RowDataPacket[]>(
            'SELECT ai_name, ai_prompt FROM rooms WHERE id = ? LIMIT 1',
            [auth.roomId]
          );
          const aiName = String(roomAiRows[0]?.ai_name || 'Duo AI').trim() || 'Duo AI';
          const aiPrompt = roomAiRows[0]?.ai_prompt ? String(roomAiRows[0].ai_prompt) : null;
          const escapedAi = aiName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const mentionRegex = new RegExp(`^@(?:ai|${escapedAi})(?:\\s+([\\s\\S]*))?$`, 'i');

          const trimmed = body.trim();
          const mentionMatch = trimmed.match(mentionRegex);
          const onlineIds = getOnlineMemberIds(auth.roomId);
          const isSoloOnline =
            onlineIds.length <= 1 && (onlineIds.length === 0 || onlineIds[0] === auth.memberId);

          if (mentionMatch || isSoloOnline) {
            const question = mentionMatch ? (mentionMatch[1] || '').trim() : trimmed;
            const contextLimit = mentionMatch ? 6 : 12;
            (async () => {
              // Broadcast dedicated "AI is thinking" indicator to everyone in the room
              io.to(roomChannel).emit('ai:thinking', {
                thinking: true,
                aiName,
                askerName: auth.memberName,
              });
              let aiErrorNotice: string | undefined;
              try {
                let taggedMessage: { senderName: string; text: string } | null = null;
                if (message.replyTo) {
                  const [tagRows] = await pool.query<RowDataPacket[]>(
                    `SELECT m.body_enc, m.iv, m.tag, m.type, m.media_caption, m.client_id, mb.name AS sender_name
                     FROM messages m
                     INNER JOIN members mb ON mb.id = m.member_id
                     WHERE m.id = ? AND m.room_id = ? AND m.deleted_at IS NULL
                     LIMIT 1`,
                    [message.replyTo, auth.roomId]
                  );
                  if (tagRows.length > 0) {
                    const tr = tagRows[0];
                    let tagText = '';
                    try {
                      tagText = decryptMessageBody(tr.body_enc, tr.iv, tr.tag);
                    } catch {
                      tagText = '';
                    }
                    if (!tagText && tr.media_caption) {
                      tagText = String(tr.media_caption);
                    }
                    if (tagText.trim()) {
                      taggedMessage = {
                        senderName: String(tr.client_id || '').startsWith('ai-')
                          ? aiName
                          : String(tr.sender_name || 'Member'),
                        text: tagText.slice(0, 2000),
                      };
                    }
                  }
                }

                const [ctxRows] = await pool.query<RowDataPacket[]>(
                  `SELECT m.body_enc, m.iv, m.tag, m.client_id, mb.name AS sender_name
                   FROM messages m
                   INNER JOIN members mb ON mb.id = m.member_id
                   WHERE m.room_id = ? AND m.type = 'text' AND m.deleted_at IS NULL AND m.id < ?
                   ORDER BY m.id DESC
                   LIMIT ?`,
                  [auth.roomId, message.id, contextLimit]
                );
                const recentLines = ctxRows.reverse().map((r) => {
                  try {
                    const txt = decryptMessageBody(r.body_enc, r.iv, r.tag);
                    const who = String(r.client_id || '').startsWith('ai-')
                      ? aiName
                      : String(r.sender_name);
                    return `${who}: ${txt.slice(0, 250)}`;
                  } catch {
                    return '';
                  }
                }).filter(Boolean);

                let aiAnswer: string | null = null;
                if (mentionMatch) {
                  aiAnswer = await answerInlineAiMention({
                    roomId: auth.roomId,
                    aiName,
                    aiPrompt,
                    askerName: auth.memberName,
                    question,
                    recentLines,
                    taggedMessage,
                  });
                } else {
                  const solo = await answerSoloCompanion({
                    roomId: auth.roomId,
                    aiName,
                    aiPrompt,
                    askerName: auth.memberName,
                    userMessage: question,
                    recentLines,
                    taggedMessage,
                  });
                  aiAnswer = solo.text;
                  aiErrorNotice = solo.error;
                }

                if (!aiAnswer) return;

                const { message: aiMessage } = await createOrGetMessage({
                  roomId: auth.roomId,
                  memberId: auth.memberId,
                  clientId: `ai-${message.id}`,
                  body: aiAnswer,
                  type: 'text',
                  replyTo: message.id,
                });
                io.to(roomChannel).emit('message:new', { message: aiMessage });
              } catch (aiErr) {
                console.error('[ai] inline/solo @ai error:', aiErr);
                aiErrorNotice = `${aiName} failed to respond. Please try again.`;
              } finally {
                io.to(roomChannel).emit('ai:thinking', {
                  thinking: false,
                  aiName,
                  ...(aiErrorNotice ? { error: aiErrorNotice } : {}),
                });
              }
            })();
          }
        }
      } catch (err) {
        console.error('[socket] message:send error:', err);
        ack?.({ ok: false, error: 'Failed to send message' });
      }
    });

    socket.on('message:edit', async (payload: unknown, ack?: (res: unknown) => void) => {
      try {
        const parsed = editSchema.safeParse(payload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid edit payload' });
          return;
        }
        const { messageId, body } = parsed.data;
        const [rows] = await pool.query<RowDataPacket[]>(
          'SELECT id, member_id, deleted_at, type FROM messages WHERE id = ? AND room_id = ? LIMIT 1',
          [messageId, auth.roomId]
        );
        if (rows.length === 0) {
          ack?.({ ok: false, error: 'Message not found' });
          return;
        }
        if (Number(rows[0].member_id) !== auth.memberId) {
          ack?.({ ok: false, error: 'You can only edit your own messages' });
          return;
        }
        if (rows[0].deleted_at || rows[0].type !== 'text') {
          ack?.({ ok: false, error: 'Message cannot be edited' });
          return;
        }

        const enc = encryptMessageBody(body);
        await pool.query(
          'UPDATE messages SET body_enc = ?, iv = ?, tag = ?, edited_at = NOW(3) WHERE id = ?',
          [enc.bodyEnc, enc.iv, enc.tag, messageId]
        );

        const updated = await getMessageById(messageId, auth.roomId, auth.memberId);
        if (updated) {
          io.to(roomChannel).emit('message:updated', { message: updated });
        }
        ack?.({ ok: true, message: updated });
      } catch (err) {
        console.error('[socket] message:edit error:', err);
        ack?.({ ok: false, error: 'Failed to edit message' });
      }
    });

    socket.on('message:delete', async (payload: unknown, ack?: (res: unknown) => void) => {
      try {
        const parsed = deleteSchema.safeParse(payload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid delete payload' });
          return;
        }
        const { messageId } = parsed.data;
        const [rows] = await pool.query<RowDataPacket[]>(
          'SELECT id, member_id FROM messages WHERE id = ? AND room_id = ? LIMIT 1',
          [messageId, auth.roomId]
        );
        if (rows.length === 0) {
          ack?.({ ok: false, error: 'Message not found' });
          return;
        }
        if (Number(rows[0].member_id) !== auth.memberId) {
          ack?.({ ok: false, error: 'You can only delete your own messages' });
          return;
        }

        const tombstone = encryptMessageBody('');
        const now = new Date();
        await pool.query(
          'UPDATE messages SET body_enc = ?, iv = ?, tag = ?, deleted_at = ? WHERE id = ?',
          [tombstone.bodyEnc, tombstone.iv, tombstone.tag, now, messageId]
        );

        const deletedAt = now.toISOString();
        io.to(roomChannel).emit('message:deleted', { messageId, deletedAt });
        ack?.({ ok: true, messageId, deletedAt });
      } catch (err) {
        console.error('[socket] message:delete error:', err);
        ack?.({ ok: false, error: 'Failed to delete message' });
      }
    });

    socket.on('reaction:toggle', async (payload: unknown, ack?: (res: unknown) => void) => {
      try {
        const parsed = reactionSchema.safeParse(payload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid reaction payload' });
          return;
        }
        const { messageId, emoji } = parsed.data;

        const [msgCheck] = await pool.query<RowDataPacket[]>(
          'SELECT id FROM messages WHERE id = ? AND room_id = ? AND deleted_at IS NULL LIMIT 1',
          [messageId, auth.roomId]
        );
        if (msgCheck.length === 0) {
          ack?.({ ok: false, error: 'Message not found' });
          return;
        }

        const [existing] = await pool.query<RowDataPacket[]>(
          'SELECT id FROM reactions WHERE message_id = ? AND member_id = ? AND emoji = ? LIMIT 1',
          [messageId, auth.memberId, emoji]
        );

        if (existing.length > 0) {
          await pool.query('DELETE FROM reactions WHERE id = ?', [existing[0].id]);
        } else {
          await pool.query(
            'INSERT INTO reactions (message_id, member_id, emoji) VALUES (?, ?, ?)',
            [messageId, auth.memberId, emoji]
          );
        }

        const [reactionRows] = await pool.query<RowDataPacket[]>(
          'SELECT emoji, member_id AS memberId FROM reactions WHERE message_id = ? ORDER BY id ASC',
          [messageId]
        );
        const reactions = reactionRows.map((r) => ({
          emoji: String(r.emoji),
          memberId: Number(r.memberId),
        }));

        io.to(roomChannel).emit('reaction:updated', { messageId, reactions });
        ack?.({ ok: true, reactions });
      } catch (err) {
        console.error('[socket] reaction:toggle error:', err);
        ack?.({ ok: false, error: 'Failed to toggle reaction' });
      }
    });

    socket.on('typing:start', (ack?: (res: unknown) => void) => {
      socket.to(roomChannel).emit('typing:update', { memberId: auth.memberId, typing: true });
      ack?.({ ok: true });
    });

    socket.on('typing:stop', (ack?: (res: unknown) => void) => {
      socket.to(roomChannel).emit('typing:update', { memberId: auth.memberId, typing: false });
      ack?.({ ok: true });
    });

    socket.on('receipt:read', async (payload: unknown, ack?: (res: unknown) => void) => {
      try {
        const parsed = readSchema.safeParse(payload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid receipt payload' });
          return;
        }
        const { upToMessageId } = parsed.data;
        const [unreadRows] = await pool.query<RowDataPacket[]>(
          `SELECT m.id
           FROM messages m
           LEFT JOIN receipts r ON r.message_id = m.id AND r.member_id = ?
           WHERE m.room_id = ? AND m.member_id <> ? AND m.id <= ? AND r.read_at IS NULL`,
          [auth.memberId, auth.roomId, auth.memberId, upToMessageId]
        );

        if (unreadRows.length > 0) {
          const now = new Date();
          const values = unreadRows.map((u) => [Number(u.id), auth.memberId, now, now]);
          await pool.query(
            `INSERT INTO receipts (message_id, member_id, delivered_at, read_at)
             VALUES ?
             ON DUPLICATE KEY UPDATE
               delivered_at = COALESCE(delivered_at, VALUES(delivered_at)),
               read_at = COALESCE(read_at, VALUES(read_at))`,
            [values]
          );

          io.to(roomChannel).emit('receipt:updated', {
            memberId: auth.memberId,
            messageIds: unreadRows.map((u) => Number(u.id)),
            deliveredAt: now.toISOString(),
            readAt: now.toISOString(),
          });
        }

        ack?.({ ok: true });
      } catch (err) {
        console.error('[socket] receipt:read error:', err);
        ack?.({ ok: false, error: 'Failed to mark read' });
      }
    });

    socket.on('presence', async (payload: unknown, ack?: (res: unknown) => void) => {
      const parsed = presenceSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid presence payload' });
        return;
      }
      socketFocus.set(socket.id, parsed.data.focused);
      await pool
        .query('UPDATE members SET last_seen_at = NOW(3) WHERE id = ?', [auth.memberId])
        .catch(() => undefined);

      socket.to(roomChannel).emit('presence:update', {
        memberId: auth.memberId,
        online: true,
        focused: parsed.data.focused,
        lastSeenAt: new Date().toISOString(),
      });
      ack?.({ ok: true });
    });

    socket.on('ring:partner', async (ack?: (res: unknown) => void) => {
      try {
        const key = `${auth.roomId}:${auth.memberId}`;
        const now = Date.now();
        const prev = lastRingAt.get(key) || 0;
        const cooldownMs = 15_000;
        if (now - prev < cooldownMs) {
          const waitSec = Math.ceil((cooldownMs - (now - prev)) / 1000);
          ack?.({ ok: false, error: `Wait ${waitSec}s before ringing again` });
          return;
        }
        lastRingAt.set(key, now);

        const [partnerRows] = await pool.query<RowDataPacket[]>(
          'SELECT id, name FROM members WHERE room_id = ? AND id <> ? ORDER BY id ASC',
          [auth.roomId, auth.memberId]
        );
        if (partnerRows.length === 0) {
          ack?.({ ok: false, error: 'Partner has not joined yet' });
          return;
        }
        const partnerIds = partnerRows.map((r) => Number(r.id));
        const ringTargetLabel =
          partnerRows.length === 1 ? String(partnerRows[0].name) : 'the room';

        const { message } = await createOrGetMessage({
          roomId: auth.roomId,
          memberId: auth.memberId,
          clientId: `sys-ring-${auth.memberId}-${now}`,
          body: `${auth.memberName} rang ${ringTargetLabel}`,
          type: 'system',
        });

        io.to(roomChannel).emit('message:new', { message });

        const online = partnerIds.some((pid) => isMemberOnline(auth.roomId, pid));
        if (online) {
          socket.to(roomChannel).emit('ring:incoming', {
            fromMemberId: auth.memberId,
            fromName: auth.memberName,
            sentAt: new Date(now).toISOString(),
          });
        }

        let pushed = 0;
        if (onRingTrigger) {
          for (const pid of partnerIds) {
            if (!hasFocusedSocket(auth.roomId, pid)) {
              const pushRes = await onRingTrigger({
                roomSlug: auth.roomSlug,
                roomName: auth.roomName,
                senderName: auth.memberName,
                recipientId: pid,
              }).catch(() => ({ sent: 0, failed: 0 }));
              pushed += pushRes.sent;
            }
          }
        }

        ack?.({ ok: true, online, pushed, message });
      } catch (err) {
        console.error('[socket] ring:partner error:', err);
        ack?.({ ok: false, error: 'Could not ring partner' });
      }
    });

    socket.on(
      'ring:ack',
      async (
        payloadOrAck?: { status?: 'here' | 'declined' } | ((res: unknown) => void),
        maybeAck?: (res: unknown) => void
      ) => {
        const ack = typeof payloadOrAck === 'function' ? payloadOrAck : maybeAck;
        const status =
          typeof payloadOrAck === 'object' && payloadOrAck?.status === 'declined'
            ? 'declined'
            : 'here';

        try {
          const now = Date.now();
          const clientId =
            status === 'declined'
              ? `sys-ring-dec-${auth.memberId}-${now}`
              : `sys-ring-ack-${auth.memberId}-${now}`;
          const body =
            status === 'declined'
              ? `${auth.memberName} declined the ring`
              : `${auth.memberName} is here`;

          const { message } = await createOrGetMessage({
            roomId: auth.roomId,
            memberId: auth.memberId,
            clientId,
            body,
            type: 'system',
          });

          io.to(roomChannel).emit('message:new', { message });
          socket.to(roomChannel).emit('ring:acknowledged', {
            byMemberId: auth.memberId,
            byName: auth.memberName,
            status,
            sentAt: new Date(now).toISOString(),
          });

          ack?.({ ok: true, message });
        } catch (err) {
          console.error('[socket] ring:ack error:', err);
          ack?.({ ok: false, error: 'Could not acknowledge ring' });
        }
      }
    );

    // WebRTC Voice & Video Call Signaling (supports 1-to-1 and group mesh calls)
    socket.on(
      'call:start',
      async (
        payload: { mode?: 'audio' | 'video' },
        ack?: (res: unknown) => void
      ) => {
        try {
          const mode = payload?.mode === 'video' ? 'video' : 'audio';
          let call = activeCalls.get(auth.roomId);
          const isNewCall = !call;

          if (!call) {
            call = {
              callId: `call-${auth.roomId}-${Date.now()}`,
              mode,
              startedByMemberId: auth.memberId,
              startedByName: auth.memberName,
              startedAt: Date.now(),
              participants: new Map(),
            };
            activeCalls.set(auth.roomId, call);
          }

          call.participants.set(auth.memberId, {
            name: auth.memberName,
            socketId: socket.id,
          });

          const snapshot = serializeCallState(call);

          if (isNewCall) {
            const { message } = await createOrGetMessage({
              roomId: auth.roomId,
              memberId: auth.memberId,
              clientId: `sys-call-${auth.memberId}-${Date.now()}`,
              body: `${auth.memberName} started a ${mode === 'video' ? 'video' : 'voice'} call`,
              type: 'system',
            });
            io.to(roomChannel).emit('message:new', { message });

            socket.to(roomChannel).emit('call:incoming', {
              call: snapshot,
              fromMemberId: auth.memberId,
              fromName: auth.memberName,
              mode,
            });

            if (onRingTrigger) {
              const [partnerRows] = await pool.query<RowDataPacket[]>(
                'SELECT id FROM members WHERE room_id = ? AND id <> ?',
                [auth.roomId, auth.memberId]
              );
              for (const r of partnerRows) {
                const pid = Number(r.id);
                if (!hasFocusedSocket(auth.roomId, pid)) {
                  onRingTrigger({
                    roomSlug: auth.roomSlug,
                    roomName: auth.roomName,
                    senderName: `${auth.memberName} (${mode === 'video' ? 'Video Call' : 'Voice Call'})`,
                    recipientId: pid,
                  }).catch(() => undefined);
                }
              }
            }
          } else {
            socket.to(roomChannel).emit('call:peer_joined', {
              memberId: auth.memberId,
              name: auth.memberName,
              call: snapshot,
            });
          }

          io.to(roomChannel).emit('call:state', { call: snapshot });
          ack?.({ ok: true, call: snapshot });
        } catch (err) {
          console.error('[socket] call:start error:', err);
          ack?.({ ok: false, error: 'Could not start call' });
        }
      }
    );

    socket.on('call:join', (ack?: (res: unknown) => void) => {
      const call = activeCalls.get(auth.roomId);
      if (!call) {
        ack?.({ ok: false, error: 'Call has ended' });
        return;
      }
      call.participants.set(auth.memberId, {
        name: auth.memberName,
        socketId: socket.id,
      });
      const snapshot = serializeCallState(call);
      socket.to(roomChannel).emit('call:peer_joined', {
        memberId: auth.memberId,
        name: auth.memberName,
        call: snapshot,
      });
      io.to(roomChannel).emit('call:state', { call: snapshot });
      ack?.({ ok: true, call: snapshot });
    });

    socket.on(
      'call:signal',
      (payload: { toMemberId?: number; signal?: Record<string, unknown> }) => {
        const toMemberId = Number(payload?.toMemberId);
        if (!Number.isFinite(toMemberId) || !payload?.signal) return;
        const targetSockets = activeMembers.get(auth.roomId)?.get(toMemberId);
        if (!targetSockets) return;
        for (const sid of targetSockets) {
          io.to(sid).emit('call:signal', {
            fromMemberId: auth.memberId,
            fromName: auth.memberName,
            signal: payload.signal,
          });
        }
      }
    );

    socket.on('call:decline', () => {
      socket.to(roomChannel).emit('call:declined', {
        byMemberId: auth.memberId,
        byName: auth.memberName,
      });
    });

    const leaveCallForSocket = () => {
      const call = activeCalls.get(auth.roomId);
      if (!call) return;
      const entry = call.participants.get(auth.memberId);
      if (!entry || entry.socketId !== socket.id) return;

      call.participants.delete(auth.memberId);
      if (call.participants.size === 0) {
        activeCalls.delete(auth.roomId);
        io.to(roomChannel).emit('call:state', { call: null });
        io.to(roomChannel).emit('call:ended', { byMemberId: auth.memberId });
      } else {
        const snapshot = serializeCallState(call);
        socket.to(roomChannel).emit('call:peer_left', {
          memberId: auth.memberId,
          call: snapshot,
        });
        io.to(roomChannel).emit('call:state', { call: snapshot });
      }
    };

    socket.on('call:leave', (ack?: (res: unknown) => void) => {
      leaveCallForSocket();
      ack?.({ ok: true });
    });

    socket.on('disconnect', async () => {
      leaveCallForSocket();
      const wentOffline = removePresence(auth.roomId, auth.memberId, socket.id);
      const nowIso = new Date().toISOString();
      await pool
        .query('UPDATE members SET last_seen_at = NOW(3) WHERE id = ?', [auth.memberId])
        .catch(() => undefined);

      if (wentOffline) {
        socket.to(roomChannel).emit('typing:update', { memberId: auth.memberId, typing: false });
        socket.to(roomChannel).emit('presence:update', {
          memberId: auth.memberId,
          online: false,
          focused: false,
          lastSeenAt: nowIso,
        });
      }
    });
  });

  return {
    io,
    emitRoomDeleted: (slug: string) => {
      const channel = `room:${slug}`;
      io.to(channel).emit('room:deleted', { slug });
      io.in(channel).disconnectSockets(true);
    },
    emitPartnerJoined: async (
      slug: string,
      partner: { id: number; name: string },
      systemMessageId?: number
    ) => {
      const channel = `room:${slug}`;
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT r.id AS room_id, r.max_members,
                (SELECT COUNT(*) FROM members m WHERE m.room_id = r.id) AS memberCount
         FROM rooms r WHERE r.slug = ? LIMIT 1`,
        [slug]
      );
      const memberCount = rows.length > 0 ? Number(rows[0].memberCount) : undefined;
      const maxMembers = rows.length > 0 ? Number(rows[0].max_members || 2) : undefined;
      const allowExtraMembers =
        memberCount !== undefined && maxMembers !== undefined
          ? maxMembers > Math.max(2, memberCount)
          : undefined;

      io.to(channel).emit('partner:joined', {
        partner,
        memberCount,
        maxMembers,
        allowExtraMembers,
      });

      if (systemMessageId && rows.length > 0) {
        const msg = await getMessageById(systemMessageId, Number(rows[0].room_id), partner.id);
        if (msg) {
          io.to(channel).emit('message:new', { message: msg });
        }
      }
    },
    emitRoomUpdated: async (
      slug: string,
      update: {
        maxMembers?: number;
        allowExtraMembers?: boolean;
        memberCount?: number;
        aiName?: string;
        aiPrompt?: string | null;
      },
      systemMessageId?: number
    ) => {
      const channel = `room:${slug}`;
      io.to(channel).emit('room:updated', update);
      if (systemMessageId) {
        const [rows] = await pool.query<RowDataPacket[]>(
          'SELECT id AS room_id, creator_member_id FROM rooms WHERE slug = ? LIMIT 1',
          [slug]
        );
        if (rows.length > 0) {
          const viewerId = Number(rows[0].creator_member_id || 0);
          const msg = await getMessageById(systemMessageId, Number(rows[0].room_id), viewerId);
          if (msg) {
            io.to(channel).emit('message:new', { message: msg });
          }
        }
      }
    },
    markMemberUnfocused: (roomId: number, memberId: number) => {
      const sockets = activeMembers.get(roomId)?.get(memberId);
      if (!sockets) return;
      for (const sid of sockets) {
        socketFocus.set(sid, false);
      }
    },
    hasFocusedSocket,
    emitForwardedMessage: async (params: {
      slug: string;
      roomId: number;
      roomName: string;
      senderId: number;
      senderName: string;
      messageId: number;
      body: string;
      type: 'text' | 'media';
    }) => {
      const msg = await getMessageById(params.messageId, params.roomId, params.senderId);
      if (msg) {
        io.to(`room:${params.slug}`).emit('message:new', { message: msg });
      }
      if (onPushTrigger) {
        const [others] = await pool.query<RowDataPacket[]>(
          'SELECT id FROM members WHERE room_id = ? AND id <> ?',
          [params.roomId, params.senderId]
        );
        for (const r of others) {
          const rid = Number(r.id);
          if (!hasFocusedSocket(params.roomId, rid)) {
            onPushTrigger({
              roomId: params.roomId,
              roomSlug: params.slug,
              roomName: params.roomName,
              messageId: params.messageId,
              senderId: params.senderId,
              senderName: params.senderName,
              recipientId: rid,
              body: params.body,
              type: params.type,
            }).catch((err) => console.error('[push] forward trigger error:', err));
          }
        }
      }
    },
  };
}
