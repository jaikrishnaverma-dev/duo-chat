import { Router, Request, Response } from 'express';
import { nanoid } from 'nanoid';
import { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool, withTransaction } from '../db/pool.js';
import {
  extractEcoUserFromCookies,
  setSessionCookies,
} from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { encryptMessageBody, generateDeviceToken, hashToken } from '../utils/crypto.js';

export interface InvitesRouterHooks {
  onPartnerJoined?: (
    slug: string,
    partner: { id: number; name: string },
    systemMessageId?: number
  ) => void | Promise<void>;
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function createInvitesRouter(hooks: InvitesRouterHooks = {}): Router {
  const router = Router();

  router.get(
    '/:token',
    asyncHandler(async (req: Request, res: Response) => {
      const token = String(req.params.token || '').trim();
      if (!/^[A-Za-z0-9_-]{12,64}$/.test(token)) {
        res.status(404).json({ error: 'Invite link not found' });
        return;
      }

      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT i.id, i.invited_email, i.invited_by_email, i.accepted_at,
                r.id AS room_id, r.slug AS room_slug, r.name AS room_name, r.room_type,
                (SELECT m.name FROM members m WHERE m.room_id = r.id ORDER BY m.id ASC LIMIT 1) AS inviter_name
         FROM room_invites i
         INNER JOIN rooms r ON r.id = i.room_id
         WHERE i.invite_token = ?
         LIMIT 1`,
        [token]
      );

      if (rows.length === 0) {
        res.status(404).json({ error: 'Invite link not found or revoked' });
        return;
      }

      const row = rows[0];
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      const invitedEmail = String(row.invited_email).toLowerCase();
      const emailMatches = Boolean(ecoUser && ecoUser.email === invitedEmail);

      res.json({
        invite: {
          token,
          roomSlug: String(row.room_slug),
          roomName: String(row.room_name),
          roomType: String(row.room_type || 'direct'),
          inviterName: row.inviter_name ? String(row.inviter_name) : 'Someone',
          invitedEmailMasked: maskEmail(invitedEmail),
          invitedEmail: emailMatches ? invitedEmail : undefined,
          accepted: Boolean(row.accepted_at),
          emailMatches,
          requiresLogin: !ecoUser,
        },
      });
    })
  );

  router.post(
    '/:token/accept',
    asyncHandler(async (req: Request, res: Response) => {
      const token = String(req.params.token || '').trim();
      if (!/^[A-Za-z0-9_-]{12,64}$/.test(token)) {
        res.status(404).json({ error: 'Invite link not found' });
        return;
      }

      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App to accept this invite.' });
        return;
      }

      const customName =
        typeof req.body?.memberName === 'string' ? req.body.memberName.trim().slice(0, 40) : '';
      const displayName = customName || ecoUser.name || ecoUser.email.split('@')[0];

      try {
        const result = await withTransaction(async (conn) => {
          const [invRows] = await conn.query<RowDataPacket[]>(
            `SELECT i.id, i.room_id, i.invited_email, i.accepted_at,
                    r.slug, r.name, r.room_type, r.max_members
             FROM room_invites i
             INNER JOIN rooms r ON r.id = i.room_id
             WHERE i.invite_token = ?
             LIMIT 1
             FOR UPDATE`,
            [token]
          );

          if (invRows.length === 0) {
            throw new Error('INVITE_NOT_FOUND');
          }

          const inv = invRows[0];
          const invitedEmail = String(inv.invited_email).toLowerCase();
          if (ecoUser.email !== invitedEmail) {
            throw new Error('WRONG_EMAIL');
          }

          const roomId = Number(inv.room_id);
          const roomSlug = String(inv.slug);
          const roomName = String(inv.name);
          const roomType = String(inv.room_type || 'direct');
          const maxMembers = Number(inv.max_members || 2);

          // Check if already a member with this email/spentUserId
          const [existingRows] = await conn.query<RowDataPacket[]>(
            'SELECT id, name, device_token_hash FROM members WHERE room_id = ? AND (email = ? OR spent_user_id = ?) LIMIT 1',
            [roomId, ecoUser.email, ecoUser.spentUserId]
          );

          if (existingRows.length > 0) {
            const m = existingRows[0];
            if (!inv.accepted_at) {
              await conn.query('UPDATE room_invites SET accepted_at = NOW(3) WHERE id = ?', [
                Number(inv.id),
              ]);
            }
            return {
              roomId,
              roomSlug,
              roomName,
              roomType,
              memberId: Number(m.id),
              memberName: String(m.name),
              deviceTokenHash: String(m.device_token_hash),
              joinedNew: false,
              systemMessageId: undefined as number | undefined,
            };
          }

          const [countRows] = await conn.query<RowDataPacket[]>(
            'SELECT COUNT(*) AS cnt FROM members WHERE room_id = ?',
            [roomId]
          );
          if (Number(countRows[0].cnt) >= maxMembers) {
            throw new Error('ROOM_FULL');
          }

          const deviceToken = generateDeviceToken();
          const deviceTokenHash = hashToken(deviceToken);

          const [memberRes] = await conn.query<ResultSetHeader>(
            'INSERT INTO members (room_id, name, spent_user_id, email, device_token_hash, last_seen_at) VALUES (?, ?, ?, ?, ?, NOW(3))',
            [roomId, displayName, ecoUser.spentUserId, ecoUser.email, deviceTokenHash]
          );
          const memberId = memberRes.insertId;

          await conn.query('UPDATE room_invites SET accepted_at = NOW(3) WHERE id = ?', [
            Number(inv.id),
          ]);

          const sysText =
            roomType === 'direct'
              ? `${displayName} joined the private 1-to-1 chat`
              : `${displayName} joined the group`;
          const sysBody = encryptMessageBody(sysText);
          const [sysRes] = await conn.query<ResultSetHeader>(
            `INSERT INTO messages (room_id, member_id, client_id, body_enc, iv, tag, type)
             VALUES (?, ?, ?, ?, ?, ?, 'system')`,
            [roomId, memberId, `sys-inv-${nanoid(10)}`, sysBody.bodyEnc, sysBody.iv, sysBody.tag]
          );

          return {
            roomId,
            roomSlug,
            roomName,
            roomType,
            memberId,
            memberName: displayName,
            deviceTokenHash,
            joinedNew: true,
            systemMessageId: sysRes.insertId,
          };
        });

        setSessionCookies(res, {
          memberId: result.memberId,
          roomId: result.roomId,
          roomSlug: result.roomSlug,
          deviceTokenHash: result.deviceTokenHash,
        });

        if (result.joinedNew && hooks.onPartnerJoined) {
          await hooks.onPartnerJoined(
            result.roomSlug,
            { id: result.memberId, name: result.memberName },
            result.systemMessageId
          );
        }

        res.json({
          ok: true,
          room: {
            id: result.roomId,
            slug: result.roomSlug,
            name: result.roomName,
            roomType: result.roomType,
          },
          member: {
            id: result.memberId,
            name: result.memberName,
          },
        });
      } catch (err) {
        if (err instanceof Error && err.message === 'INVITE_NOT_FOUND') {
          res.status(404).json({ error: 'Invite link not found or revoked.' });
          return;
        }
        if (err instanceof Error && err.message === 'WRONG_EMAIL') {
          res.status(403).json({
            error: 'This invite belongs to a different email address. Please switch accounts.',
          });
          return;
        }
        if (err instanceof Error && err.message === 'ROOM_FULL') {
          res.status(403).json({ error: 'This chat is already full.' });
          return;
        }
        throw err;
      }
    })
  );

  return router;
}
