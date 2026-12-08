import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { RowDataPacket } from 'mysql2/promise';
import { config } from '../config/env.js';
import { pool } from '../db/pool.js';

export interface SessionPayload {
  memberId: number;
  roomId: number;
  roomSlug: string;
  deviceTokenHash: string;
}

export interface AuthenticatedRequest extends Request {
  auth?: SessionPayload & { memberName: string; roomName: string };
}

export function roomCookieName(slug: string): string {
  return `duo_r_${slug}`;
}

export function signSessionToken(payload: SessionPayload): string {
  return jwt.sign(payload, config.JWT_SECRET, { expiresIn: '90d' });
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const decoded = jwt.verify(token, config.JWT_SECRET) as jwt.JwtPayload;
    if (
      typeof decoded.memberId !== 'number' ||
      typeof decoded.roomId !== 'number' ||
      typeof decoded.roomSlug !== 'string' ||
      typeof decoded.deviceTokenHash !== 'string'
    ) {
      return null;
    }
    return {
      memberId: decoded.memberId,
      roomId: decoded.roomId,
      roomSlug: decoded.roomSlug,
      deviceTokenHash: decoded.deviceTokenHash,
    };
  } catch {
    return null;
  }
}

export function setSessionCookies(
  res: Response,
  payload: SessionPayload
): void {
  const token = signSessionToken(payload);
  const opts = {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 90 * 24 * 60 * 60 * 1000,
  };
  res.cookie(roomCookieName(payload.roomSlug), token, opts);
  res.cookie('duo_session', token, opts);
}

export function clearSessionCookies(res: Response, slug?: string): void {
  const opts = {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax' as const,
    path: '/',
  };
  if (slug) {
    res.clearCookie(roomCookieName(slug), opts);
  }
  res.clearCookie('duo_session', opts);
}

export function extractTokenFromCookies(
  cookies: Record<string, string | undefined> | undefined,
  preferredSlug?: string
): string | undefined {
  if (!cookies) return undefined;
  if (preferredSlug && cookies[roomCookieName(preferredSlug)]) {
    return cookies[roomCookieName(preferredSlug)];
  }
  return cookies.duo_session;
}

export async function resolveVerifiedMember(
  token: string | undefined,
  expectedSlug?: string
): Promise<(SessionPayload & { memberName: string; roomName: string }) | null> {
  if (!token) return null;
  const payload = verifySessionToken(token);
  if (!payload) return null;
  if (expectedSlug && payload.roomSlug !== expectedSlug) return null;

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT m.id AS memberId, m.name AS memberName, m.device_token_hash AS deviceTokenHash,
            r.id AS roomId, r.slug AS roomSlug, r.name AS roomName
     FROM members m
     INNER JOIN rooms r ON r.id = m.room_id
     WHERE m.id = ? AND r.id = ? AND r.slug = ? AND m.device_token_hash = ?
     LIMIT 1`,
    [payload.memberId, payload.roomId, payload.roomSlug, payload.deviceTokenHash]
  );

  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    memberId: Number(row.memberId),
    roomId: Number(row.roomId),
    roomSlug: String(row.roomSlug),
    deviceTokenHash: String(row.deviceTokenHash),
    memberName: String(row.memberName),
    roomName: String(row.roomName),
  };
}

export async function requireRoomAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const slug =
      typeof req.params.slug === 'string'
        ? req.params.slug
        : typeof req.body?.roomSlug === 'string'
          ? req.body.roomSlug
          : typeof req.headers['x-room-slug'] === 'string'
            ? req.headers['x-room-slug']
            : undefined;

    const token = extractTokenFromCookies(req.cookies, slug);
    const verified = await resolveVerifiedMember(token, slug);
    if (!verified) {
      res.status(401).json({ error: 'Authentication required for this room' });
      return;
    }

    req.auth = verified;
    next();
  } catch (err) {
    next(err);
  }
}
