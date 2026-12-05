import { describe, expect, it } from 'vitest';
import { columnsStorageKey, loadHiddenColumns, sanitizeViewConfig, saveHiddenColumns, toggleColumn, visibleColumns } from '@/lib/listPrefs';

function memStorage(): Storage {
  const m = new Map<string, string>();
  return { get length() { return m.size; }, clear: () => m.clear(), getItem: (k) => m.get(k) ?? null, key: (i) => [...m.keys()][i] ?? null, removeItem: (k) => void m.delete(k), setItem: (k, v) => void m.set(k, String(v)) };
}

describe('column chooser persistence', () => {
  it('round-trips hidden columns per list', () => {
    const s = memStorage();
    saveHiddenColumns('purchase_orders', ['vendor', 'due'], s);
    expect(loadHiddenColumns('purchase_orders', s)).toEqual(['vendor', 'due']);
    expect(loadHiddenColumns('breakdowns', s)).toEqual([]);
    saveHiddenColumns('purchase_orders', [], s);
    expect(s.getItem(columnsStorageKey('purchase_orders'))).toBeNull();
  });
  it('survives corrupt or blocked storage', () => {
    const s = memStorage();
    s.setItem(columnsStorageKey('x'), '{not json');
    expect(loadHiddenColumns('x', s)).toEqual([]);
    const blocked = { ...memStorage(), getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('QuotaExceeded'); } } as unknown as Storage;
    expect(loadHiddenColumns('x', blocked)).toEqual([]);
    expect(() => saveHiddenColumns('x', ['a'], blocked)).not.toThrow();
    expect(loadHiddenColumns('x', null)).toEqual([]);
  });
  it('never hides the last visible column', () => {
    const keys = ['a', 'b', 'c'];
    let h = toggleColumn([], 'a', keys);
    h = toggleColumn(h, 'b', keys);
    expect(h).toEqual(['a', 'b']);
    expect(toggleColumn(h, 'c', keys)).toEqual(['a', 'b']);
    expect(toggleColumn(h, 'a', keys)).toEqual(['b']);
    expect(visibleColumns(keys.map((key) => ({ key })), h).map((c) => c.key)).toEqual(['c']);
  });
  it('sanitises saved view configs against the current columns', () => {
    expect(sanitizeViewConfig({ sort: '-doc_date', q: 'acme', hidden: ['gone', 'b', 3], filter: { status: 'open' } }, ['a', 'b'])).toEqual({ sort: '-doc_date', q: 'acme', hidden: ['b'], filter: { status: 'open' } });
    expect(sanitizeViewConfig({ hidden: ['a', 'b'] }, ['a', 'b'])).toEqual({ hidden: [] });
    expect(sanitizeViewConfig(null, ['a'])).toEqual({});
  });
});
