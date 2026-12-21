import crypto from 'node:crypto';
import { Request, Response, Router } from 'express';
import argon2 from 'argon2';
import { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { config } from '../config/env.js';
import { pool, withTransaction } from '../db/pool.js';
import { extractEcoUserFromCookies } from '../middleware/auth.js';
import { joinRoomLimiter } from '../middleware/rateLimit.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const pinSchema = z
  .string()
  .trim()
  .regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits.');

const setupSchema = z.object({ pin: pinSchema });
const changeSchema = z.object({
  currentPin: pinSchema,
  newPin: pinSchema,
});
const verifySchema = z.object({ pin: pinSchema });
const confirmResetSchema = z.object({
  token: z.string().trim().min(16, 'Invalid reset link.').max(128),
  newPin: pinSchema,
});

const ARGON_OPTS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return email;
  const shown = local.slice(0, Math.min(2, local.length));
  return `${shown}***@${domain}`;
}

export function createPinRouter(): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get(
    '/status',
    asyncHandler(async (req: Request, res: Response) => {
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.json({ hasPin: false, signedIn: false });
        return;
      }
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT id FROM user_lock_pins WHERE owner_email = ? LIMIT 1',
        [ecoUser.email]
      );
      res.json({ hasPin: rows.length > 0, signedIn: true });
    })
  );

  router.post(
    '/setup',
    joinRoomLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App to create a Chat Lock PIN.' });
        return;
      }
      const parsed = setupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid PIN.' });
        return;
      }

      const [existing] = await pool.query<RowDataPacket[]>(
        'SELECT id FROM user_lock_pins WHERE owner_email = ? LIMIT 1',
        [ecoUser.email]
      );
      if (existing.length > 0) {
        res.status(409).json({ error: 'You already have a Chat Lock PIN.' });
        return;
      }

      const pinHash = await argon2.hash(parsed.data.pin, ARGON_OPTS);
      await pool.query(
        'INSERT INTO user_lock_pins (owner_email, spent_user_id, pin_hash) VALUES (?, ?, ?)',
        [ecoUser.email, ecoUser.spentUserId ?? null, pinHash]
      );
      res.status(201).json({ ok: true, hasPin: true });
    })
  );

  router.patch(
    '/change',
    joinRoomLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App.' });
        return;
      }
      const parsed = changeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid PIN.' });
        return;
      }

      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT pin_hash FROM user_lock_pins WHERE owner_email = ? LIMIT 1',
        [ecoUser.email]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: 'No PIN set yet. Create a PIN first.', code: 'PIN_REQUIRED' });
        return;
      }

      const valid = await argon2.verify(String(rows[0].pin_hash), parsed.data.currentPin);
      if (!valid) {
        res.status(401).json({ error: 'Current PIN is incorrect.' });
        return;
      }

      const pinHash = await argon2.hash(parsed.data.newPin, ARGON_OPTS);
      await pool.query(
        'UPDATE user_lock_pins SET pin_hash = ?, spent_user_id = COALESCE(?, spent_user_id) WHERE owner_email = ?',
        [pinHash, ecoUser.spentUserId ?? null, ecoUser.email]
      );
      res.json({ ok: true });
    })
  );

  router.post(
    '/verify',
    joinRoomLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App to unlock this chat.' });
        return;
      }
      const parsed = verifySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid PIN.' });
        return;
      }

      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT pin_hash FROM user_lock_pins WHERE owner_email = ? LIMIT 1',
        [ecoUser.email]
      );
      if (rows.length === 0) {
        res.status(409).json({ error: 'No Chat Lock PIN set yet.', code: 'PIN_REQUIRED' });
        return;
      }

      const valid = await argon2.verify(String(rows[0].pin_hash), parsed.data.pin);
      if (!valid) {
        res.status(401).json({ error: 'Incorrect PIN.' });
        return;
      }

      res.json({ ok: true });
    })
  );

  // Forgot PIN: email a single-use 20-minute reset link via Spent App email service
  router.post(
    '/request-reset',
    joinRoomLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App to reset your PIN.' });
        return;
      }

      const mailSecret = process.env.ECO_MAIL_SECRET || '';
      const mailUrl =
        process.env.SPENT_MAIL_URL || 'https://apptiva.in/backend/api/eco/send_pin_reset.php';

      if (!mailSecret) {
        res.status(503).json({ error: 'Email reset service is not configured yet.' });
        return;
      }

      const token = crypto.randomBytes(24).toString('base64url');
      const tokenHash = sha256Hex(token);
      const expiresAt = new Date(Date.now() + 20 * 60 * 1000);

      await pool.query(
        'UPDATE pin_reset_tokens SET used_at = NOW(3) WHERE owner_email = ? AND used_at IS NULL',
        [ecoUser.email]
      );
      await pool.query(
        'INSERT INTO pin_reset_tokens (owner_email, token_hash, expires_at) VALUES (?, ?, ?)',
        [ecoUser.email, tokenHash, expiresAt]
      );

      const resetUrl = `${config.APP_URL.replace(/\/$/, '')}/reset-pin/${token}`;

      const mailRes = await fetch(mailUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Eco-Mail-Secret': mailSecret,
        },
        body: JSON.stringify({
          email: ecoUser.email,
          name: ecoUser.name || ecoUser.email.split('@')[0],
          reset_url: resetUrl,
        }),
      }).catch(() => null);

      if (!mailRes || !mailRes.ok) {
        await pool.query('DELETE FROM pin_reset_tokens WHERE token_hash = ?', [tokenHash]);
        res.status(502).json({ error: 'Could not send reset email right now. Try again shortly.' });
        return;
      }

      res.json({ ok: true, maskedEmail: maskEmail(ecoUser.email) });
    })
  );

  // Confirm reset link: validate token and save the user's new Chat Lock PIN
  router.post(
    '/confirm-reset',
    joinRoomLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const parsed = confirmResetSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reset request.' });
        return;
      }

      const tokenHash = sha256Hex(parsed.data.token);
      const pinHash = await argon2.hash(parsed.data.newPin, ARGON_OPTS);

      const ownerEmail = await withTransaction(async (conn) => {
        const [rows] = await conn.query<RowDataPacket[]>(
          `SELECT id, owner_email
           FROM pin_reset_tokens
           WHERE token_hash = ? AND used_at IS NULL AND expires_at > NOW(3)
           LIMIT 1 FOR UPDATE`,
          [tokenHash]
        );
        if (rows.length === 0) {
          return null;
        }
        const email = String(rows[0].owner_email);
        const tokenId = Number(rows[0].id);

        await conn.query(
          `INSERT INTO user_lock_pins (owner_email, pin_hash)
           VALUES (?, ?)
           ON DUPLICATE KEY UPDATE pin_hash = VALUES(pin_hash)`,
          [email, pinHash]
        );
        await conn.query('UPDATE pin_reset_tokens SET used_at = NOW(3) WHERE id = ?', [tokenId]);
        return email;
      });

      if (!ownerEmail) {
        res.status(400).json({ error: 'This reset link is invalid or has expired.' });
        return;
      }

      res.json({ ok: true, maskedEmail: maskEmail(ownerEmail) });
    })
  );

  return router;
}
