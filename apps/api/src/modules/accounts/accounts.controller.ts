import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { actor } from '../../common/context';
import { d } from '../../common/util';
import { fail } from '../../common/errors';
import { z, parse, dateStr, uuid, paise } from '../../common/zod';
import { Permission } from '../platform/guards';
import { ReportsService } from './reports.service';
import { PostingService } from './posting.service';
import { AuditService } from '../platform/audit.service';
import { fiscalYearOf } from '@mahisys/domain';
import { BankRecoService } from './bank-reco.service';
import { toTallyXml } from '@mahisys/integrations';
import { Res } from '@nestjs/common';

const range = (q: any) => {
  const to = q?.to ? d(q.to) : new Date();
  const from = q?.from ? d(q.from) : fiscalYearOf(to).start;
  return { from, to };
};

@Controller('accounts')
export class AccountsController {
  constructor(private readonly prisma: PrismaService, private readonly reports: ReportsService, private readonly posting: PostingService, private readonly audit: AuditService, private readonly reco: BankRecoService) {}

  @Get('chart') @Permission('ledger_account', 'view')
  async chart() {
    const c = actor().companyId;
    const [groups, accounts] = await Promise.all([
      this.prisma.account_group.findMany({ where: { company_id: c }, orderBy: { sort_order: 'asc' } }),
      this.prisma.ledger_account.findMany({ where: { company_id: c }, orderBy: { code: 'asc' } }),
    ]);
    return { groups, accounts };
  }

  @Post('ledger-accounts') @Permission('ledger_account', 'create')
  async addAccount(@Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ code: z.string(), name: z.string(), group_id: uuid, is_bank: z.boolean().default(false) }), body);
    return this.prisma.tx(async (tx) => {
      const row = await tx.ledger_account.create({ data: { company_id: a.companyId, ...b } });
      await this.audit.record(tx, 'ledger_account', row.id, 'create', undefined, row);
      return row;
    });
  }

  @Get('trial-balance') @Permission('voucher', 'view')
  tb(@Query() q: any) {
    const { from, to } = range(q);
    return this.reports.trialBalance(actor().companyId, from, to);
  }

  @Get('profit-loss') @Permission('voucher', 'view')
  pl(@Query() q: any) {
    const { from, to } = range(q);
    return this.reports.profitAndLossCompare(actor().companyId, from, to);
  }

  @Get('balance-sheet') @Permission('voucher', 'view')
  bs(@Query('as_of') asOf?: string) {
    return this.reports.balanceSheet(actor().companyId, asOf ? d(asOf) : new Date());
  }

  @Get('ledger/:accountId') @Permission('voucher', 'view')
  ledger(@Param('accountId') accountId: string, @Query() q: any) {
    const { from, to } = range(q);
    return this.reports.ledger(actor().companyId, accountId, from, to, q?.party_id);
  }

  @Get('day-book') @Permission('voucher', 'view')
  dayBook(@Query() q: any) {
    const { from, to } = range(q);
    return this.reports.dayBook(actor().companyId, from, to, q?.voucher_type);
  }

  @Get('vouchers/:id') @Permission('voucher', 'view')
  voucher(@Param('id') id: string) {
    return this.prisma.voucher.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { lines: true } });
  }

  @Post('vouchers') @Permission('voucher', 'create')
  async manual(@Body() body: unknown) {
    const a = actor();
    const b = parse(
      z.object({
        voucher_type: z.enum(['journal', 'receipt', 'payment', 'contra']),
        doc_date: dateStr,
        narration: z.string().optional(),
        lines: z.array(z.object({ account_id: uuid, debit_paise: paise.default('0'), credit_paise: paise.default('0'), party_type: z.string().optional(), party_id: uuid.optional(), cost_centre_id: uuid.optional() })).min(2),
      }),
      body,
    );
    return this.prisma.tx(async (tx) => {
      const v = await this.posting.postManual(tx, {
        companyId: a.companyId, docDate: d(b.doc_date), voucherType: b.voucher_type, narration: b.narration,
        lines: b.lines.map((l) => ({ accountId: l.account_id, debitPaise: l.debit_paise, creditPaise: l.credit_paise, partyType: l.party_type, partyId: l.party_id, costCentreId: l.cost_centre_id })),
      });
      await this.audit.record(tx, 'voucher', v.id, 'post', undefined, v);
      return v;
    });
  }

  @Post('vouchers/:id/reverse') @Permission('voucher', 'cancel')
  async reverse(@Param('id') id: string, @Body() body: any) {
    const b = parse(z.object({ doc_date: dateStr, reason: z.string().min(3) }), body);
    await this.prisma.voucher.findFirstOrThrow({ where: { id, company_id: actor().companyId } });
    return this.prisma.tx(async (tx) => {
      const r = await this.posting.reverse(tx, id, d(b.doc_date), b.reason);
      await this.audit.record(tx, 'voucher', id, 'reverse', undefined, { reversal: r.id, reason: b.reason });
      return r;
    });
  }

  @Get('periods') @Permission('accounting_period', 'view')
  periods() {
    return this.prisma.accounting_period.findMany({ where: { company_id: actor().companyId }, orderBy: { start_date: 'asc' } });
  }

  @Post('periods/:id/lock') @Permission('accounting_period', 'approve')
  async lock(@Param('id') id: string) {
    const a = actor();
    await this.prisma.accounting_period.findFirstOrThrow({ where: { id, company_id: a.companyId } });
    return this.prisma.tx(async (tx) => {
      const p = await tx.accounting_period.update({ where: { id }, data: { locked: true, locked_by: a.userId, locked_at: new Date() } });
      await this.audit.record(tx, 'accounting_period', id, 'lock', undefined, p);
      return p;
    });
  }

  @Get('invariants') @Permission('voucher', 'view')
  invariants() {
    return this.reports.invariants(actor().companyId);
  }

  @Get('banks') @Permission('voucher', 'view')
  banks() {
    return this.prisma.bank_account.findMany({ where: { company_id: actor().companyId } });
  }

  /**
   * Add a bank account. The first one takes over the ready-made "Bank Account (Current)" ledger;
   * later ones get a ledger of their own. The full account number is never stored, only the last four digits.
   */
  @Post('banks') @Permission('ledger_account', 'create')
  async addBank(@Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ bank_name: z.string().trim().min(2), account_no: z.string().trim().min(4).max(30), ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC must be 11 characters, like HDFC0001234') }), body);
    const masked = `XXXXXX${b.account_no.replace(/\s/g, '').slice(-4)}`;
    return this.prisma.tx(async (tx) => {
      const used = (await tx.bank_account.findMany({ where: { company_id: a.companyId }, select: { ledger_account_id: true } })).map((x) => x.ledger_account_id);
      if ((await tx.bank_account.count({ where: { company_id: a.companyId, bank_name: b.bank_name, account_no_masked: masked } })) > 0) fail('bank_exists', 'That bank account is already added');
      let ledger = await tx.ledger_account.findFirst({ where: { company_id: a.companyId, key: 'bank', is_bank: true, id: { notIn: used } } });
      if (ledger) ledger = await tx.ledger_account.update({ where: { id: ledger.id }, data: { name: `${b.bank_name} ${masked.slice(-4)}` } });
      else {
        const group = await tx.account_group.findFirstOrThrow({ where: { company_id: a.companyId, code: 'A-BANK' } });
        const n = await tx.ledger_account.count({ where: { company_id: a.companyId, group_id: group.id } });
        ledger = await tx.ledger_account.create({ data: { company_id: a.companyId, code: `13${String(n + 1).padStart(2, '0')}`, name: `${b.bank_name} ${masked.slice(-4)}`, group_id: group.id, is_bank: true } });
      }
      const row = await tx.bank_account.create({ data: { company_id: a.companyId, ledger_account_id: ledger.id, bank_name: b.bank_name, account_no_masked: masked, ifsc: b.ifsc } });
      await this.audit.record(tx, 'bank_account', row.id, 'create', undefined, row);
      return row;
    });
  }

  @Post('banks/:id/statement') @Permission('voucher', 'create')
  statement(@Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ csv: z.string().min(1).max(5_000_000) }), body);
    return this.reco.importStatement(actor().companyId, id, b.csv);
  }

  @Post('banks/:id/match') @Permission('voucher', 'edit')
  match(@Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ statement_line_id: uuid, voucher_line_id: uuid }), body);
    return this.reco.match(actor().companyId, id, b.statement_line_id, b.voucher_line_id);
  }

  @Get('banks/:id/brs') @Permission('voucher', 'view')
  brs(@Param('id') id: string, @Query('as_of') asOf?: string) {
    return this.reco.brs(actor().companyId, id, asOf ? d(asOf) : new Date());
  }

  /** Optional Tally export (SPEC §12): ledgers + vouchers for a date range as Tally XML. */
  @Get('tally-export') @Permission('voucher', 'export')
  async tally(@Query() q: any, @Res() res: any) {
    const a = actor();
    const { from, to } = range(q);
    const [company, groups, accounts, vouchers] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId } }),
      this.prisma.account_group.findMany({ where: { company_id: a.companyId } }),
      this.prisma.ledger_account.findMany({ where: { company_id: a.companyId } }),
      this.prisma.voucher.findMany({ where: { company_id: a.companyId, doc_date: { gte: from, lte: to } }, include: { lines: true }, orderBy: [{ doc_date: 'asc' }, { doc_no: 'asc' }] }),
    ]);
    const name = (id: string) => accounts.find((x) => x.id === id)!.name;
    const xml = toTallyXml(
      company.name,
      accounts.map((x) => ({ name: x.name, parent: groups.find((g) => g.id === x.group_id)!.name })),
      vouchers.map((v) => ({ number: v.doc_no, date: v.doc_date.toISOString().slice(0, 10), type: v.voucher_type, narration: v.narration ?? '', lines: v.lines.map((l) => ({ ledger: name(l.account_id), debitPaise: l.debit_paise, creditPaise: l.credit_paise })) })),
    );
    res.setHeader('content-type', 'application/xml');
    res.setHeader('content-disposition', 'attachment; filename="tally-export.xml"');
    res.send(xml);
  }
}
