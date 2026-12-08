import crypto from 'node:crypto';
import { config } from '../config/env.js';

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;

export interface EncryptedBlob {
  bodyEnc: Buffer;
  iv: Buffer;
  tag: Buffer;
}

/**
 * Encrypts plaintext message body using AES-256-GCM with a random 12-byte IV.
 * Treats the payload as an opaque UTF-8 blob so E2E ciphertext can replace it later
 * without any schema changes.
 */
export function encryptMessageBody(plaintext: string): EncryptedBlob {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGO, config.messageKeyBuffer, iv);
  const bodyEnc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { bodyEnc, iv, tag };
}

/**
 * Decrypts AES-256-GCM ciphertext stored in `messages`.
 */
export function decryptMessageBody(bodyEnc: Buffer, iv: Buffer, tag: Buffer): string {
  const decipher = crypto.createDecipheriv(ALGO, config.messageKeyBuffer, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(bodyEnc), decipher.final()]);
  return plain.toString('utf8');
}

export function generateDeviceToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}
