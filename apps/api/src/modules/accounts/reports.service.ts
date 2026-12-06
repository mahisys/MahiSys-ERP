import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { StockService } from '../stores/stock.service';

export interface TbRow {
  account_id: string;
  code: string;
  name: string;
  group_id: string;
  group_code: string;
  group_name: string;
  nature: string;
  opening_paise: bigint; // signed: debit positive
  debit_paise: bigint;
  credit_paise: bigint;
  closing_paise: bigint;
}

const big = (v: any) => BigInt(v ?? 0);

/**
 * Financial statements straight from voucher_line (SPEC §9.1): general ledger, day book,
 * trial balance (opening / movement / closing), P&L with gross and net profit, vertical
 * balance sheet with a "balanced" check, and the reconciliation invariants of §9.2.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService, private readonly stock: StockService) {}

  async trialBalance(companyId: string, from: Date, to: Date): Promise<{ rows: TbRow[]; totals: { debit: bigint; credit: bigint; opening: bigint; closing: bigint }; balanced: boolean }> {
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT a.id AS account_id, a.code, a.name, g.id AS group_id, g.code AS group_code, g.name AS group_name, g.nature,
             COALESCE(SUM(CASE WHEN l.doc_date < ${from}::date THEN l.debit_paise - l.credit_paise END), 0) AS opening,
             COALESCE(SUM(CASE WHEN l.doc_date BETWEEN ${from}::date AND ${to}::date THEN l.debit_paise END), 0) AS dr,
             COALESCE(SUM(CASE WHEN l.doc_date BETWEEN ${from}::date AND ${to}::date THEN l.credit_paise END), 0) AS cr
        FROM ledger_account a JOIN account_group g ON g.id = a.group_id
        LEFT JOIN voucher_line l ON l.account_id = a.id AND l.doc_date <= ${to}::date
       WHERE a.company_id = ${companyId}::uuid
       GROUP BY a.id, a.code, a.name, g.id, g.code, g.name, g.nature
       ORDER BY g.code, a.code`;
    const out: TbRow[] = rows
      .map((r) => {
        const opening = big(r.opening);
        const dr = big(r.dr);
        const cr = big(r.cr);
        return { account_id: r.account_id, code: r.code, name: r.name, group_id: r.group_id, group_code: r.group_code, group_name: r.group_name, nature: r.nature, opening_paise: opening, debit_paise: dr, credit_paise: cr, closing_paise: opening + dr - cr };
      })
      .filter((r) => r.opening_paise !== 0n || r.debit_paise !== 0n || r.credit_paise !== 0n);
    const totals = out.reduce((t, r) => ({ debit: t.debit + r.debit_paise, credit: t.credit + r.credit_paise, opening: t.opening + r.opening_paise, closing: t.closing + r.closing_paise }), { debit: 0n, credit: 0n, opening: 0n, closing: 0n });
    return { rows: out, totals, balanced: totals.debit === totals.credit && totals.closing === 0n && totals.opening === 0n };
  }

  /** Signed balances (debit positive) per account as on a date, optionally only movements from `from`. */
  private async balances(companyId: string, to: Date, from?: Date) {
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT a.id, a.code, a.name, a.key, g.code AS group_code, g.name AS group_name, g.nature, g.is_gross_profit,
             COALESCE(SUM(l.debit_paise - l.credit_paise), 0) AS bal
        FROM ledger_account a JOIN account_group g ON g.id = a.group_id
        LEFT JOIN voucher_line l ON l.account_id = a.id AND l.doc_date <= ${to}::date AND (${from ?? null}::date IS NULL OR l.doc_date >= ${from ?? null}::date)
       WHERE a.company_id = ${companyId}::uuid
       GROUP BY a.id, a.code, a.name, a.key, g.code, g.name, g.nature, g.is_gross_profit`;
    return rows.map((r) => ({ ...r, bal: big(r.bal) }));
  }

  async profitAndLoss(companyId: string, from: Date, to: Date) {
    const b = (await this.balances(companyId, to, from)).filter((r) => r.nature === 'income' || r.nature === 'expense');
    const line = (r: any) => ({ account_id: r.id, code: r.code, name: r.name, group: r.group_name, amount_paise: r.nature === 'income' ? -r.bal : r.bal });
    const directIncome = b.filter((r) => r.nature === 'income' && r.is_gross_profit).map(line);
    const directExpense = b.filter((r) => r.nature === 'expense' && r.is_gross_profit).map(line);
    const indirectIncome = b.filter((r) => r.nature === 'income' && !r.is_gross_profit).map(line);
    const indirectExpense = b.filter((r) => r.nature === 'expense' && !r.is_gross_profit).map(line);
    const sum = (xs: any[]) => xs.reduce((s, x) => s + x.amount_paise, 0n);
    const grossProfit = sum(directIncome) - sum(directExpense);
    const netProfit = grossProfit + sum(indirectIncome) - sum(indirectExpense);
    return { from, to, directIncome, directExpense, grossProfit_paise: grossProfit, indirectIncome, indirectExpense, netProfit_paise: netProfit };
  }

  /** Comparison with the previous period of the same length. */
  async profitAndLossCompare(companyId: string, from: Date, to: Date) {
    const days = Math.round((to.getTime() - from.getTime()) / 86400000) + 1;
    const pTo = new Date(from.getTime() - 86400000);
    const pFrom = new Date(pTo.getTime() - (days - 1) * 86400000);
    return { current: await this.profitAndLoss(companyId, from, to), previous: await this.profitAndLoss(companyId, pFrom, pTo) };
  }

  /** Vertical balance sheet; current-year profit shown under equity until year-end closing. */
  async balanceSheet(companyId: string, asOf: Date) {
    const b = await this.balances(companyId, asOf);
    const pl = b.filter((r) => r.nature === 'income' || r.nature === 'expense').reduce((s, r) => s - r.bal, 0n); // profit = credit balance
    const group = (nature: string, sign: bigint) => {
      const m = new Map<string, { group: string; amount_paise: bigint; accounts: any[] }>();
      for (const r of b.filter((x) => x.nature === nature && x.bal !== 0n)) {
        const g = m.get(r.group_code) ?? { group: r.group_name as string, amount_paise: 0n, accounts: [] as any[] };
        g.amount_paise += sign * r.bal;
        g.accounts.push({ account_id: r.id, code: r.code, name: r.name, amount_paise: sign * r.bal });
        m.set(r.group_code, g);
      }
      return [...m.values()];
    };
    const assets = group('asset', 1n);
    const liabilities = group('liability', -1n);
    const equity = group('equity', -1n);
    if (pl !== 0n) equity.push({ group: 'Profit & Loss (current period)', amount_paise: pl, accounts: [] });
    const total = (xs: any[]) => xs.reduce((s, x) => s + x.amount_paise, 0n);
    const totalAssets = total(assets);
    const totalLiabEq = total(liabilities) + total(equity);
    return { asOf, assets, liabilities, equity, totalAssets_paise: totalAssets, totalLiabilitiesAndEquity_paise: totalLiabEq, balanced: totalAssets === totalLiabEq };
  }

  async ledger(companyId: string, accountId: string, from: Date, to: Date, partyId?: string) {
    const opening: any[] = await this.prisma.$queryRaw`
      SELECT COALESCE(SUM(debit_paise - credit_paise), 0) AS bal FROM voucher_line
       WHERE account_id = ${accountId}::uuid AND doc_date < ${from}::date AND (${partyId ?? null}::uuid IS NULL OR party_id = ${partyId ?? null}::uuid)`;
    const lines = await this.prisma.voucher_line.findMany({
      where: { company_id: companyId, account_id: accountId, doc_date: { gte: from, lte: to }, ...(partyId ? { party_id: partyId } : {}) },
      include: { voucher: { select: { doc_no: true, voucher_type: true, narration: true, source_type: true, source_id: true } } },
      orderBy: [{ doc_date: 'asc' }, { voucher_id: 'asc' }],
    });
    let run = big(opening[0]?.bal);
    const openingBal = run;
    const rows = lines.map((l) => {
      run += l.debit_paise - l.credit_paise;
      return { ...l, running_paise: run };
    });
    return { opening_paise: openingBal, rows, closing_paise: run };
  }

  async dayBook(companyId: string, from: Date, to: Date, voucherType?: string) {
    return this.prisma.voucher.findMany({
      where: { company_id: companyId, doc_date: { gte: from, lte: to }, ...(voucherType ? { voucher_type: voucherType } : {}) },
      include: { lines: true },
      orderBy: [{ doc_date: 'asc' }, { doc_no: 'asc' }],
    });
  }

  private async keyBalance(companyId: string, keys: string[]): Promise<bigint> {
    const r: any[] = await this.prisma.$queryRaw`
      SELECT COALESCE(SUM(l.debit_paise - l.credit_paise), 0) AS bal FROM voucher_line l JOIN ledger_account a ON a.id = l.account_id
       WHERE a.company_id = ${companyId}::uuid AND a.key = ANY(${keys})`;
    return big(r[0]?.bal);
  }

  /**
   * Reconciliation invariants (SPEC §9.2), run nightly and by tests:
   *  inventory ledger = stock ledger value; receivable control = open customer documents;
   *  payable control = open vendor documents; WIP ledger = WIP by work order.
   */
  async invariants(companyId: string) {
    const byKind = await this.stock.valueByKind(companyId);
    const stockValue = Object.entries(byKind).filter(([k]) => k !== 'wip' && k !== 'customer_owned').reduce((s, [, v]) => s + v, 0n);
    const invLedger = await this.keyBalance(companyId, ['inventory_raw', 'inventory_bought_out', 'inventory_fg', 'inventory_scrap']);

    const inv = await this.prisma.invoice.findMany({ where: { company_id: companyId, status: 'saved' } });
    const openReceivable = inv.reduce((s, i) => s + (i.doc_type === 'CRN' ? -1n : 1n) * (i.total_paise - i.received_paise), 0n);
    const recLedger = await this.keyBalance(companyId, ['customer_receivable']);

    const bills = await this.prisma.vendor_bill.findMany({ where: { company_id: companyId, status: { not: 'on_hold' } } });
    const openPayable = bills.reduce((s, b) => s + (b.kind === 'debit_note' ? -1n : 1n) * (b.total_paise - b.tds_paise - b.paid_paise), 0n);
    const payLedger = -(await this.keyBalance(companyId, ['vendor_payable']));

    const wipLedger = await this.keyBalance(companyId, ['wip', 'wip_jobwork']);
    const wipRows: any[] = await this.prisma.$queryRaw`
      SELECT COALESCE(SUM(l.debit_paise - l.credit_paise), 0) AS bal FROM voucher_line l JOIN ledger_account a ON a.id = l.account_id
       WHERE a.company_id = ${companyId}::uuid AND a.key IN ('wip','wip_jobwork') AND l.source_type IN ('work_order','job_card','material_issue','production_entry','jobwork_bill','jobwork_challan')`;
    const wipByWo = big(wipRows[0]?.bal);

    const checks = {
      inventory: { ledger_paise: invLedger, stock_paise: stockValue, ok: invLedger === stockValue },
      receivable: { ledger_paise: recLedger, open_documents_paise: openReceivable, ok: recLedger === openReceivable },
      payable: { ledger_paise: payLedger, open_documents_paise: openPayable, ok: payLedger === openPayable },
      wip: { ledger_paise: wipLedger, by_work_order_paise: wipByWo, ok: wipLedger === wipByWo },
    };
    return { ...checks, ok: Object.values(checks).every((c) => c.ok) };
  }
}
