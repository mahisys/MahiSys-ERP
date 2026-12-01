'use client';
/**
 * Components from SPEC §13.4, drawn only with the classes in design/app.css (plus the
 * extension section of styles.css). No colour values live in this file.
 */
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode, CSSProperties } from 'react';
import { formatMoney, formatDate, humanize, type MoneyOptions, type PaiseInput } from './format';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/* ───────── Tones ───────── */
/** Pill colour pairs from app.css: g success, r danger, a warning, b info (indigo), c info (cyan), n neutral. */
export type Tone = 'g' | 'r' | 'a' | 'b' | 'c' | 'n';

const TONE_WORDS: Record<Tone, string[]> = {
  g: ['released', 'accepted', 'completed', 'approved', 'generated', 'matched', 'ok', 'running', 'paid', 'received', 'done', 'won', 'saved', 'booked', 'posted', 'closed', 'on_time', 'acknowledged', 'active', 'balanced', 'ready', 'unloaded', 'in'],
  r: ['rejected', 'late', 'down', 'overdue', 'failed', 'mismatch', 'cancelled', 'blocked', 'credit_hold', 'breakdown', 'lost', 'critical', 'out', 'expired', 'failed_retrying'],
  a: ['pending', 'pending_approval', 'hold', 'on_hold', 'open', 'awaiting', 'draft_pending', 'paused', 'partially_dispatched', 'partial', 'due_soon', 'watch', 'attending', 'in_progress', 'irn_pending', 'at_vendor', 'qc_hold', 'reminded', 'sent'],
  b: ['draft', 'quoted', 'ordered', 'planned', 'new', 'scheduled', 'approval', 'in_production'],
  c: ['ready_to_dispatch', 'idle_ready', 'dispatched', 'costing', 'not_due'],
  n: ['idle', 'not_applicable', 'inactive', 'normal'],
};

/** Map a status code to a pill tone. Unknown codes are neutral (the word still carries the meaning). */
export function statusTone(status: string | null | undefined): Tone {
  const s = (status ?? '').toLowerCase();
  for (const t of Object.keys(TONE_WORDS) as Tone[]) if (TONE_WORDS[t].includes(s)) return t;
  return 'n';
}

/* ───────── Pill ───────── */
export interface PillProps {
  /** The word is mandatory: status is never shown by colour alone (SPEC §13.1). */
  children: string | number | (string | number)[];
  tone?: Tone;
  title?: string;
  style?: CSSProperties;
}

export function Pill({ children, tone = 'n', title, style }: PillProps) {
  const text = (Array.isArray(children) ? children.join('') : String(children)).trim();
  if (!text) throw new Error('Pill needs a word: status must never be shown by colour alone');
  return (
    <span className={cx('pill', `p${tone}`)} title={title} style={style}>
      {text}
    </span>
  );
}

/** Pill for a raw status code: humanised word + mapped tone. */
export function StatusPill({ status, label }: { status: string | null | undefined; label?: string }) {
  return <Pill tone={statusTone(status)}>{label ?? humanize(status)}</Pill>;
}

/* ───────── Buttons ───────── */
export type ButtonVariant = 'default' | 'primary' | 'cyan';
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  small?: boolean;
}
export function Button({ variant = 'default', small, className, type = 'button', ...rest }: ButtonProps) {
  return <button type={type} className={cx('btn', variant === 'primary' && 'pri', variant === 'cyan' && 'cy', small && 'sm', className)} {...rest} />;
}

/* ───────── Card and layout ───────── */
export function Card({ children, className, style, flex, dark }: { children: ReactNode; className?: string; style?: CSSProperties; flex?: 1 | 2 | 3; dark?: boolean }) {
  return (
    <div className={cx('card', flex && `f${flex}`, dark && 'ai', className)} style={style}>
      {children}
    </div>
  );
}

export function CardTitle({ children, action, onAction, href }: { children: ReactNode; action?: ReactNode; onAction?: () => void; href?: string }) {
  return (
    <div className="ct">
      <span>{children}</span>
      {action !== undefined && action !== null && (href ? <a href={href}>{action}</a> : onAction ? <button onClick={onAction}>{action}</button> : <span className="b" style={{ fontFamily: 'Inter', fontSize: 13, fontWeight: 600 }}>{action}</span>)}
    </div>
  );
}

export function Row({ children, style, className }: { children: ReactNode; style?: CSSProperties; className?: string }) {
  return <div className={cx('row', className)} style={style}>{children}</div>;
}

/* ───────── Page header (pattern: title + actions) ───────── */
export function PageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="ph">
      <div>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {actions && <div className="btns">{actions}</div>}
    </div>
  );
}

/* ───────── Document header card (pattern 3) ───────── */
export function DocHeader({ icon, title, sub, pills, meta, actions }: { icon: string; title: ReactNode; sub?: ReactNode; pills?: ReactNode; meta?: { label: string; value: ReactNode }[]; actions?: ReactNode }) {
  return (
    <div className="card hd">
      <div className="ic">{icon}</div>
      <div style={{ minWidth: 0 }}>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
        {pills && <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>{pills}</div>}
      </div>
      {meta && meta.length > 0 && (
        <div className="meta">
          {meta.map((m) => (
            <div key={m.label}>
              {m.label}
              <b>{m.value}</b>
            </div>
          ))}
        </div>
      )}
      {actions && <div className="btns" style={meta && meta.length ? undefined : { marginLeft: 'auto' }}>{actions}</div>}
    </div>
  );
}

/* ───────── KPI card ───────── */
export function KpiCard({ label, value, unit, note, tone = 'm' }: { label: string; value: ReactNode; unit?: ReactNode; note?: ReactNode; tone?: 'g' | 'r' | 'a' | 'b' | 'm' }) {
  return (
    <div className="card f1">
      <div className="kl">{label}</div>
      <div className="kv">
        {value}
        {unit && <> <small>{unit}</small></>}
      </div>
      {note && <div className={cx('kn', tone)}>{note}</div>}
    </div>
  );
}

export function KpiRow({ children }: { children: ReactNode }) {
  return <div className="row">{children}</div>;
}

/* ───────── Tabs ───────── */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { key: T; label: string }[]; value: T; onChange: (k: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={t.key === value} className={t.key === value ? 'on' : undefined} style={{ padding: '0 2px 10px' }} onClick={() => onChange(t.key)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

/* ───────── Field display box ───────── */
export function FieldBox({ label, children, valueClass, style, onClick }: { label: string; children: ReactNode; valueClass?: string; style?: CSSProperties; onClick?: () => void }) {
  return (
    <div className={cx('fld', onClick && 'pick')} style={style} onClick={onClick}>
      <small>{label}</small>
      <b className={valueClass}>{children}</b>
    </div>
  );
}

/* ───────── Progress bar ───────── */
export function ProgressBar({ percent, tone = 'default', label }: { percent: number; tone?: 'default' | 'amber' | 'red'; label?: string }) {
  const p = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return (
    <div className={cx('bar', tone === 'amber' && 'am', tone === 'red' && 'rd')} role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <span style={{ width: `${p}%` }} />
    </div>
  );
}

/* ───────── Dark attention panel ───────── */
export function DarkPanel({ tag, title, children, flex, style }: { tag: string; title?: ReactNode; children: ReactNode; flex?: 1 | 2 | 3; style?: CSSProperties }) {
  return (
    <div className={cx('card ai', flex && `f${flex}`)} style={style}>
      <span className="tag">{tag}</span>
      {title && <h2>{title}</h2>}
      {children}
    </div>
  );
}

export function AttentionItem({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  return (
    <div className="ait" onClick={onClick} style={onClick ? { cursor: 'pointer' } : undefined}>
      {children}
    </div>
  );
}

/* ───────── List item ───────── */
export function ListItem({ title, subtitle, right, onClick, selected }: { title: ReactNode; subtitle?: ReactNode; right?: ReactNode; onClick?: () => void; selected?: boolean }) {
  return (
    <div className="li" onClick={onClick} style={onClick ? { cursor: 'pointer', ...(selected ? { fontWeight: 600 } : {}) } : undefined}>
      <div style={{ minWidth: 0 }}>
        <b>{title}</b>
        {subtitle && <small>{subtitle}</small>}
      </div>
      {right !== undefined && <div style={{ flex: 'none', marginLeft: 12, textAlign: 'right' }}>{right}</div>}
    </div>
  );
}

/* ───────── Stepper / timeline ───────── */
export type StepState = 'ok' | 'wait' | 'bad' | 'todo';
export interface Step {
  key: string;
  title: ReactNode;
  subtitle?: ReactNode;
  state: StepState;
  at?: ReactNode;
}
const STEP_MARK: Record<StepState, string> = { ok: '✓', wait: '…', bad: '!', todo: '·' };
const STEP_WORD: Record<StepState, string> = { ok: 'done', wait: 'waiting', bad: 'failed', todo: 'not started' };

export function Stepper({ steps }: { steps: Step[] }) {
  return (
    <div>
      {steps.map((s) => (
        <div className="li" key={s.key}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', minWidth: 0 }}>
            <div className={cx('sti', s.state)} aria-label={STEP_WORD[s.state]} title={STEP_WORD[s.state]}>
              {STEP_MARK[s.state]}
            </div>
            <div style={{ minWidth: 0 }}>
              <b>{s.title}</b>
              {s.subtitle && <small>{s.subtitle}</small>}
            </div>
          </div>
          {s.at && <span className="m" style={{ fontSize: 12.5, flex: 'none', marginLeft: 12 }}>{s.at}</span>}
        </div>
      ))}
    </div>
  );
}

/* ───────── Table ───────── */
export interface Column<T> {
  key: string;
  header: ReactNode;
  /** Right-align (numbers, money). */
  num?: boolean;
  /** Server-side sort field; omit to make the column unsortable. */
  sort?: string;
  render: (row: T) => ReactNode;
  width?: number | string;
}

export function Table<T>({ columns, rows, rowKey, onRowClick, selectedKey, sort, onSort, empty, footer }: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (r: T) => string;
  onRowClick?: (r: T) => void;
  selectedKey?: string | null;
  sort?: string;
  onSort?: (s: string) => void;
  empty?: ReactNode;
  footer?: ReactNode;
}) {
  const sortField = sort?.replace(/^-/, '');
  const desc = sort?.startsWith('-');
  return (
    <div className="tw">
      <table>
        <thead>
          <tr>
            {columns.map((c) => {
              const sortable = !!(c.sort && onSort);
              const active = sortable && sortField === c.sort;
              return (
                <th
                  key={c.key}
                  className={cx(c.num && 'n', sortable && 'sort')}
                  style={c.width ? { width: c.width } : undefined}
                  aria-sort={active ? (desc ? 'descending' : 'ascending') : undefined}
                  onClick={sortable ? () => onSort!(active && !desc ? `-${c.sort}` : c.sort!) : undefined}
                >
                  {c.header}
                  {active ? (desc ? ' ▾' : ' ▴') : ''}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length}>{empty ?? <EmptyState title="Nothing here yet" />}</td>
            </tr>
          ) : (
            rows.map((r) => {
              const k = rowKey(r);
              return (
                <tr key={k} className={cx(onRowClick && 'click', selectedKey === k && 'sel')} onClick={onRowClick ? () => onRowClick(r) : undefined}>
                  {columns.map((c) => (
                    <td key={c.key} className={c.num ? 'n' : undefined}>
                      {c.render(r)}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
          {footer}
        </tbody>
      </table>
    </div>
  );
}

/* ───────── Empty state ───────── */
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <b>{title}</b>
      {children}
    </div>
  );
}

/* ───────── Money and dates ───────── */
export function Money({ paise, className, ...opts }: { paise: PaiseInput; className?: string } & MoneyOptions) {
  return <span className={className}>{formatMoney(paise, opts)}</span>;
}

export function DateText({ value }: { value: string | Date | null | undefined }) {
  return <>{formatDate(value)}</>;
}

/* ───────── Modal and drawer ───────── */
function useEscape(onClose: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
}

export function Modal({ open, title, onClose, children, actions }: { open: boolean; title: string; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  useEscape(onClose);
  if (!open) return null;
  return (
    <div className="overlay" onClick={onClose}>
      <div className="card modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="ct">
          <span>{title}</span>
          <button onClick={onClose} aria-label="Close">Close</button>
        </div>
        {children}
        {actions && <div className="btns" style={{ justifyContent: 'flex-end', marginTop: 14 }}>{actions}</div>}
      </div>
    </div>
  );
}

export function Drawer({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  useEscape(onClose);
  if (!open) return null;
  return (
    <>
      <div className="overlay" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={title}>
        <div className="ct">
          <span>{title}</span>
          <button onClick={onClose}>Close</button>
        </div>
        {children}
      </aside>
    </>
  );
}

/* ───────── Toasts ───────── */
type ToastKind = 'info' | 'ok' | 'bad';
interface ToastMsg { id: number; text: string; kind: ToastKind }
const ToastCtx = createContext<(text: string, kind?: ToastKind) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastMsg[]>([]);
  const seq = useRef(0);
  const push = useCallback((text: string, kind: ToastKind = 'info') => {
    const id = ++seq.current;
    setItems((x) => [...x, { id, text, kind }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === 'bad' ? 7000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={cx('toast', t.kind !== 'info' && t.kind)}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);
