import { Router, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import { config } from '../config/env.js';
import { AuthenticatedRequest, requireRoomAuth } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const ALLOWED_MIME_EXT: Record<string, { ext: string; mediaType: 'image' | 'video' | 'audio' }> = {
  'image/jpeg': { ext: '.jpg', mediaType: 'image' },
  'image/png': { ext: '.png', mediaType: 'image' },
  'image/gif': { ext: '.gif', mediaType: 'image' },
  'image/webp': { ext: '.webp', mediaType: 'image' },
  'image/avif': { ext: '.avif', mediaType: 'image' },
  'video/mp4': { ext: '.mp4', mediaType: 'video' },
  'video/webm': { ext: '.webm', mediaType: 'video' },
  'video/quicktime': { ext: '.mov', mediaType: 'video' },
  'audio/webm': { ext: '.webm', mediaType: 'audio' },
  'audio/mp4': { ext: '.m4a', mediaType: 'audio' },
  'audio/x-m4a': { ext: '.m4a', mediaType: 'audio' },
  'audio/ogg': { ext: '.ogg', mediaType: 'audio' },
  'audio/mpeg': { ext: '.mp3', mediaType: 'audio' },
  'audio/wav': { ext: '.wav', mediaType: 'audio' },
  'audio/aac': { ext: '.aac', mediaType: 'audio' },
};

function normalizeMime(rawMime: string): string {
  return rawMime.split(';')[0].trim().toLowerCase();
}

export function createUploadsRouter(): Router {
  const router = Router({ mergeParams: true });

  const storage = multer.diskStorage({
    destination: (req, _file, cb) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) {
        cb(new Error('Unauthorized'), '');
        return;
      }
      const roomDir = path.join(config.uploadDirResolved, String(auth.roomId));
      fs.mkdirSync(roomDir, { recursive: true });
      cb(null, roomDir);
    },
    filename: (_req, file, cb) => {
      const mime = normalizeMime(file.mimetype);
      const spec = ALLOWED_MIME_EXT[mime];
      const ext = spec ? spec.ext : '.bin';
      cb(null, `${nanoid(16)}${ext}`);
    },
  });

  const upload = multer({
    storage,
    limits: {
      fileSize: config.MAX_UPLOAD_MB * 1024 * 1024,
      files: 1,
    },
    fileFilter: (_req, file, cb) => {
      const mime = normalizeMime(file.mimetype);
      if (!ALLOWED_MIME_EXT[mime]) {
        cb(new Error('UNSUPPORTED_FILE_TYPE'));
        return;
      }
      cb(null, true);
    },
  });

  router.post(
    '/upload',
    requireRoomAuth,
    (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      upload.single('file')(req, res, (err: unknown) => {
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            res.status(413).json({
              error: `File too large. Maximum allowed size is ${config.MAX_UPLOAD_MB} MB.`,
            });
            return;
          }
          res.status(400).json({ error: err.message });
          return;
        }
        if (err instanceof Error && err.message === 'UNSUPPORTED_FILE_TYPE') {
          res.status(415).json({ error: 'Unsupported file type' });
          return;
        }
        if (err) {
          next(err);
          return;
        }
        next();
      });
    },
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No file uploaded' });
        return;
      }

      const mime = normalizeMime(file.mimetype);
      const spec = ALLOWED_MIME_EXT[mime];
      const baseUrl = `/api/rooms/${encodeURIComponent(auth.roomSlug)}/media`;
      let thumbUrl: string | undefined;
      let width: number | undefined;
      let height: number | undefined;

      if (spec.mediaType === 'image') {
        try {
          const meta = await sharp(file.path).metadata();
          if (meta.width && meta.height) {
            const rotated = meta.orientation && meta.orientation >= 5 && meta.orientation <= 8;
            width = rotated ? meta.height : meta.width;
            height = rotated ? meta.width : meta.height;
          }
        } catch {
          // ignore metadata read errors
        }
      }

      if (spec.mediaType === 'image' && mime !== 'image/gif') {
        const thumbName = `thumb-${path.parse(file.filename).name}.webp`;
        const thumbPath = path.join(path.dirname(file.path), thumbName);
        try {
          await sharp(file.path)
            .rotate()
            .resize({ width: 640, withoutEnlargement: true })
            .webp({ quality: 80 })
            .toFile(thumbPath);
          thumbUrl = `${baseUrl}/${encodeURIComponent(thumbName)}`;
        } catch {
          // Fallback cleanly to full image URL if sharp cannot process a specific format
          await fsPromises.unlink(thumbPath).catch(() => undefined);
        }
      }

      res.status(201).json({
        mediaType: spec.mediaType,
        url: `${baseUrl}/${encodeURIComponent(file.filename)}`,
        thumbUrl,
        width,
        height,
        mimeType: mime,
        size: file.size,
        filename: file.originalname.slice(0, 120),
      });
    })
  );

  router.get('/media/:filename', requireRoomAuth, (req: AuthenticatedRequest, res: Response) => {
    const auth = req.auth!;
    const filename = String(req.params.filename || '');
    if (!/^[A-Za-z0-9._-]+$/.test(filename) || filename.includes('..')) {
      res.status(400).json({ error: 'Invalid filename' });
      return;
    }

    const filePath = path.join(config.uploadDirResolved, String(auth.roomId), filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }

    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath, { dotfiles: 'deny' });
  });

  return router;
}
