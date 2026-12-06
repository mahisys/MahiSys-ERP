'use client';
/**
 * New BOM revision (POST /engineering/boms, optional POST /engineering/boms/:id/release)
 * and new routing (POST /engineering/routings, which replaces the released routing).
 * Mount only while open so each opening starts from the current BOM / routing.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Modal, useToast } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { post } from '@/lib/api';
import { can, useLookup, useMe } from '@/lib/hooks';
import { LINE_KINDS, bomBody, bomProblems, lineKindFor, paiseToRupeesText, routingBody, routingProblems, type BomLineDraft, type RoutingOpDraft } from '@/lib/masters';

const num = (v: unknown) => (v === null || v === undefined || v === '' ? '' : String(Number(v)));

/** Refetch the item page (and any other open item pages, whose BOM tree may include this item). */
function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).startsWith('/engineering/items') });
}

const cell = (basis: string) => ({ flex: `1 1 ${basis}`, minWidth: 0 });

export interface ExistingBomLine { child_item_id: string; qty: string | number; uom: string; scrap_percent: string | number; line_kind: string }

export function NewBomForm({ itemId, itemCode, copyFrom, revision, onClose }: { itemId: string; itemCode: string; copyFrom?: ExistingBomLine[]; revision: number; onClose: () => void }) {
  const items = useLookup('item');
  const me = useMe();
  const toast = useToast();
  const refresh = useRefresh();
  const blank = (): BomLineDraft => ({ child_item_id: '', qty: '', uom: '', scrap_percent: '0', line_kind: 'bought' });
  const [lines, setLines] = useState<BomLineDraft[]>(() => (copyFrom?.length ? copyFrom.map((l) => ({ child_item_id: l.child_item_id, qty: num(l.qty), uom: l.uom, scrap_percent: num(l.scrap_percent) || '0', line_kind: l.line_kind })) : [blank()]));
  const canRelease = can(me.data, 'bom', 'approve');
  const [releaseNow, setReleaseNow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const problems = bomProblems(itemId, lines);
  const upd = (i: number, p: Partial<BomLineDraft>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));

  const save = async () => {
    setTried(true);
    if (problems.length) return;
    setBusy(true);
    try {
      const bom = await post<{ id: string; revision: number }>('/engineering/boms', bomBody(itemId, lines));
      if (releaseNow) await post(`/engineering/boms/${bom.id}/release`);
      toast(releaseNow ? `BOM rev ${bom.revision} saved and released. Planning now uses it.` : `BOM rev ${bom.revision} saved as a draft. Release it to use it for planning and costing.`, 'ok');
      await refresh();
      onClose();
    } catch (e) {
      toast((e as Error).message, 'bad');
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={`New BOM · ${itemCode} rev ${revision}`}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : releaseNow ? 'Save and release' : 'Save draft'}</Button>
        </>
      }
    >
      <div className="sub" style={{ fontSize: 13, marginBottom: 10 }}>
        Quantities are per one {itemCode}. Scrap % is extra material issued for losses.{copyFrom?.length ? ' Lines are copied from the latest BOM; change what is different.' : ''}
      </div>
      {lines.map((l, i) => (
        <div key={i} style={{ border: '1px solid #E4E8F3', borderRadius: 10, padding: '10px 10px 0', marginBottom: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <b style={{ fontSize: 13 }}>Line {i + 1}</b>
            {lines.length > 1 && (
              <button className="link" style={{ fontSize: 13 }} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                Remove
              </button>
            )}
          </div>
          <Field label="Item" id={`bl-i-${i}`}>
            <Select
              id={`bl-i-${i}`}
              value={l.child_item_id}
              onChange={(v) => {
                const it = items.map.get(v);
                upd(i, { child_item_id: v, uom: (it?.uom as string) ?? l.uom, line_kind: it ? lineKindFor(it.make_or_buy) : l.line_kind });
              }}
              options={items.rows.filter((r) => r.id !== itemId).map((r) => ({ value: r.id, label: `${r.code} · ${r.name}` }))}
            />
          </Field>
          <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: 10 }}>
            <div style={cell('80px')}>
              <Field label="Qty" id={`bl-q-${i}`}><input id={`bl-q-${i}`} className="inp" inputMode="decimal" value={l.qty} onChange={(e) => upd(i, { qty: e.target.value })} /></Field>
            </div>
            <div style={cell('70px')}>
              <Field label="Unit" id={`bl-u-${i}`}><input id={`bl-u-${i}`} className="inp" value={l.uom} onChange={(e) => upd(i, { uom: e.target.value.toUpperCase() })} /></Field>
            </div>
            <div style={cell('70px')}>
              <Field label="Scrap %" id={`bl-s-${i}`}><input id={`bl-s-${i}`} className="inp" inputMode="decimal" value={l.scrap_percent} onChange={(e) => upd(i, { scrap_percent: e.target.value })} /></Field>
            </div>
            <div style={cell('120px')}>
              <Field label="Type" id={`bl-k-${i}`}><Select id={`bl-k-${i}`} value={l.line_kind} onChange={(v) => upd(i, { line_kind: v || 'bought' })} options={LINE_KINDS} /></Field>
            </div>
          </div>
        </div>
      ))}
      <Button small onClick={() => setLines((ls) => [...ls, blank()])}>+ Add line</Button>
      {canRelease && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, marginTop: 12 }}>
          <input type="checkbox" checked={releaseNow} onChange={(e) => setReleaseNow(e.target.checked)} />
          Release now (replaces the current released BOM)
        </label>
      )}
      {tried && problems.length > 0 && (
        <div className="err" style={{ marginTop: 10 }}>
          {problems.map((p) => <div key={p}>{p}</div>)}
        </div>
      )}
    </Modal>
  );
}

export interface ExistingOp { seq: number; name: string; work_centre_id: string; setup_minutes: string | number; cycle_minutes: string | number; is_outside: boolean; jobwork_vendor_id: string | null; jobwork_rate_paise?: string | null; is_inspection_point: boolean }

export function NewRoutingForm({ itemId, itemCode, copyFrom, onClose }: { itemId: string; itemCode: string; copyFrom?: ExistingOp[]; onClose: () => void }) {
  const wcs = useLookup('work_centre');
  const vendors = useLookup('vendor');
  const toast = useToast();
  const refresh = useRefresh();
  const blank = (seq: number): RoutingOpDraft => ({ seq: String(seq), name: '', work_centre_id: '', setup_minutes: '0', cycle_minutes: '', is_outside: false, jobwork_vendor_id: '', rate: '', is_inspection_point: false });
  const [ops, setOps] = useState<RoutingOpDraft[]>(() =>
    copyFrom?.length
      ? copyFrom.map((o) => ({ seq: String(o.seq), name: o.name, work_centre_id: o.work_centre_id, setup_minutes: num(o.setup_minutes), cycle_minutes: num(o.cycle_minutes), is_outside: o.is_outside, jobwork_vendor_id: o.jobwork_vendor_id ?? '', rate: paiseToRupeesText(o.jobwork_rate_paise ?? '') === '0' ? '' : paiseToRupeesText(o.jobwork_rate_paise ?? ''), is_inspection_point: o.is_inspection_point }))
      : [blank(10)],
  );
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const problems = routingProblems(ops);
  const upd = (i: number, p: Partial<RoutingOpDraft>) => setOps((xs) => xs.map((o, j) => (j === i ? { ...o, ...p } : o)));

  const save = async () => {
    setTried(true);
    if (problems.length) return;
    setBusy(true);
    try {
      const r = await post<{ revision: number }>('/engineering/routings', routingBody(itemId, ops));
      toast(`Routing rev ${r.revision} saved. New work orders use these operations.`, 'ok');
      await refresh();
      onClose();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={`New routing · ${itemCode}`}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save routing'}</Button>
        </>
      }
    >
      <div className="sub" style={{ fontSize: 13, marginBottom: 10 }}>
        List the operations in order. Times are in minutes; cycle time is per piece. Saving replaces the current routing{copyFrom?.length ? ' (its operations are copied below)' : ''}.
      </div>
      {ops.map((o, i) => (
        <div key={i} style={{ border: '1px solid #E4E8F3', borderRadius: 10, padding: '10px 10px 0', marginBottom: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <b style={{ fontSize: 13 }}>Operation {i + 1}</b>
            {ops.length > 1 && (
              <button className="link" style={{ fontSize: 13 }} onClick={() => setOps((xs) => xs.filter((_, j) => j !== i))}>
                Remove
              </button>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: 10 }}>
            <div style={cell('60px')}>
              <Field label="Step no." id={`ro-s-${i}`}><input id={`ro-s-${i}`} className="inp" inputMode="numeric" value={o.seq} onChange={(e) => upd(i, { seq: e.target.value.replace(/\D/g, '') })} /></Field>
            </div>
            <div style={cell('200px')}>
              <Field label="Operation" id={`ro-n-${i}`}><input id={`ro-n-${i}`} className="inp" value={o.name} placeholder="CNC turning" onChange={(e) => upd(i, { name: e.target.value })} /></Field>
            </div>
          </div>
          <Field label="Work centre" id={`ro-w-${i}`}>
            <Select
              id={`ro-w-${i}`}
              value={o.work_centre_id}
              onChange={(v) => {
                const outside = !!wcs.map.get(v)?.is_outside;
                upd(i, { work_centre_id: v, ...(outside ? { is_outside: true } : {}) });
              }}
              options={wcs.rows.map((r) => ({ value: r.id, label: `${r.code} · ${r.name}` }))}
            />
          </Field>
          <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: 10 }}>
            <div style={cell('100px')}>
              <Field label="Setup (min)" id={`ro-su-${i}`}><input id={`ro-su-${i}`} className="inp" inputMode="decimal" value={o.setup_minutes} onChange={(e) => upd(i, { setup_minutes: e.target.value })} /></Field>
            </div>
            <div style={cell('100px')}>
              <Field label="Cycle (min per piece)" id={`ro-c-${i}`}><input id={`ro-c-${i}`} className="inp" inputMode="decimal" value={o.cycle_minutes} onChange={(e) => upd(i, { cycle_minutes: e.target.value })} /></Field>
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px', fontSize: 14, marginBottom: 12 }}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={o.is_outside} onChange={(e) => upd(i, { is_outside: e.target.checked })} />
              Done outside (job work)
            </label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={o.is_inspection_point} onChange={(e) => upd(i, { is_inspection_point: e.target.checked })} />
              Inspection after this step
            </label>
          </div>
          {o.is_outside && (
            <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: 10 }}>
              <div style={cell('180px')}>
                <Field label="Job-work vendor" id={`ro-v-${i}`}><Select id={`ro-v-${i}`} value={o.jobwork_vendor_id} onChange={(v) => upd(i, { jobwork_vendor_id: v })} options={vendors.rows.map((r) => ({ value: r.id, label: r.name }))} /></Field>
              </div>
              <div style={cell('100px')}>
                <Field label="Rate ₹ per piece" id={`ro-r-${i}`}><input id={`ro-r-${i}`} className="inp" inputMode="decimal" value={o.rate} placeholder="0.00" onChange={(e) => upd(i, { rate: e.target.value })} /></Field>
              </div>
            </div>
          )}
        </div>
      ))}
      <Button small onClick={() => setOps((xs) => [...xs, blank((Math.max(0, ...xs.map((x) => Number(x.seq) || 0)) || 0) + 10)])}>+ Add operation</Button>
      {tried && problems.length > 0 && (
        <div className="err" style={{ marginTop: 10 }}>
          {problems.map((p) => <div key={p}>{p}</div>)}
        </div>
      )}
    </Modal>
  );
}
