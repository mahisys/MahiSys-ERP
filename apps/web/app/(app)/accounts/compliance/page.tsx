'use client';
import Link from 'next/link';
import { Card, CardTitle, EmptyState, ListItem, PageHeader, Pill, Row, daysBetween, formatDate } from '@mahisys/ui';
import { ComplianceCalendar } from '@/components/ComplianceCalendar';
import { can, istToday, useApi, useMe } from '@/lib/hooks';

interface Licence { id: string; name: string; expiry_date: string | null; [k: string]: unknown }

/** Statutory calendar and licences, with "Mark done" for each due date. */
export default function CompliancePage() {
  const me = useMe();
  const allowed = can(me.data, 'compliance', 'view');
  const lic = useApi<Licence[]>(allowed ? '/compliance/licences' : null);
  const today = istToday();
  return (
    <>
      <PageHeader title="Compliance calendar" sub="GST, TDS, PF, ESI and licence dates · reminders go to the owner of each item" actions={<Link className="btn" href="/accounts">Back to accounts</Link>} />
      {me.data && !allowed ? (
        <EmptyState title="You do not have access to the compliance calendar" />
      ) : (
        <Row style={{ flex: 1 }}>
          <ComplianceCalendar flex={3} />
          <Card flex={2}>
            <CardTitle>Licences</CardTitle>
            {(lic.data ?? []).length === 0 && <EmptyState title={lic.isLoading ? 'Loading…' : 'No licences recorded'} />}
            {(lic.data ?? []).map((l) => {
              const days = l.expiry_date ? daysBetween(today, l.expiry_date.slice(0, 10)) : null;
              return <ListItem key={l.id} title={l.name} subtitle={l.expiry_date ? `Valid till ${formatDate(l.expiry_date)}` : 'No expiry date'} right={days === null ? null : <Pill tone={days < 0 ? 'r' : days <= 60 ? 'a' : 'g'}>{days < 0 ? 'Expired' : `${days} days left`}</Pill>} />;
            })}
          </Card>
        </Row>
      )}
    </>
  );
}
