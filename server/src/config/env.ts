import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');
dotenv.config({ path: rootEnvPath });
dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  APP_URL: z.string().url().default('http://localhost:5173'),
  CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
  COOKIE_SECURE: z
    .enum(['true', 'false', ''])
    .optional()
    .transform((v) => (v === 'true' ? true : v === 'false' ? false : undefined)),
  DB_HOST: z.string().min(1).default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().positive().default(3306),
  DB_USER: z.string().min(1).default('root'),
  DB_PASSWORD: z.string().default(''),
  DB_NAME: z.string().min(1).default('duo'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  MESSAGE_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'MESSAGE_KEY must be a 64-char hex string (32 bytes)'),
  VAPID_PUBLIC_KEY: z.string().optional().default(''),
  VAPID_PRIVATE_KEY: z.string().optional().default(''),
  VAPID_SUBJECT: z.string().optional().default('mailto:hello@example.com'),
  UPLOAD_DIR: z.string().default('./uploads'),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  SPENT_FRONTEND_URL: z.string().url().default('https://apptiva.in'),
  SPENT_API_URL: z.string().url().default('https://apptiva.in/backend/api'),
  ECO_APP_KEY: z.string().min(1).default('duo'),
  ECO_CLIENT_SECRET: z.string().optional().default(''),
  ECO_REDIRECT_URI: z.string().optional().default(''),
  OPENROUTER_API_KEY: z.string().optional().default(''),
  OPENROUTER_API_KEY_2: z.string().optional().default(''),
  OPENROUTER_API_KEYS: z.string().optional().default(''),
  OPENROUTER_MODEL: z.string().default('openrouter/free'),
  MCP_HUB_URL: z.string().url().default('https://mcphub.apptiva.in'),
});

export type AppConfig = ReturnType<typeof loadConfig>;

export function loadConfig() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const data = parsed.data;
  const isProd = data.NODE_ENV === 'production';
  const cookieSecure = data.COOKIE_SECURE ?? (isProd && data.APP_URL.startsWith('https://'));
  const ecoRedirectUri =
    data.ECO_REDIRECT_URI || `${data.APP_URL.replace(/\/$/, '')}/api/auth/eco/callback`;

  const openrouterApiKeys = Array.from(
    new Set(
      [
        data.OPENROUTER_API_KEY,
        data.OPENROUTER_API_KEY_2,
        ...data.OPENROUTER_API_KEYS.split(','),
      ]
        .map((k) => k.trim())
        .filter(Boolean)
    )
  );

  return {
    ...data,
    openrouterApiKeys,
    isProd,
    cookieSecure,
    ecoRedirectUri,
    messageKeyBuffer: Buffer.from(data.MESSAGE_KEY, 'hex'),
    uploadDirResolved: path.resolve(__dirname, '../../../', data.UPLOAD_DIR),
  };
}

export const config = loadConfig();
