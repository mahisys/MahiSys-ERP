import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { parseCsv } from '../imports/import.service';

const toPaise = (s: string) => {
  const t = s.replace(/[,₹\s]/g, '');
  if (!t) return 0n;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) throw new Error(`bad amount "${s}"`);
  const [r, p = ''] = t.split('.');
  return BigInt(r) * 100n + BigInt((p + '00').slice(0, 2));
};

/**
 * Bank reconciliation (SPEC §9.1): import a statement (CSV: date, description, reference,
 * debit, credit), auto-match to bank voucher lines by amount, date window and reference,
 * manual match, and the bank reconciliation statement (BRS).
 * Statement debit = money out of the bank = credit on the bank ledger, and vice versa.
 */
@Injectable()
export class BankRecoService {
  constructor(private readonly prisma: PrismaService) {}

  async importStatement(companyId: string, bankAccountId: string, csv: string) {
    const bank = await this.prisma.bank_account.findFirstOrThrow({ where: { id: bankAccountId, company_id: companyId } });
    const rows = parseCsv(csv);
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const col = (n: string) => { const i = header.indexOf(n); if (i < 0) fail('bad_header', `Missing column ${n}`); return i; };
    const [di, de, re, dr, cr] = ['date', 'description', 'reference', 'debit', 'credit'].map(col);
    const data = rows.slice(1).map((r, k) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r[di]?.trim() ?? '')) fail('bad_row', `Row ${k + 2}: date must be YYYY-MM-DD`);
      return { company_id: companyId, bank_account_id: bank.id, txn_date: new Date(`${r[di].trim()}T00:00:00Z`), description: r[de] ?? '', reference: r[re] || null, debit_paise: toPaise(r[dr] ?? ''), credit_paise: toPaise(r[cr] ?? '') };
    });
    await this.prisma.bank_statement_line.createMany({ data });
    return { imported: data.length, matched: await this.autoMatch(companyId, bank.id) };
  }

  /** Auto-match: same amount on the opposite side, within ±3 days; a reference hit wins ties. */
  async autoMatch(companyId: string, bankAccountId: string) {
    const bank = await this.prisma.bank_account.findUniqueOrThrow({ where: { id: bankAccountId } });
    const open = await this.prisma.bank_statement_line.findMany({ where: { bank_account_id: bank.id, matched_voucher_line_id: null } });
    const used = new Set((await this.prisma.bank_statement_line.findMany({ where: { bank_account_id: bank.id, NOT: { matched_voucher_line_id: null } }, select: { matched_voucher_line_id: true } })).map((x) => x.matched_voucher_line_id!));
    let n = 0;
    for (const s of open) {
      const from = new Date(s.txn_date.getTime() - 3 * 86400000);
      const to = new Date(s.txn_date.getTime() + 3 * 86400000);
      const cands = await this.prisma.voucher_line.findMany({
        where: { company_id: companyId, account_id: bank.ledger_account_id, doc_date: { gte: from, lte: to }, ...(s.debit_paise > 0n ? { credit_paise: s.debit_paise } : { debit_paise: s.credit_paise }) },
        include: { voucher: true },
      });
      const free = cands.filter((c) => !used.has(c.id));
      const pick = free.find((c) => s.reference && (c.voucher.narration ?? '').includes(s.reference)) ?? (free.length === 1 ? free[0] : undefined);
      if (pick) {
        await this.prisma.bank_statement_line.update({ where: { id: s.id }, data: { matched_voucher_line_id: pick.id } });
        used.add(pick.id);
        n++;
      }
    }
    return n;
  }

  async match(companyId: string, bankAccountId: string, statementLineId: string, voucherLineId: string) {
    const bank = await this.prisma.bank_account.findFirstOrThrow({ where: { id: bankAccountId, company_id: companyId } });
    const s = await this.prisma.bank_statement_line.findFirstOrThrow({ where: { id: statementLineId, bank_account_id: bank.id } });
    const v = await this.prisma.voucher_line.findFirstOrThrow({ where: { id: voucherLineId, company_id: companyId } });
    if (v.account_id !== bank.ledger_account_id) fail('wrong_account', 'That voucher line is not on this bank account');
    if (s.matched_voucher_line_id) fail('already_matched', 'This statement line is already matched');
    if (await this.prisma.bank_statement_line.findFirst({ where: { bank_account_id: bank.id, matched_voucher_line_id: v.id } })) fail('already_matched', 'That voucher line is already matched to another statement line');
    const amountOk = s.debit_paise > 0n ? v.credit_paise === s.debit_paise : v.debit_paise === s.credit_paise;
    if (!amountOk) fail('amount_mismatch', 'Statement amount and voucher amount differ');
    return this.prisma.bank_statement_line.update({ where: { id: s.id }, data: { matched_voucher_line_id: v.id } });
  }

  /** BRS: balance per books vs per bank with the unmatched items on each side. */
  async brs(companyId: string, bankAccountId: string, asOf: Date) {
    const bank = await this.prisma.bank_account.findFirstOrThrow({ where: { id: bankAccountId, company_id: companyId } });
    const lines = await this.prisma.voucher_line.findMany({ where: { account_id: bank.ledger_account_id, doc_date: { lte: asOf } }, include: { voucher: { select: { doc_no: true, narration: true } } } });
    const stmt = await this.prisma.bank_statement_line.findMany({ where: { bank_account_id: bank.id, txn_date: { lte: asOf } } });
    const matched = new Set(stmt.map((s) => s.matched_voucher_line_id).filter(Boolean));
    const books = lines.reduce((s, l) => s + l.debit_paise - l.credit_paise, 0n);
    const perBank = stmt.reduce((s, l) => s + l.credit_paise - l.debit_paise, 0n);
    const notInBank = lines.filter((l) => !matched.has(l.id));
    const notInBooks = stmt.filter((s) => !s.matched_voucher_line_id);
    return {
      as_of: asOf, balance_per_books_paise: books, balance_per_bank_paise: perBank,
      unpresented: notInBank.map((l) => ({ id: l.id, voucher: l.voucher.doc_no, date: l.doc_date, amount_paise: l.debit_paise - l.credit_paise, narration: l.voucher.narration })),
      not_in_books: notInBooks.map((s) => ({ id: s.id, date: s.txn_date, description: s.description, amount_paise: s.credit_paise - s.debit_paise })),
      reconciles: books - notInBank.reduce((s, l) => s + l.debit_paise - l.credit_paise, 0n) === perBank - notInBooks.reduce((s, x) => s + x.credit_paise - x.debit_paise, 0n),
    };
  }
}
