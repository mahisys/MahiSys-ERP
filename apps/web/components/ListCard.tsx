'use client';
/**
 * Generic list page card driven by config (SPEC §5 "Lists"): server-side pagination,
 * sort and search against `?page=&pageSize=&sort=&q=&filter=`, plus an Excel/CSV export
 * that asks the same endpoint for `format=csv`.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Table, type Column, useToast, EmptyState } from '@mahisys/ui';
import { downloadCsv, type Paged } from '@/lib/api';
import { useApi } from '@/lib/hooks';

export interface ListConfig<T> {
  title: ReactNode;
  path: string;
  columns: Column<T>[];
  /** Always sent: some endpoints fail without an explicit sort (see report). */
  defaultSort: string;
  searchPlaceholder?: string;
  filter?: Record<string, unknown>;
  pageSize?: number;
  exportName: string;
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

export function ListCard<T extends { id?: string }>(cfg: ListConfig<T>) {
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState(cfg.defaultSort);
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const pageSize = cfg.pageSize ?? 10;
  const toast = useToast();
  const query = { page, pageSize, sort, q: q || undefined, filter: cfg.filter ? JSON.stringify(cfg.filter) : undefined };
  const res = useApi<Paged<T>>(cfg.path, query, { placeholderData: (p) => p });
  const rows = res.data?.data ?? [];
  const total = res.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const { onLoaded } = cfg;
  useEffect(() => {
    if (res.data) onLoaded?.(res.data.data);
  }, [res.data, onLoaded]);
  useEffect(() => setPage(1), [q]);

  return (
    <div className="card f3" style={{ display: 'flex', flexDirection: 'column' }}>
      <div className="ct" style={{ flexWrap: 'wrap', gap: 10 }}>
        <span>{cfg.title}</span>
        <span style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <input className="inp" style={{ width: 200, padding: '6px 10px', fontSize: 13, fontFamily: 'Inter' }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={cfg.searchPlaceholder ?? 'Search…'} aria-label={`Search ${cfg.exportName}`} />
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
          columns={cfg.columns}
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
