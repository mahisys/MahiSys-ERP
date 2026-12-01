import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { OfflineQueue, idbStore, memoryStore, newClientEntryId, isNetworkFailure, type SyncSender } from '@/lib/offlineQueue';

const entry = (n: number) => ({ job_card_id: `jc-${n}`, good_qty: n, start_at: '2026-12-01T03:30:00.000Z', end_at: '2026-12-01T04:30:00.000Z' });
const networkDown = () => new ApiError('Cannot reach the server.', 0, 'network', undefined, true);

describe('offline queue', () => {
  it('queues an entry when the network is down and keeps its client_entry_id', async () => {
    const q = new OfflineQueue(memoryStore(), vi.fn());
    const r = await q.submit('entry', entry(5), () => Promise.reject(networkDown()));
    expect(r.queued).toBe(true);
    const [p] = await q.pending();
    expect(p.client_entry_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(p.payload.client_entry_id).toBe(p.client_entry_id);
    expect(p.payload.good_qty).toBe(5);
  });

  it('does not queue server refusals; they surface to the operator', async () => {
    const q = new OfflineQueue(memoryStore(), vi.fn());
    await expect(q.submit('entry', entry(1), () => Promise.reject(new ApiError('Job card is completed', 422)))).rejects.toThrow('Job card is completed');
    expect(await q.pending()).toHaveLength(0);
  });

  it('syncs oldest first, removes accepted entries and keeps refused ones with the reason', async () => {
    let t = 0;
    const send = vi.fn<SyncSender>(async (entries) => ({ results: entries.map((e) => ({ id: e.client_entry_id as string, ok: e.job_card_id !== 'jc-2', error: e.job_card_id === 'jc-2' ? 'Unknown job card' : undefined })) }));
    const q = new OfflineQueue(memoryStore(), send, () => new Date(Date.UTC(2026, 11, 1, 0, 0, t++)));
    for (const n of [1, 2, 3]) await q.enqueue('entry', entry(n));
    const r = await q.sync();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].map((e) => e.job_card_id)).toEqual(['jc-1', 'jc-2', 'jc-3']);
    expect(send.mock.calls[0][0][0].kind).toBe('entry');
    expect(r).toEqual({ sent: 2, failed: 1, remaining: 1 });
    const [left] = await q.pending();
    expect(left.last_error).toBe('Unknown job card');
    expect(left.attempts).toBe(1);
  });

  it('keeps everything when the network drops during sync, and re-sends the same ids (idempotent server)', async () => {
    const store = memoryStore();
    const failing = new OfflineQueue(store, () => Promise.reject(networkDown()));
    const e = await failing.enqueue('entry', entry(7));
    expect((await failing.sync()).remaining).toBe(1);
    const send = vi.fn<SyncSender>(async (entries) => ({ results: entries.map((x) => ({ id: x.client_entry_id as string, ok: true })) }));
    const ok = new OfflineQueue(store, send);
    expect(await ok.sync()).toEqual({ sent: 1, failed: 0, remaining: 0 });
    expect(send.mock.calls[0][0][0].client_entry_id).toBe(e.client_entry_id);
  });

  it('shares one run when sync is called twice at once', async () => {
    const send = vi.fn<SyncSender>(async (entries) => ({ results: entries.map((x) => ({ id: x.client_entry_id as string, ok: true })) }));
    const q = new OfflineQueue(memoryStore(), send);
    await q.enqueue('entry', entry(1));
    await Promise.all([q.sync(), q.sync()]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('persists in IndexedDB across queue instances', async () => {
    const a = new OfflineQueue(idbStore('test-db'), vi.fn());
    await a.enqueue('downtime', { machine_id: 'm1', reason_code: 'breakdown', start_at: '2026-12-01T04:10:00.000Z' });
    const b = new OfflineQueue(idbStore('test-db'), vi.fn());
    const [p] = await b.pending();
    expect(p.kind).toBe('downtime');
    expect(p.payload.machine_id).toBe('m1');
  });

  it('classifies failures', () => {
    expect(isNetworkFailure(networkDown())).toBe(true);
    expect(isNetworkFailure(new ApiError('bad', 503))).toBe(true);
    expect(isNetworkFailure(new ApiError('bad', 422))).toBe(false);
    expect(newClientEntryId()).not.toBe(newClientEntryId());
  });
});

describe('offline start / pause', () => {
  it('queues a start when offline and syncs it as kind "start"', async () => {
    const send = vi.fn<SyncSender>(async (entries) => ({ results: entries.map((x) => ({ id: x.client_entry_id as string, ok: true })) }));
    const q = new OfflineQueue(memoryStore(), send);
    const r = await q.submit('start', { job_card_id: 'jc-9', machine_id: 'm-1' }, () => Promise.reject(networkDown()));
    expect(r.queued).toBe(true);
    await q.sync();
    expect(send.mock.calls[0][0][0]).toMatchObject({ kind: 'start', job_card_id: 'jc-9', machine_id: 'm-1' });
    expect(typeof send.mock.calls[0][0][0].client_entry_id).toBe('string');
  });
});
