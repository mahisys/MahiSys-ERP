import { createHmac, timingSafeEqual } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';

/** Object storage adapter (SPEC §3.2: S3-compatible; MinIO in dev). */
export interface StorageAdapter {
  put(key: string, data: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<Buffer>;
}

/** Local-disk storage for development, tests and single-server installs without MinIO. */
export class LocalDiskStorage implements StorageAdapter {
  constructor(private readonly root: string) {}
  private resolve(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(path.resolve(this.root) + path.sep)) throw new Error('invalid storage key');
    return p;
  }
  async put(key: string, data: Buffer) {
    const p = this.resolve(key);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, data);
  }
  async get(key: string) {
    return fs.readFile(this.resolve(key));
  }
}

/** Signed, expiring download tokens: base64url(fileId.expiry).hmac */
export function signFileToken(fileId: string, expiresAt: Date, secret: string): string {
  const body = Buffer.from(`${fileId}.${expiresAt.getTime()}`).toString('base64url');
  const mac = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function verifyFileToken(token: string, secret: string, now: Date): string | null {
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const [fileId, exp] = Buffer.from(body, 'base64url').toString().split('.');
  if (!fileId || !(Number(exp) > now.getTime())) return null;
  return fileId;
}
