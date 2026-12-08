import rateLimit from 'express-rate-limit';
import { Request } from 'express';

/**
 * Rate-limits join attempts to 5 failed attempts per 10 minutes per IP + room slug.
 */
export const joinRoomLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req: Request): string => {
    const slug = typeof req.params.slug === 'string' ? req.params.slug : 'unknown';
    return `${req.ip || 'unknown'}:${slug}`;
  },
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Too many failed password attempts. Please wait 10 minutes before trying again.',
    });
  },
});

export const createRoomLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Too many rooms created from this address. Please try again later.',
    });
  },
});

export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 180,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});
