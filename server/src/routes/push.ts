import { Router, Response } from 'express';
import { z } from 'zod';
import { config } from '../config/env.js';
import { pool } from '../db/pool.js';
import { AuthenticatedRequest, requireRoomAuth } from '../middleware/auth.js';
import { isPushEnabled, sendTestPushToMember } from '../services/push.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const subscribeSchema = z.object({
  roomSlug: z.string().optional(),
  hidePreview: z.boolean().optional().default(false),
  subscription: z.object({
    endpoint: z.string().url().max(512),
    keys: z.object({
      p256dh: z.string().min(10).max(255),
      auth: z.string().min(6).max(255),
    }),
  }),
});

const prefsSchema = z.object({
  roomSlug: z.string().optional(),
  hidePreview: z.boolean(),
});

const unsubscribeSchema = z.object({
  roomSlug: z.string().optional(),
  endpoint: z.string().url().max(512),
});

export interface PushRouterHooks {
  onMemberUnfocused?: (roomId: number, memberId: number) => void;
}

const unfocusSchema = z.object({
  roomSlug: z.string().optional(),
});

export function createPushRouter(hooks: PushRouterHooks = {}): Router {
  const router = Router();

  router.get('/vapid-public-key', (_req, res) => {
    res.json({
      enabled: isPushEnabled(),
      publicKey: config.VAPID_PUBLIC_KEY || null,
    });
  });

  router.post(
    '/subscribe',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const parsed = subscribeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid push subscription payload' });
        return;
      }

      const { subscription, hidePreview } = parsed.data;
      await pool.query(
        `INSERT INTO push_subscriptions (member_id, endpoint, p256dh, auth, hide_preview)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           p256dh = VALUES(p256dh),
           auth = VALUES(auth),
           hide_preview = VALUES(hide_preview)`,
        [
          auth.memberId,
          subscription.endpoint,
          subscription.keys.p256dh,
          subscription.keys.auth,
          hidePreview ? 1 : 0,
        ]
      );

      res.status(201).json({ ok: true, hidePreview });
    })
  );

  router.patch(
    '/preferences',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const parsed = prefsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid preferences payload' });
        return;
      }

      await pool.query('UPDATE push_subscriptions SET hide_preview = ? WHERE member_id = ?', [
        parsed.data.hidePreview ? 1 : 0,
        auth.memberId,
      ]);

      res.json({ ok: true, hidePreview: parsed.data.hidePreview });
    })
  );

  router.delete(
    '/subscribe',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const parsed = unsubscribeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid unsubscribe payload' });
        return;
      }

      await pool.query('DELETE FROM push_subscriptions WHERE member_id = ? AND endpoint = ?', [
        auth.memberId,
        parsed.data.endpoint,
      ]);

      res.json({ ok: true });
    })
  );

  router.post(
    '/test',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const result = await sendTestPushToMember({
        memberId: auth.memberId,
        roomSlug: auth.roomSlug,
        roomName: auth.roomName,
      });
      if (result.sent === 0) {
        res.status(400).json({
          error:
            result.failed > 0
              ? 'Push delivery failed on the server. Try disabling and re-enabling notifications.'
              : 'No active push subscription found for this device.',
        });
        return;
      }
      res.json({ ok: true, sent: result.sent });
    })
  );

  router.post(
    '/unfocus',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const parsed = unfocusSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid unfocus payload' });
        return;
      }
      const auth = req.auth!;
      hooks.onMemberUnfocused?.(auth.roomId, auth.memberId);
      await pool
        .query('UPDATE members SET last_seen_at = NOW(3) WHERE id = ?', [auth.memberId])
        .catch(() => undefined);
      res.json({ ok: true });
    })
  );

  return router;
}
