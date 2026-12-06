'use client';
/**
 * Generic list page card driven by config (SPEC §5 "Lists"): server-side pagination,
 * sort and search against `?page=&pageSize=&sort=&q=&filter=`, an Excel/CSV export
 * that asks the same endpoint for `format=csv`, a column chooser (kept in this browser)
 * and saved views (sort, search, filter and columns; personal or shared).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Table, type Column, useToast, EmptyState } from '@mahisys/ui';
import { downloadCsv, type Paged } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { loadHiddenColumns, sanitizeViewConfig, saveHiddenColumns, toggleColumn, visibleColumns, type SavedView, type ViewConfig } from '@/lib/listPrefs';

export interface ListConfig<T> {
  title: ReactNode;
  path: string;
  columns: Column<T>[];
  /** Initial server-side sort (`field` or `-field`). */
  defaultSort: string;
  searchPlaceholder?: string;
  filter?: Record<string, unknown>;
  pageSize?: number;
  exportName: string;
  /** Entity type for saved views and remembered columns (defaults to `exportName`). */
  entity?: string;
  onRowClick?: (r: T) => void;
  selectedKey?: string | null;
  rowKey?: (r: T) => string;
  emptyTitle?: string;
  /** Called with the loaded page (e.g. to auto-select the first row). */
  onLoaded?: (rows: T[]) => void;
}

export function useDebounced<T>(v: T, ms = 300): T {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

/** Small dropdown anchored under its button; closes on outside click or Escape. */
function Menu({ label, active, children }: { label: ReactNode; active?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <span ref={ref} className="menuwrap">
      <button aria-haspopup="true" aria-expanded={open} className={active ? 'on' : undefined} onClick={() => setOpen((o) => !o)}>
        {label} ▾
      </button>
      {open && <div className="card pop">{children(() => setOpen(false))}</div>}
    </span>
  );
}

export function ListCard<T extends { id?: string }>(cfg: ListConfig<T>) {
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState(cfg.defaultSort);
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const pageSize = cfg.pageSize ?? 10;
  const toast = useToast();
  const entity = cfg.entity ?? cfg.exportName;
  const allKeys = useMemo(() => cfg.columns.map((c) => c.key), [cfg.columns]);
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => setHidden(loadHiddenColumns(entity).filter((k) => allKeys.includes(k))), [entity, allKeys]);
  const setHiddenAndSave = (h: string[]) => {
    setHidden(h);
    saveHiddenColumns(entity, h);
  };
  const [view, setView] = useState<{ id: string; name: string; filter?: Record<string, unknown> } | null>(null);
  const [viewName, setViewName] = useState('');
  const [viewShared, setViewShared] = useState(false);
  const views = useApi<SavedView[]>(`/admin/views/${encodeURIComponent(entity)}`, undefined, { staleTime: 5 * 60_000, retry: false });
  const saveView = useAction<ViewConfig, SavedView>(() => '/admin/views', {
    body: (config) => ({ entity_type: entity, name: viewName.trim(), config, shared: viewShared }),
    invalidate: ['/admin/views/'],
    success: (r) => `View “${r.name}” saved.`,
  });
  const filter = view?.filter ?? cfg.filter;
  const query = { page, pageSize, sort, q: q || undefined, filter: filter ? JSON.stringify(filter) : undefined };
  const shownColumns = visibleColumns(cfg.columns, hidden);
  const applyView = (v: SavedView) => {
    const c = sanitizeViewConfig(v.config, allKeys);
    if (c.sort) setSort(c.sort);
    setSearch(c.q ?? '');
    setHiddenAndSave(c.hidden ?? []);
    setView({ id: v.id, name: v.name, filter: c.filter });
    setPage(1);
  };
  const clearView = () => {
    setView(null);
    setSort(cfg.defaultSort);
    setSearch('');
    setPage(1);
  };
  const res = useApi<Paged<T>>(cfg.path, query, { placeholderData: (p) => p });
  const rows = res.data?.data ?? [];
  const total = res.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const { onLoaded } = cfg;
  useEffect(() => {
    if (res.data) onLoaded?.(res.data.data);
  }, [res.data, onLoaded]);
  useEffect(() => setPage(1), [q]);
  // A parent filter change (e.g. a tab) replaces the filter a view pinned.
  const filterKey = JSON.stringify(cfg.filter ?? null);
  useEffect(() => setView((v) => (v ? { ...v, filter: undefined } : v)), [filterKey]);

  return (
    <div className="card f3" style={{ display: 'flex', flexDirection: 'column' }}>
      <div className="ct" style={{ flexWrap: 'wrap', gap: 10 }}>
        <span>{cfg.title}</span>
        <span style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          {view && (
            <span className="pill pb" title="Saved view applied">
              View: {view.name}{' '}
              <button onClick={clearView} aria-label={`Clear view ${view.name}`} style={{ color: 'inherit', fontWeight: 700, padding: '0 2px', fontSize: 12 }}>
                ×
              </button>
            </span>
          )}
          <input className="inp" style={{ width: 200, padding: '6px 10px', fontSize: 13, fontFamily: 'Inter' }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={cfg.searchPlaceholder ?? 'Search…'} aria-label={`Search ${cfg.exportName}`} />
          <Menu label={hidden.length ? `Columns (${allKeys.length - hidden.length}/${allKeys.length})` : 'Columns'} active={hidden.length > 0}>
            {() => (
              <>
                <div className="lbl">Show columns</div>
                {cfg.columns.map((c) => (
                  <label key={c.key} className="popi">
                    <input type="checkbox" checked={!hidden.includes(c.key)} disabled={!hidden.includes(c.key) && allKeys.length - hidden.length <= 1} onChange={() => setHiddenAndSave(toggleColumn(hidden, c.key, allKeys))} />
                    {typeof c.header === 'string' && c.header ? c.header : c.key}
                  </label>
                ))}
                {hidden.length > 0 && (
                  <button className="link" style={{ fontSize: 13, marginTop: 6 }} onClick={() => setHiddenAndSave([])}>
                    Show all
                  </button>
                )}
              </>
            )}
          </Menu>
          <Menu label="Views" active={!!view}>
            {(close) => (
              <>
                <div className="lbl">Saved views</div>
                {views.error ? (
                  <div className="m" style={{ fontSize: 13, marginBottom: 8 }}>Views are not available.</div>
                ) : (views.data ?? []).length === 0 ? (
                  <div className="m" style={{ fontSize: 13, marginBottom: 8 }}>{views.isLoading ? 'Loading…' : 'No saved views yet.'}</div>
                ) : (
                  (views.data ?? []).map((v) => (
                    <button
                      key={v.id}
                      className={`popi${view?.id === v.id ? ' on' : ''}`}
                      onClick={() => {
                        applyView(v);
                        close();
                      }}
                    >
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{v.name}</span>
                      {v.user_id === null && <span className="m" style={{ fontSize: 11.5 }}>Shared</span>}
                    </button>
                  ))
                )}
                <div className="lbl" style={{ marginTop: 10 }}>Save current sort, search and columns</div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!viewName.trim()) return;
                    const config: ViewConfig = { sort, q: search || undefined, filter: filter ?? undefined, hidden };
                    saveView.mutate(config, {
                      onSuccess: (r) => {
                        setView({ id: r.id, name: r.name, filter: filter ?? undefined });
                        setViewName('');
                        close();
                      },
                    });
                  }}
                >
                  <input className="inp" style={{ padding: '6px 10px', fontSize: 13, marginBottom: 6 }} value={viewName} onChange={(e) => setViewName(e.target.value)} placeholder="View name" aria-label="View name" maxLength={60} />
                  <label className="popi" style={{ padding: '2px 0 6px' }}>
                    <input type="checkbox" checked={viewShared} onChange={(e) => setViewShared(e.target.checked)} />
                    Share with everyone in the company
                  </label>
                  <button type="submit" className="btn sm pri" disabled={!viewName.trim() || saveView.isPending} style={{ width: '100%' }}>
                    Save view
                  </button>
                </form>
              </>
            )}
          </Menu>
          <button
            onClick={() =>
              downloadCsv(cfg.path, { sort, q: q || undefined, filter: query.filter }, cfg.exportName).catch((e: Error) => toast(e.message, 'bad'))
            }
          >
            Export to Excel
          </button>
        </span>
      </div>
      {res.error ? (
        <EmptyState title="Could not load this list">{(res.error as Error).message}</EmptyState>
      ) : (
        <Table
          columns={shownColumns}
          rows={rows}
          rowKey={cfg.rowKey ?? ((r) => r.id ?? JSON.stringify(r))}
          sort={sort}
          onSort={(s) => {
            setSort(s);
            setPage(1);
          }}
          onRowClick={cfg.onRowClick}
          selectedKey={cfg.selectedKey}
          empty={<EmptyState title={res.isLoading ? 'Loading…' : cfg.emptyTitle ?? 'Nothing here yet'} />}
        />
      )}
      {total > pageSize && (
        <div className="pager">
          <span>
            {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}
          </span>
          <span className="btns">
            <button className="btn sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </button>
            <button className="btn sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              Next
            </button>
          </span>
        </div>
      )}
    </div>
  );
}
