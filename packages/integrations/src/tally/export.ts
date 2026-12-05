/**
 * Tally XML export (SPEC §12, optional adapter). Produces an ENVELOPE/IMPORTDATA document
 * with LEDGER masters and VOUCHER entries that Tally's "Import Data" accepts.
 * Amount sign convention in Tally: debit = negative ISDEEMEDPOSITIVE=Yes amount.
 */
export interface TallyLedger { name: string; parent: string }
export interface TallyVoucherLine { ledger: string; debitPaise: bigint; creditPaise: bigint }
export interface TallyVoucher { number: string; date: string; type: string; narration?: string; lines: TallyVoucherLine[] }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const amt = (p: bigint) => {
  const neg = p < 0n;
  const a = neg ? -p : p;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
};
const TYPE: Record<string, string> = { journal: 'Journal', sales: 'Sales', purchase: 'Purchase', receipt: 'Receipt', payment: 'Payment', contra: 'Contra', debit_note: 'Debit Note', credit_note: 'Credit Note' };

export function toTallyXml(company: string, ledgers: TallyLedger[], vouchers: TallyVoucher[]): string {
  const msgs: string[] = [];
  for (const l of ledgers) {
    msgs.push(`<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${esc(l.name)}" ACTION="Create"><NAME>${esc(l.name)}</NAME><PARENT>${esc(l.parent)}</PARENT></LEDGER></TALLYMESSAGE>`);
  }
  for (const v of vouchers) {
    const entries = v.lines
      .map((l) => {
        const debit = l.debitPaise > 0n;
        return `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${esc(l.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${amt(debit ? -l.debitPaise : l.creditPaise)}</AMOUNT></ALLLEDGERENTRIES.LIST>`;
      })
      .join('');
    msgs.push(`<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${TYPE[v.type] ?? 'Journal'}" ACTION="Create"><DATE>${v.date.replace(/-/g, '')}</DATE><VOUCHERTYPENAME>${TYPE[v.type] ?? 'Journal'}</VOUCHERTYPENAME><VOUCHERNUMBER>${esc(v.number)}</VOUCHERNUMBER><NARRATION>${esc(v.narration ?? '')}</NARRATION>${entries}</VOUCHER></TALLYMESSAGE>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?><ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${esc(company)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>${msgs.join('')}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
}
