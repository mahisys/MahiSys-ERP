'use client';
/** Masters: a tab per master (list, + New, click a row to edit) and Import from Excel/CSV. */
import { useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button, EmptyState, PageHeader, Pill, Row, Tabs, formatDate, formatMoney, humanize, type Column } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import { can, useLookup, useMe, type MasterRow } from '@/lib/hooks';
import { ENTITIES, type EntityDef, type FormValues } from '@/lib/masters';
import { MasterForm } from './_components/MasterForm';
import { ImportPanel } from './_components/ImportPanel';

type Tab = EntityDef['key'] | 'import';

function useColumns(def: EntityDef | undefined): Column<MasterRow>[] {
  const wcs = useLookup('work_centre');
  return useMemo(() => {
    if (!def) return [];
    return def.columns.map((c) => {
      const f = def.fields.find((x) => x.key === c.key);
      const render = (r: MasterRow) => {
        const v = r[c.key];
        if (c.key === 'code') return <b>{String(v)}</b>;
        if (v === null || v === undefined || v === '') return '—';
        if (f?.kind === 'money') return formatMoney(v as string);
        if (f?.kind === 'bool' || typeof v === 'boolean') return v ? <Pill tone="b">Yes</Pill> : 'No';
        if (f?.kind === 'date') return formatDate(v as string);
        if (f?.kind === 'lookup' && f.lookup === 'work_centre') return wcs.name(v as string);
        if (f?.kind === 'select') return f.options?.find((o) => o.value === String(f.key === 'gst_percent' ? Number(v) : v))?.label ?? humanize(String(v));
        if (f?.kind === 'number' || c.key === 'used_life') return String(Number(v));
        if (c.key === 'status') return humanize(String(v));
        return String(v);
      };
      return { key: c.key, header: c.header, sort: c.sort ? c.key : undefined, render };
    });
  }, [def, wcs]);
}

export default function MastersPage() {
  const params = useSearchParams();
  const me = useMe();
  const visible = ENTITIES.filter((e) => !me.data || can(me.data, e.key, 'view'));
  const canImportView = !me.data || can(me.data, 'import_job', 'view') || can(me.data, 'import_job', 'create');
  const startTab = (params.get('tab') as Tab) || 'item';
  const [tab, setTab] = useState<Tab>(startTab);
  const def = ENTITIES.find((e) => e.key === tab);
  const [form, setForm] = useState<{ row: MasterRow | null; prefill?: FormValues } | null>(() =>
    params.get('new') && ENTITIES.some((e) => e.key === startTab) ? { row: null, prefill: Object.fromEntries(['name', 'code', 'uom'].flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : []))) } : null,
  );
  const columns = useColumns(def);
  const tabs = [...visible.map((e) => ({ key: e.key as Tab, label: e.plural })), ...(canImportView ? [{ key: 'import' as Tab, label: 'Import from Excel/CSV' }] : [])];
  const canCreate = def ? can(me.data, def.key, 'create') : false;
  const canEdit = def ? can(me.data, def.key, 'edit') : false;

  return (
    <>
      <PageHeader
        title="Masters"
        sub="Items, customers, vendors, work centres, machines, warehouses, tools and transporters · import opening stock"
        actions={def && canCreate ? <Button variant="primary" onClick={() => setForm({ row: null })}>+ New {def.label.toLowerCase()}</Button> : undefined}
      />
      <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
        <Tabs<Tab>
          tabs={tabs}
          value={tab}
          onChange={(t) => {
            setTab(t);
            setForm(null);
          }}
        />
      </div>
      <Row style={{ flex: 1 }}>
        {tab === 'import' ? (
          <ImportPanel canImport={can(me.data, 'import_job', 'create')} />
        ) : def ? (
          <ListCard<MasterRow>
            key={def.key}
            title={def.plural}
            path={`/masters/${def.key}`}
            exportName={`masters-${def.key}`}
            defaultSort="code"
            columns={columns}
            searchPlaceholder="Search code or name"
            emptyTitle={`No ${def.plural.toLowerCase()} yet`}
            onRowClick={canEdit ? (r) => setForm({ row: r }) : undefined}
          />
        ) : (
          <EmptyState title="Choose a master above" />
        )}
      </Row>
      {def && canEdit && <div className="sub" style={{ fontSize: 12.5, marginTop: 8 }}>Click a row to edit it.</div>}
      {def && form && <MasterForm key={`${def.key}-${form.row?.id ?? 'new'}`} def={def} row={form.row} prefill={form.prefill} onClose={() => setForm(null)} />}
    </>
  );
}
