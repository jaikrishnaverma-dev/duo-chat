import { Request, Response, Router } from 'express';
import argon2 from 'argon2';
import { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { pool } from '../db/pool.js';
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

const ARGON_OPTS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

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

  return router;
}
