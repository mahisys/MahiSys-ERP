'use client';
import Link from 'next/link';
import { Card, CardTitle, PageHeader } from '@mahisys/ui';

interface Step { n: number; title: string; do: string[]; href: string; go: string }

const SETUP: Step[] = [
  { n: 1, title: 'Add your customers', href: '/masters', go: 'Open Masters', do: ['Click “Masters” on the left.', 'Click the tab “Customers”.', 'Click “+ New”. Type the name. Type the GSTIN if you have it. Click Save.', 'Do this for every customer.'] },
  { n: 2, title: 'Add your vendors (people you buy from)', href: '/masters', go: 'Open Masters', do: ['In Masters click the tab “Vendors”.', 'Click “+ New”. Type the name. Click Save.'] },
  { n: 3, title: 'Add your items', href: '/masters', go: 'Open Masters', do: ['In Masters click the tab “Items”.', 'Click “+ New”. Type the name, pick the unit (Nos, Kg), pick the GST rate and type the HSN code.', 'Add both the things you BUY (steel, bolts) and the things you MAKE.'] },
  { n: 4, title: 'Add your machines', href: '/masters', go: 'Open Masters', do: ['In Masters add a “Work centre” first (for example “Turning”).', 'Then add a “Machine” and pick that work centre.'] },
  { n: 5, title: 'Tell the app how a product is made', href: '/engineering', go: 'Open Engineering', do: ['Click “Engineering” on the left. Click your product.', 'Add the BOM: the list of materials that go into it.', 'Add the routing: the steps and machines it goes through.'] },
  { n: 6, title: 'Put in the stock you already have', href: '/masters', go: 'Open Masters', do: ['In Masters click the tab “Import”.', 'Choose “Opening stock”. Upload your Excel or CSV file.', 'The columns must be: item_code, warehouse_code, lot_no, heat_no, qty, rate_rupees, as_of.'] },
  { n: 7, title: 'Add your bank account', href: '/accounts', go: 'Open Accounts', do: ['Click “Accounts” on the left.', 'Click “+ Bank account”. Type the bank name, account number and IFSC. Click Save.'] },
  { n: 8, title: 'Add your people', href: '/admin/users', go: 'Open Users', do: ['Click “Users” on the left.', 'Add each person with their email and their job (sales, stores, production, accounts).', 'Each person then sees only their own work.'] },
];

const DAILY: Step[] = [
  { n: 1, title: 'A customer asks for a price', href: '/sales', go: 'Open Sales', do: ['Sales → Enquiries → “+ New enquiry”. Pick the customer and the item and the quantity. Save.', 'Click the enquiry. Click “Make quotation”. Click “Work out price”. Click “Create quotation”.', 'On the quotation click “Send”.'] },
  { n: 2, title: 'The customer sends their order (PO)', href: '/sales', go: 'Open Sales', do: ['Open the quotation. Click “Record customer PO”. Type the PO number and date. Save.', 'The app makes the sales order by itself.'] },
  { n: 3, title: 'Buy the material', href: '/purchase', go: 'Open Purchase', do: ['Purchase → Orders → “+ New order”. Pick the vendor, items and quantity. Save.', 'The owner gets a task to approve it. After approval it is sent to the vendor.'] },
  { n: 4, title: 'Material arrives', href: '/stores', go: 'Open Stores', do: ['Stores → GRNs → “+ New GRN”. Pick the purchase order. Type the quantity received and the lot or heat number. Save.'] },
  { n: 5, title: 'Make the product', href: '/production', go: 'Open Production', do: ['Production → “+ New work order”. Pick the item and quantity.', 'Stores → “Issue to work order” to give it material.', 'Production → record what was made each day.'] },
  { n: 6, title: 'Check quality', href: '/quality', go: 'Open Quality', do: ['Do the final inspection. An invoice cannot be made before this is passed.'] },
  { n: 7, title: 'Send and bill', href: '/dispatch', go: 'Open Dispatch', do: ['Dispatch → make the invoice. The e-invoice is made from it.', 'When money comes: Accounts → “+ Receipt”.'] },
];

function Steps({ steps }: { steps: Step[] }) {
  return (
    <>
      {steps.map((s) => (
        <div className="li" key={s.n} style={{ alignItems: 'flex-start' }}>
          <div>
            <b style={{ fontSize: 16 }}>Step {s.n}. {s.title}</b>
            <ol style={{ margin: '6px 0 6px 18px', fontSize: 15, lineHeight: 1.6 }}>
              {s.do.map((d) => <li key={d}>{d}</li>)}
            </ol>
            <Link href={s.href} className="btn">{s.go}</Link>
          </div>
        </div>
      ))}
    </>
  );
}

export default function HelpPage() {
  return (
    <>
      <PageHeader title="How to use this app" sub="Read from the top. Do one step at a time. You cannot break anything." />
      <Card>
        <CardTitle>First: tell the app about your company (do this once)</CardTitle>
        <Steps steps={SETUP} />
      </Card>
      <Card>
        <CardTitle>Then: every day, follow the order of work</CardTitle>
        <Steps steps={DAILY} />
      </Card>
      <Card>
        <CardTitle>If you are stuck</CardTitle>
        <ul style={{ margin: '4px 0 4px 18px', fontSize: 15, lineHeight: 1.7 }}>
          <li>A red message tells you what is missing. Read it, fix that, and try again.</li>
          <li>Tasks that need you appear on the Dashboard (the home page). Click them to act.</li>
          <li>Use the search box at the top to find any customer, item or document.</li>
          <li>On the Dashboard the “Get started” box shows what is left to do.</li>
        </ul>
      </Card>
    </>
  );
}
