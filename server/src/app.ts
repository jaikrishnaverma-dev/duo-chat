import express, { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config/env.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { createRoomsRouter, RoomsRouterHooks } from './routes/rooms.js';
import { createInvitesRouter } from './routes/invites.js';
import { createContactsRouter } from './routes/contacts.js';
import { createPinRouter } from './routes/pin.js';
import { createAiRouter } from './routes/ai.js';
import { createAuthRouter } from './routes/auth.js';
import { createMessagesRouter } from './routes/messages.js';
import { createPushRouter, PushRouterHooks } from './routes/push.js';
import { createUploadsRouter } from './routes/uploads.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface CreateAppOptions {
  roomHooks?: RoomsRouterHooks;
  pushHooks?: PushRouterHooks;
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const app = express();
  app.disable('x-powered-by');

  if (config.isProd) {
    app.set('trust proxy', 1);
  }

  app.use(
    helmet({
      referrerPolicy: { policy: 'no-referrer' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:', 'http:'],
          mediaSrc: ["'self'", 'blob:', 'https:', 'http:'],
          frameSrc: ["'self'", 'https://www.youtube-nocookie.com', 'https://www.youtube.com'],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          workerSrc: ["'self'", 'blob:'],
          manifestSrc: ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );

  // Privacy-safe request logger (omits tokens, bodies, and query parameters)
  if (config.NODE_ENV !== 'test') {
    app.use((req, res, next) => {
      const start = Date.now();
      res.on('finish', () => {
        const ms = Date.now() - start;
        const cleanPath = req.originalUrl.split('?')[0];
        console.log(`[http] ${req.method} ${cleanPath} ${res.statusCode} ${ms}ms`);
      });
      next();
    });
  }

  const allowedOrigins = config.CLIENT_ORIGIN.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(new Error('CORS_DENIED'));
        }
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '256kb' }));
  app.use(cookieParser());
  app.use('/api', apiLimiter);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'duo' });
  });

  app.use('/api/auth', createAuthRouter());
  app.use('/api/pin', createPinRouter());
  app.use('/api/ai', createAiRouter());
  app.use('/api/contacts', createContactsRouter());
  app.use('/api/invites', createInvitesRouter({ onPartnerJoined: options.roomHooks?.onPartnerJoined }));
  app.use('/api/rooms', createRoomsRouter(options.roomHooks));
  app.use('/api/rooms/:slug/messages', createMessagesRouter());
  app.use('/api/rooms/:slug', createUploadsRouter());
  app.use('/api/push', createPushRouter(options.pushHooks));

  // Serve built client in production if present
  const clientDist = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.message === 'CORS_DENIED') {
      res.status(403).json({ error: 'Origin not allowed' });
      return;
    }
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
      res.status(400).json({ error: 'Malformed JSON body' });
      return;
    }
    console.error('[error]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
