'use client';
import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { useToast } from '@mahisys/ui';
import { api, post, type Paged, type Query } from './api';

/** GET with TanStack Query; the key is the path plus query. */
export function useApi<T>(path: string | null, query?: Query, opts?: Omit<UseQueryOptions<T>, 'queryKey' | 'queryFn'>) {
  return useQuery<T>({
    queryKey: [path, query ?? {}],
    queryFn: () => api<T>(path!, { query }),
    enabled: !!path && (opts?.enabled ?? true),
    ...opts,
  });
}

/**
 * POST action with a toast on success and the API's plain-language message on failure.
 * Invalidates every query whose path starts with one of `invalidate`.
 */
export function useAction<TBody = unknown, TRes = unknown>(path: (b: TBody) => string, opts: { invalidate?: string[]; success?: string | ((r: TRes) => string); body?: (b: TBody) => unknown } = {}) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation<TRes, Error, TBody>({
    mutationFn: (b) => post<TRes>(path(b), opts.body ? opts.body(b) : b ?? {}),
    onSuccess: (r) => {
      for (const p of opts.invalidate ?? []) qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).startsWith(p) });
      const msg = typeof opts.success === 'function' ? opts.success(r) : opts.success;
      if (msg) toast(msg, 'ok');
    },
    onError: (e) => toast(e.message, 'bad'),
  });
}

export interface MasterRow {
  id: string;
  code: string;
  name: string;
  [k: string]: unknown;
}

/**
 * Masters as an id → row map, for showing names next to the ids that document lists return.
 * ASSUMPTION: master lists stay under 500 rows per entity for a single plant; larger
 * catalogues need the API to return party/item names on document lists (see report).
 */
export function useLookup(entity: 'item' | 'vendor' | 'customer' | 'machine' | 'work_centre' | 'warehouse' | 'tool' | 'transporter') {
  const q = useApi<Paged<MasterRow>>(`/masters/${entity}`, { pageSize: 500, sort: 'code' }, { staleTime: 5 * 60_000 });
  return useMemo(() => {
    const m = new Map<string, MasterRow>();
    for (const r of q.data?.data ?? []) m.set(r.id, r);
    return { map: m, rows: q.data?.data ?? [], name: (id?: string | null) => (id ? m.get(id)?.name ?? '—' : '—'), code: (id?: string | null) => (id ? m.get(id)?.code ?? '—' : '—'), loading: q.isLoading };
  }, [q.data, q.isLoading]);
}

export interface Me {
  id: string;
  name: string;
  realm: string;
  company?: { id: string; name: string; einvoice_applicable: boolean };
  plants?: { id: string; code: string; name: string }[];
  roles: { role: string; plantId: string | null; warehouseId: string | null }[];
  permissions: { key: string; scope: string }[];
  /** Two-factor authentication is on for this user. */
  totp_enabled?: boolean;
}

export function useMe() {
  return useApi<Me>('/auth/me', undefined, { staleTime: 10 * 60_000 });
}

/** True when the user holds `resource:action` (or the `*` wildcard). UI hint only; the server enforces. */
export function can(me: Me | undefined, resource: string, action: string) {
  return !!me?.permissions.some((p) => p.key === `${resource}:${action}` || p.key === `*:${action}`);
}

/** The plant the user works in: a plant-scoped role first, else the first plant they can access. */
export function usePlantId(): string | null {
  const me = useMe();
  return me.data?.roles.find((r) => r.plantId)?.plantId ?? me.data?.plants?.[0]?.id ?? null;
}

export interface StaffUser { id: string; name: string; roles: string[] }

/** People who can take a task (optionally only those holding `role`). */
export function useUsers(role?: string | null, enabled = true) {
  return useApi<StaffUser[]>(enabled ? '/admin/users' : null, role ? { role } : undefined, { staleTime: 5 * 60_000 });
}

/** Today in IST as YYYY-MM-DD. */
export function istToday(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export function addDaysStr(d: string, n: number): string {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
