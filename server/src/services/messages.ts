import { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/pool.js';
import { decryptMessageBody, encryptMessageBody } from '../utils/crypto.js';

export type MessageType = 'text' | 'media' | 'system';

export interface ReactionDTO {
  emoji: string;
  memberId: number;
}

export interface ReplyPreviewDTO {
  id: number;
  memberId: number;
  body: string;
  type: MessageType;
  deletedAt: string | null;
}

export interface ReceiptDTO {
  deliveredAt: string | null;
  readAt: string | null;
}

export interface MessageDTO {
  id: number;
  roomId: number;
  memberId: number;
  clientId: string;
  body: string;
  type: MessageType;
  replyTo: number | null;
  replyPreview: ReplyPreviewDTO | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  reactions: ReactionDTO[];
  receipt: ReceiptDTO;
}

interface MessageRow extends RowDataPacket {
  id: number;
  room_id: number;
  member_id: number;
  client_id: string;
  body_enc: Buffer;
  iv: Buffer;
  tag: Buffer;
  type: MessageType;
  reply_to: number | null;
  created_at: Date | string;
  edited_at: Date | string | null;
  deleted_at: Date | string | null;
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return new Date(val).toISOString();
}

function safeDecrypt(row: {
  body_enc: Buffer;
  iv: Buffer;
  tag: Buffer;
  deleted_at: Date | string | null;
}): string {
  if (row.deleted_at) return '';
  try {
    return decryptMessageBody(row.body_enc, row.iv, row.tag);
  } catch {
    return '[Unable to decrypt message]';
  }
}

export async function hydrateMessages(
  rows: MessageRow[],
  roomId: number,
  viewerMemberId: number
): Promise<MessageDTO[]> {
  if (rows.length === 0) return [];

  const messageIds = rows.map((r) => Number(r.id));
  const replyIds = Array.from(
    new Set(rows.map((r) => r.reply_to).filter((v): v is number => v !== null))
  );

  // Fetch all room member ids for multi-member receipt aggregation
  const [memberRows] = await pool.query<RowDataPacket[]>(
    'SELECT id FROM members WHERE room_id = ? ORDER BY id ASC',
    [roomId]
  );
  const memberIds = memberRows.map((m) => Number(m.id));

  // Fetch reactions
  const [reactionRows] = await pool.query<RowDataPacket[]>(
    'SELECT message_id, member_id, emoji FROM reactions WHERE message_id IN (?) ORDER BY id ASC',
    [messageIds]
  );
  const reactionsByMsg = new Map<number, ReactionDTO[]>();
  for (const r of reactionRows) {
    const mid = Number(r.message_id);
    const list = reactionsByMsg.get(mid) || [];
    list.push({ emoji: String(r.emoji), memberId: Number(r.member_id) });
    reactionsByMsg.set(mid, list);
  }

  // Fetch receipts (for own messages: partner's receipt; for partner messages: viewer's receipt)
  const [receiptRows] = await pool.query<RowDataPacket[]>(
    'SELECT message_id, member_id, delivered_at, read_at FROM receipts WHERE message_id IN (?)',
    [messageIds]
  );
  const receiptsMap = new Map<string, ReceiptDTO>();
  for (const rc of receiptRows) {
    receiptsMap.set(`${Number(rc.message_id)}:${Number(rc.member_id)}`, {
      deliveredAt: toIso(rc.delivered_at),
      readAt: toIso(rc.read_at),
    });
  }

  // Fetch reply previews
  const repliesMap = new Map<number, ReplyPreviewDTO>();
  if (replyIds.length > 0) {
    const [replyRows] = await pool.query<MessageRow[]>(
      `SELECT id, member_id, body_enc, iv, tag, type, deleted_at
       FROM messages
       WHERE id IN (?) AND room_id = ?`,
      [replyIds, roomId]
    );
    for (const rr of replyRows) {
      repliesMap.set(Number(rr.id), {
        id: Number(rr.id),
        memberId: Number(rr.member_id),
        body: safeDecrypt(rr),
        type: rr.type,
        deletedAt: toIso(rr.deleted_at),
      });
    }
  }

  return rows.map((row) => {
    const id = Number(row.id);
    const senderId = Number(row.member_id);
    let receipt: ReceiptDTO = { deliveredAt: null, readAt: null };
    if (senderId === viewerMemberId) {
      let earliestDelivered: string | null = null;
      let earliestRead: string | null = null;
      for (const recipientId of memberIds) {
        if (recipientId === senderId) continue;
        const r = receiptsMap.get(`${id}:${recipientId}`);
        if (r?.deliveredAt && (!earliestDelivered || r.deliveredAt < earliestDelivered)) {
          earliestDelivered = r.deliveredAt;
        }
        if (r?.readAt && (!earliestRead || r.readAt < earliestRead)) {
          earliestRead = r.readAt;
        }
      }
      receipt = { deliveredAt: earliestDelivered, readAt: earliestRead };
    } else {
      receipt = receiptsMap.get(`${id}:${viewerMemberId}`) || { deliveredAt: null, readAt: null };
    }

    return {
      id,
      roomId: Number(row.room_id),
      memberId: senderId,
      clientId: String(row.client_id),
      body: safeDecrypt(row),
      type: row.type,
      replyTo: row.reply_to ? Number(row.reply_to) : null,
      replyPreview: row.reply_to ? repliesMap.get(Number(row.reply_to)) || null : null,
      createdAt: toIso(row.created_at)!,
      editedAt: toIso(row.edited_at),
      deletedAt: toIso(row.deleted_at),
      reactions: reactionsByMsg.get(id) || [],
      receipt,
    };
  });
}

export async function getRoomMessages(
  roomId: number,
  viewerMemberId: number,
  opts: { beforeId?: number; afterId?: number; limit?: number } = {}
): Promise<{ messages: MessageDTO[]; hasMore: boolean }> {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);

  if (opts.afterId !== undefined) {
    const [rows] = await pool.query<MessageRow[]>(
      `SELECT id, room_id, member_id, client_id, body_enc, iv, tag, type, reply_to, created_at, edited_at, deleted_at
       FROM messages
       WHERE room_id = ? AND id > ?
       ORDER BY id ASC
       LIMIT ?`,
      [roomId, opts.afterId, limit]
    );
    const messages = await hydrateMessages(rows, roomId, viewerMemberId);
    return { messages, hasMore: false };
  }

  const params: Array<number> = [roomId];
  let whereBefore = '';
  if (opts.beforeId !== undefined) {
    whereBefore = 'AND id < ?';
    params.push(opts.beforeId);
  }
  params.push(limit + 1);

  const [rows] = await pool.query<MessageRow[]>(
    `SELECT id, room_id, member_id, client_id, body_enc, iv, tag, type, reply_to, created_at, edited_at, deleted_at
     FROM messages
     WHERE room_id = ? ${whereBefore}
     ORDER BY id DESC
     LIMIT ?`,
    params
  );

  const hasMore = rows.length > limit;
  const sliced = hasMore ? rows.slice(0, limit) : rows;
  sliced.reverse(); // chronological ascending

  const messages = await hydrateMessages(sliced, roomId, viewerMemberId);
  return { messages, hasMore };
}

export async function createOrGetMessage(params: {
  roomId: number;
  memberId: number;
  clientId: string;
  body: string;
  type: MessageType;
  replyTo?: number | null;
}): Promise<{ message: MessageDTO; created: boolean }> {
  const { roomId, memberId, clientId, body, type } = params;
  let validReplyTo: number | null = null;

  if (params.replyTo) {
    const [replyCheck] = await pool.query<RowDataPacket[]>(
      'SELECT id FROM messages WHERE id = ? AND room_id = ? LIMIT 1',
      [params.replyTo, roomId]
    );
    if (replyCheck.length > 0) {
      validReplyTo = Number(replyCheck[0].id);
    }
  }

  // Check if clientId already exists (idempotent retry)
  const [existingRows] = await pool.query<MessageRow[]>(
    `SELECT id, room_id, member_id, client_id, body_enc, iv, tag, type, reply_to, created_at, edited_at, deleted_at
     FROM messages
     WHERE room_id = ? AND client_id = ?
     LIMIT 1`,
    [roomId, clientId]
  );

  if (existingRows.length > 0) {
    const [hydrated] = await hydrateMessages(existingRows, roomId, memberId);
    return { message: hydrated, created: false };
  }

  const encrypted = encryptMessageBody(body);

  try {
    const [insertRes] = await pool.query<ResultSetHeader>(
      `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type, reply_to)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        roomId,
        memberId,
        clientId,
        encrypted.bodyEnc,
        encrypted.iv,
        encrypted.tag,
        type,
        validReplyTo,
      ]
    );

    const [insertedRows] = await pool.query<MessageRow[]>(
      `SELECT id, room_id, member_id, client_id, body_enc, iv, tag, type, reply_to, created_at, edited_at, deleted_at
       FROM messages
       WHERE id = ?
       LIMIT 1`,
      [insertRes.insertId]
    );

    const [hydrated] = await hydrateMessages(insertedRows, roomId, memberId);
    return { message: hydrated, created: true };
  } catch (err: unknown) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code: string }).code === 'ER_DUP_ENTRY'
    ) {
      const [dupRows] = await pool.query<MessageRow[]>(
        `SELECT id, room_id, member_id, client_id, body_enc, iv, tag, type, reply_to, created_at, edited_at, deleted_at
         FROM messages
         WHERE room_id = ? AND client_id = ?
         LIMIT 1`,
        [roomId, clientId]
      );
      if (dupRows.length > 0) {
        const [hydrated] = await hydrateMessages(dupRows, roomId, memberId);
        return { message: hydrated, created: false };
      }
    }
    throw err;
  }
}

export async function getMessageById(
  messageId: number,
  roomId: number,
  viewerMemberId: number
): Promise<MessageDTO | null> {
  const [rows] = await pool.query<MessageRow[]>(
    `SELECT id, room_id, member_id, client_id, body_enc, iv, tag, type, reply_to, created_at, edited_at, deleted_at
     FROM messages
     WHERE id = ? AND room_id = ?
     LIMIT 1`,
    [messageId, roomId]
  );
  if (rows.length === 0) return null;
  const [hydrated] = await hydrateMessages(rows, roomId, viewerMemberId);
  return hydrated;
}
