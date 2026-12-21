import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/pool.js';
import { extractEcoUserFromCookies, normalizeEmail } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const saveContactSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(255),
  name: z.string().trim().min(1, 'Name is required').max(80),
});

function setNoStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
}

export function createContactsRouter(): Router {
  const router = Router();

  // Returns caller's saved contacts + people known from existing chats (for group picker / search)
  router.get(
    '/',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.json({ contacts: [], suggestions: [] });
        return;
      }

      const [savedRows] = await pool.query<RowDataPacket[]>(
        'SELECT contact_email, saved_name, updated_at FROM user_contacts WHERE owner_email = ? ORDER BY saved_name ASC',
        [ecoUser.email]
      );
      const savedMap = new Map<string, string>();
      const contacts = savedRows.map((r) => {
        const email = normalizeEmail(String(r.contact_email));
        const name = String(r.saved_name);
        savedMap.set(email, name);
        return { email, savedName: name, updatedAt: new Date(r.updated_at).toISOString() };
      });

      // Gather people from all rooms the user belongs to (with known emails)
      const [memberRows] = await pool.query<RowDataPacket[]>(
        `SELECT DISTINCT m2.email, m2.name
         FROM members m1
         INNER JOIN members m2 ON m2.room_id = m1.room_id AND m2.id <> m1.id
         WHERE (m1.email = ? OR m1.spent_user_id = ?)
           AND m2.email IS NOT NULL
           AND m2.email <> ?`,
        [ecoUser.email, ecoUser.spentUserId, ecoUser.email]
      );

      const [inviteRows] = await pool.query<RowDataPacket[]>(
        `SELECT DISTINCT i.invited_email AS email
         FROM members m1
         INNER JOIN room_invites i ON i.room_id = m1.room_id
         WHERE (m1.email = ? OR m1.spent_user_id = ?)
           AND i.invited_email <> ?`,
        [ecoUser.email, ecoUser.spentUserId, ecoUser.email]
      );

      const seen = new Set<string>();
      const suggestions: Array<{ email: string; displayName: string; savedName: string | null }> = [];

      for (const c of contacts) {
        seen.add(c.email);
        suggestions.push({ email: c.email, displayName: c.savedName, savedName: c.savedName });
      }
      for (const r of memberRows) {
        const email = normalizeEmail(String(r.email));
        if (!email || seen.has(email)) continue;
        seen.add(email);
        const saved = savedMap.get(email) || null;
        suggestions.push({
          email,
          displayName: saved || email,
          savedName: saved,
        });
      }
      for (const r of inviteRows) {
        const email = normalizeEmail(String(r.email));
        if (!email || seen.has(email)) continue;
        seen.add(email);
        const saved = savedMap.get(email) || null;
        suggestions.push({
          email,
          displayName: saved || email,
          savedName: saved,
        });
      }

      res.json({ contacts, suggestions });
    })
  );

  router.put(
    '/',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App to save contacts.' });
        return;
      }

      const parsed = saveContactSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input' });
        return;
      }

      const contactEmail = normalizeEmail(parsed.data.email);
      const savedName = parsed.data.name.trim();

      await pool.query(
        `INSERT INTO user_contacts (owner_email, contact_email, saved_name)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE saved_name = VALUES(saved_name)`,
        [ecoUser.email, contactEmail, savedName]
      );

      res.json({ ok: true, email: contactEmail, savedName });
    })
  );

  router.delete(
    '/:email',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App.' });
        return;
      }

      const contactEmail = normalizeEmail(decodeURIComponent(String(req.params.email || '')));
      if (!contactEmail) {
        res.status(400).json({ error: 'Invalid email' });
        return;
      }

      await pool.query(
        'DELETE FROM user_contacts WHERE owner_email = ? AND contact_email = ?',
        [ecoUser.email, contactEmail]
      );

      res.json({ ok: true });
    })
  );

  return router;
}
