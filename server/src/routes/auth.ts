import crypto from 'node:crypto';
import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';
import {
  clearEcoUserCookie,
  extractEcoUserFromCookies,
  normalizeEmail,
  setEcoUserCookie,
} from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const ECO_TX_COOKIE = 'duo_eco_tx';
const ECO_APPS_CACHE_MS = 5 * 60 * 1000;

export interface EcoLauncherApp {
  app_key: string;
  display_name: string;
  description: string;
  logo_url: string | null;
  app_url: string;
  icon_key: string;
}

const DEFAULT_LAUNCHER_APPS: EcoLauncherApp[] = [
  {
    app_key: 'spent',
    display_name: 'Spent App',
    description: 'Expenses, wallets & bill splitting',
    logo_url: 'https://apptiva.in/transparent_logo.png',
    app_url: 'https://apptiva.in',
    icon_key: 'wallet',
  },
  {
    app_key: 'duo',
    display_name: 'Duo',
    description: 'Private two-person chat app',
    logo_url: null,
    app_url: 'https://duo.apptiva.in',
    icon_key: 'chat',
  },
  {
    app_key: 'mcp-hub',
    display_name: 'MCP Hub',
    description: 'Daily brief, tasks & AI MCP tools',
    logo_url: null,
    app_url: 'https://mcphub.apptiva.in/brief',
    icon_key: 'hub',
  },
];

let cachedEcoApps: { at: number; apps: EcoLauncherApp[] } | null = null;

interface EcoTxPayload {
  type: 'eco_tx';
  state: string;
  verifier: string;
  returnTo: string;
}

function sanitizeReturnTo(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return '/';
  }
  return trimmed;
}

function appendQuery(pathOrUrl: string, key: string, value: string): string {
  const sep = pathOrUrl.includes('?') ? '&' : '?';
  return `${pathOrUrl}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function signEcoTx(payload: EcoTxPayload): string {
  return jwt.sign(payload, config.JWT_SECRET, { expiresIn: '10m' });
}

function verifyEcoTx(token: string | undefined): EcoTxPayload | null {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, config.JWT_SECRET) as jwt.JwtPayload;
    if (
      decoded.type !== 'eco_tx' ||
      typeof decoded.state !== 'string' ||
      typeof decoded.verifier !== 'string' ||
      typeof decoded.returnTo !== 'string'
    ) {
      return null;
    }
    return {
      type: 'eco_tx',
      state: decoded.state,
      verifier: decoded.verifier,
      returnTo: sanitizeReturnTo(decoded.returnTo),
    };
  } catch {
    return null;
  }
}

export function createAuthRouter(): Router {
  const router = Router();

  router.get('/me', (req: Request, res: Response) => {
    const user = extractEcoUserFromCookies(req.cookies);
    res.json({
      authenticated: Boolean(user),
      user,
      providerUrl: config.SPENT_FRONTEND_URL,
    });
  });

  // Same-origin proxy for the Spent App launcher registry (zero CORS issues)
  router.get('/eco/apps', async (_req: Request, res: Response) => {
    if (cachedEcoApps && Date.now() - cachedEcoApps.at < ECO_APPS_CACHE_MS) {
      res.json({ success: true, apps: cachedEcoApps.apps });
      return;
    }

    try {
      const appsUrl = `${config.SPENT_API_URL.replace(/\/$/, '')}/eco/apps.php`;
      const upstream = await fetch(appsUrl, { signal: AbortSignal.timeout(4000) });
      const data = (await upstream.json()) as { success?: boolean; apps?: EcoLauncherApp[] };
      if (data?.success && Array.isArray(data.apps) && data.apps.length > 0) {
        cachedEcoApps = { at: Date.now(), apps: data.apps };
        res.json({ success: true, apps: data.apps });
        return;
      }
    } catch {
      // Fallback gracefully when upstream is unreachable
    }

    res.json({ success: true, apps: cachedEcoApps?.apps || DEFAULT_LAUNCHER_APPS });
  });

  router.get('/eco/start', (req: Request, res: Response) => {
    const state = crypto.randomBytes(24).toString('hex');
    const { verifier, challenge } = createPkcePair();
    const returnTo = sanitizeReturnTo(req.query.returnTo);
    const mode = req.query.mode === 'signup' ? 'signup' : '';
    const prompt =
      req.query.prompt === 'none' || req.query.prompt === 'login' ? req.query.prompt : '';

    const txToken = signEcoTx({
      type: 'eco_tx',
      state,
      verifier,
      returnTo,
    });

    res.cookie(ECO_TX_COOKIE, txToken, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'lax',
      path: '/',
      maxAge: 10 * 60 * 1000,
    });

    const loginUrl = new URL(`${config.SPENT_FRONTEND_URL.replace(/\/$/, '')}/eco-login`);
    loginUrl.searchParams.set('app', config.ECO_APP_KEY);
    loginUrl.searchParams.set('redirect_uri', config.ecoRedirectUri);
    loginUrl.searchParams.set('state', state);
    loginUrl.searchParams.set('code_challenge', challenge);
    loginUrl.searchParams.set('code_challenge_method', 'S256');
    if (mode) {
      loginUrl.searchParams.set('mode', mode);
    }
    if (prompt) {
      loginUrl.searchParams.set('prompt', prompt);
    }

    res.redirect(loginUrl.toString());
  });

  router.get(
    '/eco/callback',
    asyncHandler(async (req: Request, res: Response) => {
      const cookies = (req.cookies || {}) as Record<string, string | undefined>;
      const tx = verifyEcoTx(cookies[ECO_TX_COOKIE]);

      res.clearCookie(ECO_TX_COOKIE, {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'lax',
        path: '/',
      });

      const fallbackReturn = tx?.returnTo || '/';

      const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
      if (oauthError) {
        const message =
          oauthError === 'access_denied'
            ? 'Sign in was cancelled.'
            : 'Please sign in with your Spent App account.';
        res.redirect(appendQuery(fallbackReturn, 'authError', message));
        return;
      }

      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';

      if (!tx || !code || !state || state !== tx.state) {
        res.redirect(
          appendQuery(fallbackReturn, 'authError', 'Sign in session expired. Please try again.')
        );
        return;
      }

      const exchangeBody: Record<string, string> = {
        app: config.ECO_APP_KEY,
        code,
        redirect_uri: config.ecoRedirectUri,
        code_verifier: tx.verifier,
      };
      if (config.ECO_CLIENT_SECRET) {
        exchangeBody.client_secret = config.ECO_CLIENT_SECRET;
      }

      const exchangeUrl = `${config.SPENT_API_URL.replace(/\/$/, '')}/eco/exchange.php`;

      let data: {
        success?: boolean;
        message?: string;
        user?: {
          id?: number | string;
          email?: string;
          full_name?: string;
          firstname?: string;
          lastname?: string;
        };
      };

      try {
        const exchangeRes = await fetch(exchangeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(exchangeBody),
        });
        data = (await exchangeRes.json()) as typeof data;
      } catch (err) {
        console.error('[eco-login] exchange request failed:', err);
        res.redirect(
          appendQuery(
            tx.returnTo,
            'authError',
            'Could not reach Spent App login server. Please try again.'
          )
        );
        return;
      }

      const userId = Number(data?.user?.id);
      const email = typeof data?.user?.email === 'string' ? normalizeEmail(data.user.email) : '';

      if (!data?.success || !Number.isFinite(userId) || userId <= 0 || !email) {
        res.redirect(
          appendQuery(
            tx.returnTo,
            'authError',
            data?.message || 'Unable to verify your Spent App account.'
          )
        );
        return;
      }

      const fullName =
        (data.user?.full_name || '').trim() ||
        `${data.user?.firstname || ''} ${data.user?.lastname || ''}`.trim() ||
        email.split('@')[0];

      setEcoUserCookie(res, {
        spentUserId: userId,
        email,
        name: fullName.slice(0, 40),
      });

      res.redirect(tx.returnTo);
    })
  );

  router.post('/logout', (_req: Request, res: Response) => {
    clearEcoUserCookie(res);
    res.clearCookie(ECO_TX_COOKIE, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'lax',
      path: '/',
    });
    res.json({ ok: true });
  });

  return router;
}
