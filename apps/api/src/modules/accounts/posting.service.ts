import { Injectable } from '@nestjs/common';
import { AccountMap, assertBalanced, buildVoucher, PostingEvent } from '@mahisys/domain';
import { Tx } from '../../common/prisma.service';
import { actorId } from '../../common/context';
import { fail } from '../../common/errors';
import { NumberSeriesService } from '../platform/number-series.service';
import { EventBus } from '../platform/events.service';

export interface PostInput {
  companyId: string;
  plantId?: string | null;
  docDate: Date;
  event: PostingEvent;
  narration?: string;
  /** Distinguishes several postings from one source document (e.g. invoice: sales + cogs). */
  idempotencySuffix?: string;
  /** customer | vendor for party lines */
  partyType?: 'customer' | 'vendor';
  categoryCode?: string | null;
}

const SERIES: Record<string, string> = {
  journal: 'voucher_journal', sales: 'voucher_sales', purchase: 'voucher_purchase', receipt: 'voucher_receipt',
  payment: 'voucher_payment', contra: 'voucher_contra', debit_note: 'voucher_debit_note', credit_note: 'voucher_credit_note',
};

/**
 * PostingService.post(event) (SPEC §9.2): the ONLY writer of voucher rows.
 * Business event → posting rules (@mahisys/domain) → posting_rule account mapping → balanced voucher.
 * Balance, immutability and period lock are also enforced by DB triggers.
 */
@Injectable()
export class PostingService {
  constructor(private readonly series: NumberSeriesService, private readonly bus: EventBus) {}

  async accountMap(tx: Tx, companyId: string, plantId?: string | null, categoryCode?: string | null): Promise<AccountMap> {
    const rules = await tx.posting_rule.findMany({ where: { company_id: companyId } });
    const map: Record<string, string> = {};
    const score = (r: (typeof rules)[number]) => (r.plant_id ? 2 : 0) + (r.category_code ? 1 : 0);
    for (const r of rules.sort((a, b) => score(a) - score(b))) {
      if (r.plant_id && r.plant_id !== plantId) continue;
      if (r.category_code && r.category_code !== categoryCode) continue;
      map[r.account_key] = r.account_id;
    }
    return map as AccountMap;
  }

  async post(tx: Tx, p: PostInput) {
    const key = `${p.event.type}:${p.event.sourceType}:${p.event.sourceId}${p.idempotencySuffix ? ':' + p.idempotencySuffix : ''}`;
    const existing = await tx.voucher.findUnique({ where: { idempotency_key: key }, include: { lines: true } });
    if (existing) return existing;
    const accounts = await this.accountMap(tx, p.companyId, p.plantId, p.categoryCode);
    let v;
    try {
      v = buildVoucher(p.event, accounts);
      assertBalanced(v.lines);
    } catch (e: any) {
      return fail('posting_failed', e.message);
    }
    const docNo = await this.series.next(tx, p.companyId, SERIES[v.voucherType], null, p.docDate);
    const voucher = await tx.voucher.create({
      data: {
        company_id: p.companyId, plant_id: p.plantId ?? null, doc_no: docNo, doc_date: p.docDate, voucher_type: v.voucherType,
        narration: p.narration, source_type: p.event.sourceType, source_id: p.event.sourceId, posting_event: p.event.type,
        idempotency_key: key, created_by: actorId(),
        lines: {
          create: v.lines.map((l) => ({
            company_id: p.companyId, doc_date: p.docDate, account_id: l.accountId, debit_paise: l.debitPaise, credit_paise: l.creditPaise,
            party_type: l.partyId ? (p.partyType ?? partyTypeFor(l.accountKey)) : null, party_id: l.partyId ?? null,
            cost_centre_id: l.costCentreId ?? null, source_type: l.sourceType, source_id: l.sourceId,
          })),
        },
      },
      include: { lines: true },
    });
    await this.bus.emit(tx, { type: 'voucher.posted', companyId: p.companyId, plantId: p.plantId, entityType: 'voucher', entityId: voucher.id, payload: { doc_no: docNo, posting_event: p.event.type, source_type: p.event.sourceType, source_id: p.event.sourceId } });
    return voucher;
  }

  /** Manual journal / receipt / payment / contra (SPEC §9.1). */
  async postManual(tx: Tx, p: { companyId: string; plantId?: string | null; docDate: Date; voucherType: 'journal' | 'receipt' | 'payment' | 'contra'; narration?: string; lines: Array<{ accountId: string; debitPaise: bigint; creditPaise: bigint; partyType?: string; partyId?: string; costCentreId?: string }> }) {
    try {
      assertBalanced(p.lines);
    } catch (e: any) {
      return fail('unbalanced', e.message);
    }
    const docNo = await this.series.next(tx, p.companyId, SERIES[p.voucherType], null, p.docDate);
    const v = await tx.voucher.create({
      data: {
        company_id: p.companyId, plant_id: p.plantId ?? null, doc_no: docNo, doc_date: p.docDate, voucher_type: p.voucherType, narration: p.narration,
        source_type: 'manual', created_by: actorId(),
        lines: { create: p.lines.map((l) => ({ company_id: p.companyId, doc_date: p.docDate, account_id: l.accountId, debit_paise: l.debitPaise, credit_paise: l.creditPaise, party_type: l.partyType ?? null, party_id: l.partyId ?? null, cost_centre_id: l.costCentreId ?? null, source_type: 'manual' })) },
      },
      include: { lines: true },
    });
    await this.bus.emit(tx, { type: 'voucher.posted', companyId: p.companyId, entityType: 'voucher', entityId: v.id, payload: { doc_no: docNo, posting_event: 'manual' } });
    return v;
  }

  /**
   * Keyed journal for movements the §9.2 table does not name (e.g. clearing GRNI when rejected
   * material goes back before the bill is booked). Still balanced, still idempotent, still the
   * only writer of vouchers.
   * ASSUMPTION: rejected-before-billing returns post Dr GRNI / Cr Inventory.
   */
  async postKeyed(tx: Tx, p: { companyId: string; plantId?: string | null; docDate: Date; sourceType: string; sourceId: string; eventName: string; narration?: string; lines: Array<{ key: string; debitPaise?: bigint; creditPaise?: bigint; partyId?: string; partyType?: string }> }) {
    const key = `${p.eventName}:${p.sourceType}:${p.sourceId}`;
    const existing = await tx.voucher.findUnique({ where: { idempotency_key: key } });
    if (existing) return existing;
    const map = (await this.accountMap(tx, p.companyId, p.plantId)) as Record<string, string>;
    const lines = p.lines.filter((l) => (l.debitPaise ?? 0n) + (l.creditPaise ?? 0n) > 0n).map((l) => {
      const accountId = map[l.key];
      if (!accountId) fail('posting_failed', `No account mapped for "${l.key}"`);
      return { accountId, debitPaise: l.debitPaise ?? 0n, creditPaise: l.creditPaise ?? 0n, partyId: l.partyId, partyType: l.partyType };
    });
    if (!lines.length) return null;
    try {
      assertBalanced(lines);
    } catch (e: any) {
      return fail('unbalanced', e.message);
    }
    const docNo = await this.series.next(tx, p.companyId, 'voucher_journal', null, p.docDate);
    return tx.voucher.create({
      data: {
        company_id: p.companyId, plant_id: p.plantId ?? null, doc_no: docNo, doc_date: p.docDate, voucher_type: 'journal', narration: p.narration,
        source_type: p.sourceType, source_id: p.sourceId, posting_event: p.eventName, idempotency_key: key, created_by: actorId(),
        lines: { create: lines.map((l) => ({ company_id: p.companyId, doc_date: p.docDate, account_id: l.accountId, debit_paise: l.debitPaise, credit_paise: l.creditPaise, party_type: l.partyType ?? null, party_id: l.partyId ?? null, source_type: p.sourceType, source_id: p.sourceId })) },
      },
    });
  }

  /** Corrections are reversing vouchers (SPEC §9.2). */
  async reverse(tx: Tx, voucherId: string, docDate: Date, reason: string) {
    const v = await tx.voucher.findUniqueOrThrow({ where: { id: voucherId }, include: { lines: true } });
    if (v.status === 'reversed') fail('already_reversed', `Voucher ${v.doc_no} is already reversed`);
    const docNo = await this.series.next(tx, v.company_id, SERIES[v.voucher_type], null, docDate);
    const r = await tx.voucher.create({
      data: {
        company_id: v.company_id, plant_id: v.plant_id, doc_no: docNo, doc_date: docDate, voucher_type: v.voucher_type,
        narration: `Reversal of ${v.doc_no}: ${reason}`, source_type: v.source_type, source_id: v.source_id, posting_event: `${v.posting_event}:reversal`,
        reversal_of: v.id, idempotency_key: v.idempotency_key ? `${v.idempotency_key}:reversal` : null, created_by: actorId(),
        lines: {
          create: v.lines.map((l) => ({
            company_id: l.company_id, doc_date: docDate, account_id: l.account_id, debit_paise: l.credit_paise, credit_paise: l.debit_paise,
            party_type: l.party_type, party_id: l.party_id, cost_centre_id: l.cost_centre_id, source_type: l.source_type, source_id: l.source_id,
          })),
        },
      },
    });
    await tx.voucher.update({ where: { id: v.id }, data: { status: 'reversed' } });
    return r;
  }

  async reverseBySource(tx: Tx, sourceType: string, sourceId: string, docDate: Date, reason: string) {
    const vs = await tx.voucher.findMany({ where: { source_type: sourceType, source_id: sourceId, status: 'posted', reversal_of: null } });
    for (const v of vs) await this.reverse(tx, v.id, docDate, reason);
    return vs.length;
  }
}

function partyTypeFor(key: string): string | null {
  if (key === 'customer_receivable' || key === 'tds_receivable') return 'customer';
  if (key === 'vendor_payable' || key === 'tds_payable') return 'vendor';
  return null;
}
