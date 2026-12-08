import { Router, Response } from 'express';
import { z } from 'zod';
import { AuthenticatedRequest, requireRoomAuth } from '../middleware/auth.js';
import { getRoomMessages } from '../services/messages.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const querySchema = z.object({
  before: z.coerce.number().int().positive().optional(),
  after: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export function createMessagesRouter(): Router {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    requireRoomAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const parsed = querySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid query parameters' });
        return;
      }

      const { before, after, limit } = parsed.data;
      const result = await getRoomMessages(auth.roomId, auth.memberId, {
        beforeId: before,
        afterId: after,
        limit: limit ?? 30,
      });

      res.json(result);
    })
  );

  return router;
}
