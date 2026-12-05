'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Button, Card, CardTitle, EmptyState, ListItem, Modal, Pill, daysBetween, formatDate, humanize, useToast } from '@mahisys/ui';
import { useQueryClient } from '@tanstack/react-query';
import { api, uploadFile } from '@/lib/api';
import { can, istToday, useApi, useMe } from '@/lib/hooks';

export interface CalendarItem { id: string; name: string; category: string; due_date: string; owner_role: string; status: string; proof_file_id: string | null }

function dueLabel(c: CalendarItem, today: string): { text: string; tone: 'r' | 'a' | 'g' | 'n' } {
  if (c.status === 'done') return { text: 'Done', tone: 'g' };
  const days = daysBetween(today, c.due_date.slice(0, 10));
  if (days < 0) return { text: `${-days} days overdue`, tone: 'r' };
  if (days === 0) return { text: 'Due today', tone: 'r' };
  return { text: `Due in ${days} days`, tone: days <= 7 ? 'a' : 'n' };
}

/** Mark a statutory date done, with optional proof (challan, acknowledgement) attached. */
function MarkDone({ item, onClose }: { item: CalendarItem | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  if (!item) return null;
  const save = async () => {
    setBusy(true);
    try {
      const proof = file ? await uploadFile(file, 'statutory_calendar_item', item.id) : null;
      await api(`/compliance/calendar/${item.id}/done`, { method: 'PUT', body: { proof_file_id: proof?.id } });
      qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).startsWith('/compliance') });
      toast(`${item.name} marked done.`, 'ok');
      onClose();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open title={`Mark done · ${item.name}`} onClose={onClose} actions={<Button variant="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Mark done'}</Button>}>
      <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>{`Due ${formatDate(item.due_date)} · ${humanize(item.category)}. Attach the challan or acknowledgement if you have it.`}</div>
      <label className="btn" style={{ cursor: 'pointer' }}>
        {file ? `Proof: ${file.name}` : 'Attach proof (optional)'}
        <input type="file" accept="image/*,application/pdf" style={{ display: 'none' }} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
    </Modal>
  );
}

/**
 * Statutory calendar (GST, TDS, PF, ESI, licences) with "Mark done".
 * `limit` shows only the next open items (dashboard card); without it, everything.
 */
export function ComplianceCalendar({ limit, flex = 1 }: { limit?: number; flex?: 1 | 2 | 3 }) {
  const me = useMe();
  const allowed = can(me.data, 'compliance', 'view');
  const cal = useApi<CalendarItem[]>(allowed ? '/compliance/calendar' : null);
  const [done, setDone] = useState<CalendarItem | null>(null);
  const today = istToday();
  if (!allowed) return null;
  const all = cal.data ?? [];
  const open = all.filter((c) => c.status !== 'done');
  const rows = limit ? open.slice(0, limit) : [...open, ...all.filter((c) => c.status === 'done').reverse()];
  const canEdit = can(me.data, 'compliance', 'edit');
  return (
    <Card flex={flex}>
      <CardTitle action={limit ? 'View all' : undefined} href={limit ? '/accounts/compliance' : undefined}>{limit ? 'Statutory dates' : 'Compliance calendar'}</CardTitle>
      {rows.length === 0 && <EmptyState title={cal.isLoading ? 'Loading…' : limit ? 'Nothing due' : 'No statutory dates set up'} />}
      {rows.map((c) => {
        const d = dueLabel(c, today);
        return (
          <ListItem
            key={c.id}
            title={c.name}
            subtitle={`${formatDate(c.due_date)} · ${humanize(c.category)} · ${humanize(c.owner_role)}`}
            right={
              <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <Pill tone={d.tone}>{d.text}</Pill>
                {c.status !== 'done' && canEdit && <Button small onClick={() => setDone(c)}>Mark done</Button>}
              </span>
            }
          />
        );
      })}
      {limit && open.length > limit && <Link className="link" href="/accounts/compliance">{`${open.length - limit} more`}</Link>}
      <MarkDone item={done} onClose={() => setDone(null)} />
    </Card>
  );
}
