import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/**
 * Encryption for integration credentials (GSP, WhatsApp, bank) stored per GSTIN (SPEC §10.1, §14).
 * AES-256-GCM with a key derived from SECRETS_KEY; output "v1:<iv>:<tag>:<ciphertext>" (base64url).
 */
const key = () => {
  const k = process.env.SECRETS_KEY;
  if (!k && process.env.NODE_ENV === 'production') throw new Error('SECRETS_KEY must be set in production');
  return createHash('sha256').update(k || 'dev-only-secret-change-me').digest();
};

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), enc.toString('base64url')].join(':');
}

export function decryptSecret(blob: string): string {
  const [v, iv, tag, enc] = blob.split(':');
  if (v !== 'v1') throw new Error('unknown secret format');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
}
