/**
 * Company settings (effective-dated key/value rows, SPEC §4 and §10): grouping by key
 * prefix, picking the version in force today, and validating a new value typed by an admin.
 */
export interface SettingRow {
  id: string;
  key: string;
  value: unknown;
  effective_from: string;
  effective_to?: string | null;
  needs_verification: boolean;
  note?: string | null;
  created_at: string;
}

export const SETTING_GROUPS: { prefix: string; label: string }[] = [
  { prefix: 'gst', label: 'GST and e-invoice' },
  { prefix: 'tds', label: 'TDS' },
  { prefix: 'msme', label: 'MSME payments' },
  { prefix: 'stores', label: 'Stores' },
  { prefix: 'purchase', label: 'Purchase' },
  { prefix: 'sales', label: 'Sales' },
  { prefix: 'costing', label: 'Costing' },
  { prefix: 'quality', label: 'Quality' },
  { prefix: 'print', label: 'Printing' },
];

export interface SettingKey {
  key: string;
  /** The version in force on `today` (or the earliest one when all start later). */
  current: SettingRow;
  /** Versions that start after today, nearest first. */
  upcoming: SettingRow[];
  /** Versions replaced by `current`, newest first. */
  history: SettingRow[];
}

export interface SettingGroup {
  prefix: string;
  label: string;
  keys: SettingKey[];
}

export const settingPrefix = (key: string) => key.split('.')[0] ?? key;
const day = (s: string) => s.slice(0, 10);

/** One entry per key with its current, upcoming and earlier versions. */
export function settingKeys(rows: SettingRow[], today: string): SettingKey[] {
  const byKey = new Map<string, SettingRow[]>();
  for (const r of rows) {
    const list = byKey.get(r.key) ?? [];
    list.push(r);
    byKey.set(r.key, list);
  }
  const out: SettingKey[] = [];
  for (const [key, list] of byKey) {
    // Newest effective date first; on the same date the row entered last wins.
    const sorted = [...list].sort((a, b) => day(b.effective_from).localeCompare(day(a.effective_from)) || b.created_at.localeCompare(a.created_at));
    const idx = sorted.findIndex((r) => day(r.effective_from) <= today);
    const ci = idx === -1 ? sorted.length - 1 : idx;
    out.push({ key, current: sorted[ci], upcoming: sorted.slice(0, ci).reverse(), history: sorted.slice(ci + 1) });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/** Keys grouped by prefix in SETTING_GROUPS order; unknown prefixes go last under their own name. */
export function groupSettings(rows: SettingRow[], today: string): SettingGroup[] {
  const keys = settingKeys(rows, today);
  const groups = new Map<string, SettingGroup>();
  for (const g of SETTING_GROUPS) groups.set(g.prefix, { ...g, keys: [] });
  for (const k of keys) {
    const p = settingPrefix(k.key);
    if (!groups.has(p)) groups.set(p, { prefix: p, label: p.charAt(0).toUpperCase() + p.slice(1), keys: [] });
    groups.get(p)!.keys.push(k);
  }
  return [...groups.values()].filter((g) => g.keys.length > 0);
}

export type ValueKind = 'object' | 'number' | 'boolean' | 'string';

export function valueKind(v: unknown): ValueKind {
  if (v !== null && typeof v === 'object') return 'object';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'boolean';
  return 'string';
}

/** Pretty JSON for objects, plain text for scalars. */
export function formatSettingValue(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'object') return JSON.stringify(v, null, 2);
  return String(v);
}

/** Text to prefill the editor with. */
export function editorText(v: unknown): string {
  return v !== null && typeof v === 'object' ? JSON.stringify(v, null, 2) : v === null || v === undefined ? '' : String(v);
}

export type ParseResult = { ok: true; value: unknown } | { ok: false; error: string };

/** Validate what the admin typed against the kind of the current value. */
export function parseSettingInput(text: string, kind: ValueKind): ParseResult {
  const t = text.trim();
  if (!t) return { ok: false, error: 'Enter a value.' };
  switch (kind) {
    case 'object': {
      let v: unknown;
      try {
        v = JSON.parse(t);
      } catch (e) {
        return { ok: false, error: `Not valid JSON: ${(e as Error).message}` };
      }
      if (v === null || typeof v !== 'object') return { ok: false, error: 'This setting holds a group of values. Keep the { } around them.' };
      return { ok: true, value: v };
    }
    case 'number': {
      const n = Number(t.replace(/,/g, ''));
      if (!Number.isFinite(n)) return { ok: false, error: 'Enter a number.' };
      return { ok: true, value: n };
    }
    case 'boolean':
      if (t === 'true' || t === 'false') return { ok: true, value: t === 'true' };
      return { ok: false, error: 'Choose yes or no.' };
    default:
      return { ok: true, value: t };
  }
}

/** "gst.einvoice_cancel_window_hours" → "Einvoice cancel window hours". */
export function settingLabel(key: string): string {
  const rest = key.split('.').slice(1).join(' · ') || key;
  const s = rest.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
