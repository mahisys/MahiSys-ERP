'use client';
/**
 * Operator mobile page (SPEC §13.3 pattern 6, §8.7): single column, language switch,
 * scan or type the job-card QR token, three large actions and a numeric keypad.
 * Entries that cannot reach the server go to the IndexedDB queue and sync later.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Pill, formatQty, humanize, useToast, type Tone } from '@mahisys/ui';
import { LOCALES, isLocale, translator, type Locale } from '@mahisys/i18n';
import { api, getSessionUser, getToken, post, ApiError } from '@/lib/api';
import { OfflineQueue, idbStore, memoryStore } from '@/lib/offlineQueue';
import type { JobCard } from '@/lib/types';

interface QrResult { job_card: JobCard & { work_order: { doc_no: string; item_id: string; qty: string }; rework_qty?: string }; item: { code: string; name: string; uom: string }; drawing: { number: string; revision: string; file_id: string | null } | null }

const LOCALE_KEY = 'mahisys.locale';
const REASONS = ['dimension', 'surface', 'material', 'setup', 'other'] as const;
const STATUS_TONE: Record<string, Tone> = { ready: 'b', running: 'g', paused: 'a', completed: 'c' };

type BarcodeDetectorLike = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

function useQueue() {
  return useMemo(() => {
    const store = typeof indexedDB !== 'undefined' ? idbStore() : memoryStore();
    return new OfflineQueue(store, (entries) => post<{ results: { id: string; ok: boolean; error?: string }[] }>('/production/sync', { entries }));
  }, []);
}

function CameraScan({ onCode, onClose, label }: { onCode: (c: string) => void; onClose: () => void; label: string }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const det = Detector ? new Detector({ formats: ['qr_code'] }) : null;
        while (!stop && det && video.current) {
          const codes = await det.detect(video.current).catch(() => []);
          if (codes[0]?.rawValue) {
            onCode(codes[0].rawValue.replace(/^.*[?&]token=/, ''));
            return;
          }
          await new Promise((r) => setTimeout(r, 300));
        }
      } catch {
        onClose();
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode, onClose]);
  return (
    <div className="card" style={{ padding: 10 }}>
      <video ref={video} playsInline muted style={{ width: '100%', borderRadius: 10 }} aria-label={label} />
      <button className="btn big" style={{ marginTop: 10 }} onClick={onClose}>
        ✕
      </button>
    </div>
  );
}

function Operator() {
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const queue = useQueue();
  const [locale, setLocale] = useState<Locale>('en');
  const tr = useMemo(() => translator(locale), [locale]);
  const [token, setToken] = useState(params.get('token') ?? '');
  const [data, setData] = useState<QrResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [field, setField] = useState<'good' | 'reject'>('good');
  const [good, setGood] = useState('');
  const [reject, setReject] = useState('');
  const [reason, setReason] = useState<(typeof REASONS)[number]>('dimension');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(0);
  const [online, setOnline] = useState(true);
  const [scan, setScan] = useState(false);
  const sessionStart = useRef<string>(new Date().toISOString());
  const [userName, setUserName] = useState('');
  const [canCamera, setCanCamera] = useState(false);

  useEffect(() => {
    if (!getToken()) {
      router.replace(`/login?otp=1&next=${encodeURIComponent('/operator' + window.location.search)}`);
      return;
    }
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(LOCALE_KEY);
    } catch {
      /* private mode */
    }
    setUserName(getSessionUser()?.name ?? '');
    setCanCamera(!!navigator.mediaDevices?.getUserMedia);
    const l = saved ?? getSessionUser()?.locale;
    if (isLocale(l)) setLocale(l);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, [router]);

  const refreshPending = useCallback(async () => setPending((await queue.pending()).length), [queue]);
  const sync = useCallback(
    async (manual = false) => {
      try {
        const r = await queue.sync();
        setPending(r.remaining);
        if (manual || r.sent) toast(r.remaining === 0 ? tr('operator.synced') : tr('operator.queued', { count: r.remaining }), r.failed ? 'bad' : 'ok');
      } catch (e) {
        toast((e as Error).message, 'bad');
      }
    },
    [queue, toast, tr],
  );

  useEffect(() => {
    setOnline(navigator.onLine);
    refreshPending();
    sync();
    const on = () => {
      setOnline(true);
      sync();
    };
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, [refreshPending, sync]);

  const load = useCallback(
    async (tk: string) => {
      if (!tk.trim()) return;
      setLoading(true);
      setErr(null);
      try {
        const r = await api<QrResult>(`/production/job-cards/qr/${encodeURIComponent(tk.trim())}`);
        setData(r);
        setGood('');
        setReject('');
        sessionStart.current = r.job_card.actual_start ?? new Date().toISOString();
      } catch (e) {
        setData(null);
        setErr(e instanceof ApiError && e.status === 404 ? `${tk}: ?` : (e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    const tk = params.get('token');
    if (tk && getToken()) load(tk);
  }, [params, load]);

  const changeLocale = (l: Locale) => {
    setLocale(l);
    try {
      localStorage.setItem(LOCALE_KEY, l);
    } catch {
      /* ignore */
    }
  };

  const jc = data?.job_card;

  async function action(kind: 'start' | 'pause') {
    if (!jc || !data) return;
    setBusy(true);
    try {
      const r = await queue.submit(kind, { job_card_id: jc.id, machine_id: jc.machine_id ?? undefined }, (p) => post(`/production/job-cards/${jc.id}/${kind}`, p));
      if (r.queued) {
        // Offline: show the new state now; the queued start/pause syncs later (idempotent).
        toast(tr('common.error.network'), 'info');
        setData({ ...data, job_card: { ...jc, status: kind === 'start' ? 'running' : 'paused' } });
        await refreshPending();
      } else {
        toast(tr(kind === 'start' ? 'operator.started' : 'operator.paused'), 'ok');
        await load(jc.qr_token);
      }
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  async function saveEntry(complete: boolean) {
    if (!jc) return;
    const g = Number(good || 0);
    const rj = Number(reject || 0);
    setBusy(true);
    try {
      const payload = {
        job_card_id: jc.id,
        machine_id: jc.machine_id ?? undefined,
        start_at: sessionStart.current,
        end_at: new Date().toISOString(),
        good_qty: g,
        reject_qty: rj,
        reject_reason: rj > 0 ? reason : undefined,
        complete,
      };
      const r = await queue.submit('entry', payload, (p) => post('/production/entries', p));
      if (r.queued) {
        toast(tr('common.error.network'), 'info');
        await refreshPending();
      } else {
        toast(complete ? tr('operator.completed') : tr('operator.saved', { good: g, reject: rj }), 'ok');
        sessionStart.current = new Date().toISOString();
        await load(jc.qr_token);
      }
      setGood('');
      setReject('');
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  const press = (k: string) => {
    const set = field === 'good' ? setGood : setReject;
    const cur = field === 'good' ? good : reject;
    if (k === '⌫') set(cur.slice(0, -1));
    else if (k === '.') set(cur.includes('.') ? cur : `${cur || '0'}.`);
    else set((cur === '0' ? '' : cur) + k);
  };

  return (
    <div className="op">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div className="lm" aria-hidden="true">M</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontFamily: 'Space Grotesk', fontWeight: 700, fontSize: 19 }}>{tr('operator.title')}</div>
          <div className="sub" style={{ marginTop: 0 }}>
            {userName} · <span className={online ? 'g' : 'r'}>{online ? tr('common.online') : tr('common.offline')}</span>
          </div>
        </div>
      </div>
      <div className="seg" role="group" aria-label={tr('common.language')}>
        {LOCALES.map((l) => (
          <button key={l.code} className={l.code === locale ? 'on' : undefined} lang={l.code} onClick={() => changeLocale(l.code)}>
            {l.label}
          </button>
        ))}
      </div>
      {pending > 0 && (
        <div className="note pa" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <span>{tr('operator.queued', { count: pending })}</span>
          <button className="btn" style={{ minHeight: 44 }} onClick={() => sync(true)}>
            {tr('operator.syncNow')}
          </button>
        </div>
      )}

      {!data && (
        <div className="card">
          <label className="lbl" htmlFor="tok" style={{ fontSize: 14, marginBottom: 8 }}>
            {tr('operator.scanPrompt')}
          </label>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              load(token);
            }}
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            <input id="tok" className="inp" style={{ minHeight: 52, fontSize: 18 }} autoCapitalize="characters" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={tr('operator.scanPlaceholder')} />
            <button type="submit" className="btn pri big" disabled={loading || !token.trim()}>
              {loading ? tr('common.loading') : tr('operator.open')}
            </button>
            {canCamera && (
              <button type="button" className="btn big" onClick={() => setScan(true)}>
                {tr('operator.scanCamera')}
              </button>
            )}
          </form>
          {err && <div className="note pr" style={{ marginTop: 10 }} role="alert">{err}</div>}
          {scan && (
            <div style={{ marginTop: 10 }}>
              <CameraScan label={tr('operator.scanCamera')} onClose={() => setScan(false)} onCode={(c) => { setScan(false); setToken(c); load(c); }} />
            </div>
          )}
        </div>
      )}

      {data && jc && (
        <>
          <div className="card ai" style={{ padding: '16px 18px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span className="tag">{jc.doc_no}</span>
              <Pill tone={STATUS_TONE[jc.status] ?? 'n'}>{tr(`operator.status.${jc.status}`).startsWith('operator.') ? humanize(jc.status) : tr(`operator.status.${jc.status}`)}</Pill>
            </div>
            <h2 style={{ marginBottom: 8 }}>{`${jc.work_order.doc_no} · ${tr('operator.operation')} ${jc.seq} ${jc.operation_name}`}</h2>
            <div className="ait">
              {data.item.name} ({data.item.code})
              <br />
              {tr('operator.planned')} {formatQty(jc.planned_qty)} · {tr('operator.doneQty')} {formatQty(jc.good_qty)} · {tr('operator.stdCycle', { min: formatQty(jc.cycle_minutes) })}
            </div>
            <div className="ait" style={{ marginBottom: 0 }}>
              {tr('operator.drawing')}: {data.drawing ? <b>{`${data.drawing.number} · ${tr('operator.drawingRev', { rev: data.drawing.revision })}`}</b> : <span style={{ color: '#3DE2E5' }}>{tr('operator.noDrawing')}</span>}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
            <button className="btn pri big" disabled={busy || !['ready', 'paused'].includes(jc.status)} onClick={() => action('start')}>
              {tr('operator.start')}
            </button>
            <button className="btn big" disabled={busy || jc.status !== 'running'} onClick={() => action('pause')}>
              {tr('operator.pause')}
            </button>
            <button className="btn cy big" disabled={busy || jc.status === 'completed'} onClick={() => saveEntry(true)}>
              {tr('operator.complete')}
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <button className={`qty${field === 'good' ? ' on' : ''}`} onClick={() => setField('good')} aria-pressed={field === 'good'}>
              <small className="kl" style={{ display: 'block' }}>{tr('operator.good')}</small>
              <b className="g">{good || '0'}</b>
            </button>
            <button className={`qty${field === 'reject' ? ' on' : ''}`} onClick={() => setField('reject')} aria-pressed={field === 'reject'}>
              <small className="kl" style={{ display: 'block' }}>{tr('operator.reject')}</small>
              <b className="r">{reject || '0'}</b>
            </button>
          </div>
          <div className="keypad">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'].map((k) => (
              <button key={k} className="key" onClick={() => press(k)} aria-label={k === '⌫' ? tr('common.clear') : k}>
                {k}
              </button>
            ))}
          </div>
          {Number(reject || 0) > 0 && (
            <div>
              <label className="lbl" htmlFor="why" style={{ fontSize: 13 }}>{tr('operator.rejectReason')}</label>
              <select id="why" className="inp" style={{ minHeight: 48 }} value={reason} onChange={(e) => setReason(e.target.value as (typeof REASONS)[number])}>
                {REASONS.map((r) => (
                  <option key={r} value={r}>{tr(`operator.reason.${r}`)}</option>
                ))}
              </select>
            </div>
          )}
          <button className="btn pri big" disabled={busy || (!Number(good || 0) && !Number(reject || 0)) || jc.status === 'completed'} onClick={() => saveEntry(false)}>
            {tr('operator.submit')}
          </button>
          <button
            className="btn big"
            onClick={() => {
              setData(null);
              setToken('');
              router.replace('/operator');
            }}
          >
            {tr('operator.scanAnother')}
          </button>
        </>
      )}
    </div>
  );
}

export default function OperatorPage() {
  return (
    <Suspense fallback={null}>
      <Operator />
    </Suspense>
  );
}
