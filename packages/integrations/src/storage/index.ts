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

/**
 * Google Cloud Storage (SPEC §3.2 object storage; Cloud Run has no persistent disk).
 * Authenticates with Application Default Credentials — on Cloud Run, the service's own
 * service account — so no key files are deployed. Objects are private; downloads go through
 * the API's signed, expiring links.
 */
export class GcsStorage implements StorageAdapter {
  private bucketP: Promise<any>;
  constructor(bucket: string) {
    this.bucketP = import('@google-cloud/storage').then(({ Storage }) => new Storage().bucket(bucket));
  }
  async put(key: string, data: Buffer, mime: string) {
    const b = await this.bucketP;
    await b.file(key).save(data, { contentType: mime, resumable: false, metadata: { cacheControl: 'private, no-store' } });
  }
  async get(key: string) {
    const b = await this.bucketP;
    const [buf] = await b.file(key).download();
    return buf as Buffer;
  }
}

/** Pick the adapter from configuration: STORAGE_ADAPTER=gcs (with GCS_BUCKET) or local disk (FILES_DIR). */
export function storageFromEnv(env: NodeJS.ProcessEnv, localDir: string): StorageAdapter {
  if ((env.STORAGE_ADAPTER ?? 'local') === 'gcs') {
    if (!env.GCS_BUCKET) throw new Error('STORAGE_ADAPTER=gcs needs GCS_BUCKET');
    return new GcsStorage(env.GCS_BUCKET);
  }
  return new LocalDiskStorage(env.FILES_DIR ?? localDir);
}
