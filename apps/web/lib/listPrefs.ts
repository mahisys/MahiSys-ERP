/**
 * Per-list column visibility (kept in this browser) and saved-view configs (SPEC §5 Lists).
 * Storage access is wrapped in try/catch: private windows and blocked storage just fall back
 * to showing every column.
 */
export interface ViewConfig {
  sort?: string;
  q?: string;
  filter?: Record<string, unknown>;
  hidden?: string[];
}

export interface SavedView {
  id: string;
  name: string;
  user_id: string | null;
  entity_type: string;
  config: ViewConfig;
}

const browserStorage = (): Storage | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

export const columnsStorageKey = (entity: string) => `mahisys.columns.${entity}`;

export function loadHiddenColumns(entity: string, storage: Storage | null = browserStorage()): string[] {
  try {
    const raw = storage?.getItem(columnsStorageKey(entity));
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveHiddenColumns(entity: string, hidden: string[], storage: Storage | null = browserStorage()) {
  try {
    if (hidden.length) storage?.setItem(columnsStorageKey(entity), JSON.stringify(hidden));
    else storage?.removeItem(columnsStorageKey(entity));
  } catch {
    /* storage full or blocked: the choice lasts for this page only */
  }
}

/** Show/hide one column; the last visible column cannot be hidden. */
export function toggleColumn(hidden: string[], key: string, allKeys: string[]): string[] {
  if (hidden.includes(key)) return hidden.filter((k) => k !== key);
  const visible = allKeys.filter((k) => !hidden.includes(k) && k !== key);
  return visible.length === 0 ? hidden : [...hidden, key];
}

export function visibleColumns<C extends { key: string }>(columns: C[], hidden: string[]): C[] {
  const v = columns.filter((c) => !hidden.includes(c.key));
  return v.length ? v : columns;
}

/** Keep only well-formed fields of a stored view, and only columns this list still has. */
export function sanitizeViewConfig(raw: unknown, columnKeys: string[]): ViewConfig {
  const c = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: ViewConfig = {};
  if (typeof c.sort === 'string' && c.sort) out.sort = c.sort;
  if (typeof c.q === 'string') out.q = c.q;
  if (c.filter && typeof c.filter === 'object' && !Array.isArray(c.filter)) out.filter = c.filter as Record<string, unknown>;
  if (Array.isArray(c.hidden)) {
    const h = c.hidden.filter((k): k is string => typeof k === 'string' && columnKeys.includes(k));
    out.hidden = h.length >= columnKeys.length ? [] : h;
  }
  return out;
}
