/**
 * Shop-floor offline queue (SPEC §2 rule 10, §8.7). When a production entry cannot reach
 * the server for network reasons it is stored in IndexedDB with a `client_entry_id`
 * (uuid) and sent later in a batch to POST /production/sync. The server is idempotent on
 * client_entry_id, so re-sending after a half-finished sync never creates duplicates.
 */
import { ApiError } from './api';

/** Production entries, downtime, and job-card start/pause (all idempotent on client_entry_id). */
export type QueuedKind = 'entry' | 'downtime' | 'start' | 'pause';

export interface QueuedEntry {
  client_entry_id: string;
  kind: QueuedKind;
  payload: Record<string, unknown>;
  queued_at: string;
  attempts: number;
  last_error?: string;
}

export interface QueueStore {
  all(): Promise<QueuedEntry[]>;
  put(e: QueuedEntry): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface SyncResult {
  id: string;
  ok: boolean;
  error?: string;
}

export type SyncSender = (entries: Record<string, unknown>[]) => Promise<{ results: SyncResult[] }>;

export function newClientEntryId(): string {
  const c: Crypto | undefined = typeof crypto !== 'undefined' ? crypto : undefined;
  if (c?.randomUUID) return c.randomUUID();
  // RFC 4122 v4 from getRandomValues (older Android WebViews).
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** True when the failure means "could not talk to the server", not "server said no". */
export function isNetworkFailure(e: unknown): boolean {
  if (e instanceof ApiError) return e.network || e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504;
  return e instanceof TypeError;
}

const DB_STORE = 'entries';

/** IndexedDB-backed store. */
export function idbStore(dbName = 'mahisys-offline'): QueueStore {
  let dbp: Promise<IDBDatabase> | null = null;
  const open = () =>
    (dbp ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE, { keyPath: 'client_entry_id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const run = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest) =>
    open().then(
      (db) =>
        new Promise<T>((resolve, reject) => {
          const tx = db.transaction(DB_STORE, mode);
          const r = fn(tx.objectStore(DB_STORE));
          tx.oncomplete = () => resolve(r.result as T);
          tx.onerror = () => reject(tx.error);
        }),
    );
  return {
    all: async () => ((await run<QueuedEntry[]>('readonly', (s) => s.getAll())) ?? []).sort((a, b) => a.queued_at.localeCompare(b.queued_at)),
    put: async (e) => {
      await run('readwrite', (s) => s.put(e));
    },
    remove: async (id) => {
      await run('readwrite', (s) => s.delete(id));
    },
  };
}

/** In-memory store (tests, and browsers without IndexedDB). */
export function memoryStore(): QueueStore {
  const m = new Map<string, QueuedEntry>();
  return {
    all: async () => [...m.values()].sort((a, b) => a.queued_at.localeCompare(b.queued_at)),
    put: async (e) => void m.set(e.client_entry_id, { ...e }),
    remove: async (id) => void m.delete(id),
  };
}

export const SYNC_BATCH = 200;

export class OfflineQueue {
  private syncing: Promise<{ sent: number; failed: number; remaining: number }> | null = null;

  constructor(private readonly store: QueueStore, private readonly send: SyncSender, private readonly now: () => Date = () => new Date()) {}

  async enqueue(kind: QueuedKind, payload: Record<string, unknown>): Promise<QueuedEntry> {
    const id = typeof payload.client_entry_id === 'string' ? payload.client_entry_id : newClientEntryId();
    const e: QueuedEntry = { client_entry_id: id, kind, payload: { ...payload, client_entry_id: id }, queued_at: this.now().toISOString(), attempts: 0 };
    await this.store.put(e);
    return e;
  }

  pending(): Promise<QueuedEntry[]> {
    return this.store.all();
  }

  /**
   * Send everything queued, oldest first, in batches. Entries the server accepted are
   * removed; entries it refused stay with the reason so a supervisor can see them. A
   * network failure stops the sync and keeps every remaining entry. Concurrent calls
   * share one run.
   */
  sync(): Promise<{ sent: number; failed: number; remaining: number }> {
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      let sent = 0;
      let failed = 0;
      try {
        const queued = await this.store.all();
        for (let i = 0; i < queued.length; i += SYNC_BATCH) {
          const batch = queued.slice(i, i + SYNC_BATCH);
          let res: { results: SyncResult[] };
          try {
            res = await this.send(batch.map((e) => ({ kind: e.kind, ...e.payload, client_entry_id: e.client_entry_id })));
          } catch (err) {
            if (isNetworkFailure(err)) break;
            throw err;
          }
          const byId = new Map(res.results.map((r) => [r.id, r]));
          for (const e of batch) {
            const r = byId.get(e.client_entry_id);
            if (r?.ok) {
              await this.store.remove(e.client_entry_id);
              sent++;
            } else {
              failed++;
              await this.store.put({ ...e, attempts: e.attempts + 1, last_error: r?.error ?? 'No result from server' });
            }
          }
        }
      } finally {
        this.syncing = null;
      }
      return { sent, failed, remaining: (await this.store.all()).length };
    })();
    return this.syncing;
  }

  /**
   * Try to send one entry now; if the network is down, queue it instead.
   * Server-side refusals (validation, permissions) are re-thrown so the operator sees them.
   */
  async submit<T>(kind: QueuedKind, payload: Record<string, unknown>, sendNow: (p: Record<string, unknown>) => Promise<T>): Promise<{ queued: false; result: T } | { queued: true; entry: QueuedEntry }> {
    const withId = { ...payload, client_entry_id: (payload.client_entry_id as string | undefined) ?? newClientEntryId() };
    try {
      return { queued: false, result: await sendNow(withId) };
    } catch (e) {
      if (!isNetworkFailure(e)) throw e;
      return { queued: true, entry: await this.enqueue(kind, withId) };
    }
  }
}
