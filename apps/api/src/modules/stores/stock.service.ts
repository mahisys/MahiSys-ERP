import { Injectable } from '@nestjs/common';
import { applyIssue, applyReceipt, fifoIssue, fifoReceipt, FifoLayer, WacState } from '@mahisys/domain';
import { Prisma } from '@mahisys/db';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId } from '../../common/context';
import { dec, num, ZERO_UUID } from '../../common/util';

export interface MoveRef {
  companyId: string;
  docDate: Date;
  refType: string;
  refId: string;
  refLineId?: string;
  idempotencyKey?: string;
}

export interface ReceiveInput extends MoveRef {
  itemId: string;
  warehouseId: string;
  binId?: string | null;
  lotId?: string | null;
  heatNo?: string | null;
  qty: number;
  valuePaise: bigint;
}

export interface IssueInput extends MoveRef {
  itemId: string;
  warehouseId: string;
  lotId?: string | null;
  qty: number;
  /** Allow moving held/rejected stock (QC disposition, return to vendor). Normal issues never set this. */
  allowBlockedLot?: boolean;
}

/**
 * Stock is a ledger, never a number (SPEC §2.5). Every movement appends a stock_ledger_entry;
 * quantity on hand is always derived from the ledger. stock_balance_cache is only a cache.
 * Valuation per item + warehouse: weighted average (default) or FIFO (SPEC §8.6).
 */
@Injectable()
export class StockService {
  constructor(private readonly prisma: PrismaService) {}

  private async lock(tx: Tx, itemId: string, warehouseId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${itemId + warehouseId}))`;
  }

  private async last(tx: Tx, itemId: string, warehouseId: string) {
    return tx.stock_ledger_entry.findFirst({ where: { item_id: itemId, warehouse_id: warehouseId }, orderBy: { id: 'desc' } });
  }

  private async fifoLayers(tx: Tx, itemId: string, warehouseId: string): Promise<FifoLayer[]> {
    const rows = await tx.stock_ledger_entry.findMany({ where: { item_id: itemId, warehouse_id: warehouseId }, orderBy: { id: 'asc' } });
    let layers: FifoLayer[] = [];
    for (const r of rows) {
      if (num(r.qty_in) > 0) layers = fifoReceipt(layers, num(r.qty_in), r.value_in_paise, String(r.id));
      else layers = fifoIssue(layers, num(r.qty_out)).layers;
    }
    return layers;
  }

  async receive(tx: Tx, i: ReceiveInput) {
    if (!(i.qty > 0)) fail('qty', 'Quantity must be positive', 'qty');
    if (i.idempotencyKey) {
      const dup = await tx.stock_ledger_entry.findUnique({ where: { idempotency_key: i.idempotencyKey } });
      if (dup) return dup;
    }
    await this.lock(tx, i.itemId, i.warehouseId);
    const wh = await tx.warehouse.findUniqueOrThrow({ where: { id: i.warehouseId } });
    const value = wh.is_valued ? i.valuePaise : 0n;
    const prev = await this.last(tx, i.itemId, i.warehouseId);
    const state: WacState = { qty: num(prev?.balance_qty), valuePaise: prev?.balance_value_paise ?? 0n };
    const next = applyReceipt(state, i.qty, value);
    const rate = i.qty ? value / BigInt(Math.max(1, Math.round(i.qty))) : 0n;
    const row = await tx.stock_ledger_entry.create({
      data: {
        company_id: i.companyId, doc_date: i.docDate, item_id: i.itemId, warehouse_id: i.warehouseId, bin_id: i.binId ?? null,
        lot_id: i.lotId ?? null, heat_no: i.heatNo ?? null, qty_in: dec(i.qty), rate_paise: rate, value_in_paise: value,
        balance_qty: dec(next.qty), balance_value_paise: next.valuePaise, ref_type: i.refType, ref_id: i.refId, ref_line_id: i.refLineId,
        idempotency_key: i.idempotencyKey, created_by: actorId(),
      },
    });
    await this.bumpCache(tx, i.companyId, i.itemId, i.warehouseId, i.lotId ?? null, i.qty, value);
    return row;
  }

  /** Issue stock; returns the ledger row (value_out_paise is the valued cost). */
  async issue(tx: Tx, i: IssueInput) {
    if (!(i.qty > 0)) fail('qty', 'Quantity must be positive', 'qty');
    if (i.idempotencyKey) {
      const dup = await tx.stock_ledger_entry.findUnique({ where: { idempotency_key: i.idempotencyKey } });
      if (dup) return dup;
    }
    await this.lock(tx, i.itemId, i.warehouseId);
    const [item, company] = await Promise.all([
      tx.item.findUniqueOrThrow({ where: { id: i.itemId } }),
      tx.company.findUniqueOrThrow({ where: { id: i.companyId } }),
    ]);
    if (i.lotId) {
      const lot = await tx.lot.findUniqueOrThrow({ where: { id: i.lotId } });
      if (!i.allowBlockedLot && (lot.qc_status === 'hold' || lot.qc_status === 'rejected')) {
        fail('qc_blocked', `Lot ${lot.lot_no} is on ${lot.qc_status === 'hold' ? 'QC hold' : 'rejection'} and cannot be issued`, 'lot_id');
      }
      const lotQty = await this.onHand(tx, i.itemId, i.warehouseId, i.lotId);
      if (lotQty < i.qty && !company.allow_negative_stock) fail('insufficient_stock', `Only ${lotQty} ${item.uom} of ${item.code} in lot ${lot.lot_no}`, 'qty');
    }
    const prev = await this.last(tx, i.itemId, i.warehouseId);
    const state: WacState = { qty: num(prev?.balance_qty), valuePaise: prev?.balance_value_paise ?? 0n };
    if (state.qty < i.qty && !company.allow_negative_stock) {
      fail('insufficient_stock', `Only ${state.qty} ${item.uom} of ${item.code} available in this warehouse`, 'qty');
    }
    let issueValue: bigint;
    let nextQty: number;
    let nextValue: bigint;
    if (item.valuation_method === 'fifo') {
      const layers = await this.fifoLayers(tx, i.itemId, i.warehouseId);
      const r = fifoIssue(layers, i.qty);
      issueValue = r.issueValuePaise;
      nextQty = Math.round((state.qty - i.qty) * 10000) / 10000;
      nextValue = state.valuePaise - issueValue;
    } else {
      const r = applyIssue(state, i.qty);
      issueValue = r.issueValuePaise;
      nextQty = r.state.qty;
      nextValue = r.state.valuePaise;
    }
    const row = await tx.stock_ledger_entry.create({
      data: {
        company_id: i.companyId, doc_date: i.docDate, item_id: i.itemId, warehouse_id: i.warehouseId, lot_id: i.lotId ?? null,
        qty_out: dec(i.qty), rate_paise: i.qty ? issueValue / BigInt(Math.max(1, Math.round(i.qty))) : 0n, value_out_paise: issueValue,
        balance_qty: dec(nextQty), balance_value_paise: nextValue, ref_type: i.refType, ref_id: i.refId, ref_line_id: i.refLineId,
        idempotency_key: i.idempotencyKey, created_by: actorId(),
      },
    });
    await this.bumpCache(tx, i.companyId, i.itemId, i.warehouseId, i.lotId ?? null, -i.qty, -issueValue);
    return row;
  }

  /** Transfer at book value between warehouses (QC hold → stores, stores → at-vendor, …). */
  async transfer(tx: Tx, i: IssueInput & { toWarehouseId: string; toLotId?: string | null }) {
    const out = await this.issue(tx, { ...i, idempotencyKey: i.idempotencyKey ? `${i.idempotencyKey}:out` : undefined });
    const inn = await this.receive(tx, {
      companyId: i.companyId, docDate: i.docDate, refType: i.refType, refId: i.refId, refLineId: i.refLineId,
      itemId: i.itemId, warehouseId: i.toWarehouseId, lotId: i.toLotId === undefined ? i.lotId : i.toLotId, qty: i.qty, valuePaise: out.value_out_paise,
      idempotencyKey: i.idempotencyKey ? `${i.idempotencyKey}:in` : undefined,
    });
    return { out, in: inn, valuePaise: out.value_out_paise };
  }

  private async bumpCache(tx: Tx, companyId: string, itemId: string, warehouseId: string, lotId: string | null, dq: number, dv: bigint) {
    const lot = lotId ?? ZERO_UUID;
    await tx.$executeRaw`
      INSERT INTO stock_balance_cache (item_id, warehouse_id, lot_id, company_id, qty, value_paise, updated_at)
      VALUES (${itemId}::uuid, ${warehouseId}::uuid, ${lot}::uuid, ${companyId}::uuid, ${dq}, ${dv}, now())
      ON CONFLICT (item_id, warehouse_id, lot_id)
      DO UPDATE SET qty = stock_balance_cache.qty + EXCLUDED.qty, value_paise = stock_balance_cache.value_paise + EXCLUDED.value_paise, updated_at = now()`;
  }

  /** Quantity on hand, always from the ledger. */
  async onHand(tx: Tx | PrismaService, itemId: string, warehouseId?: string, lotId?: string | null): Promise<number> {
    const r = await tx.stock_ledger_entry.aggregate({
      where: { item_id: itemId, ...(warehouseId ? { warehouse_id: warehouseId } : {}), ...(lotId ? { lot_id: lotId } : {}) },
      _sum: { qty_in: true, qty_out: true },
    });
    return num(r._sum.qty_in) - num(r._sum.qty_out);
  }

  /** Lots with positive balance in a warehouse, FIFO / FEFO ordered, excluding blocked lots. */
  async availableLots(tx: Tx | PrismaService, itemId: string, warehouseId: string, fefo = false) {
    const rows: any[] = await tx.$queryRaw`
      SELECT l.id, l.lot_no, l.heat_no, l.expiry_date, l.qc_status, l.created_at,
             SUM(s.qty_in) - SUM(s.qty_out) AS qty
        FROM stock_ledger_entry s JOIN lot l ON l.id = s.lot_id
       WHERE s.item_id = ${itemId}::uuid AND s.warehouse_id = ${warehouseId}::uuid
       GROUP BY l.id HAVING SUM(s.qty_in) - SUM(s.qty_out) > 0`;
    return rows
      .filter((r) => r.qc_status !== 'hold' && r.qc_status !== 'rejected')
      .map((r) => ({ ...r, qty: num(r.qty) }))
      .sort((a, b) => (fefo && a.expiry_date && b.expiry_date ? +a.expiry_date - +b.expiry_date : +a.created_at - +b.created_at));
  }

  /** Stock statement: qty and value per item and warehouse, from the ledger. */
  async statement(companyId: string, asOf?: Date) {
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT s.item_id, i.code AS item_code, i.name AS item_name, i.uom, s.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name, w.kind AS warehouse_kind,
             SUM(s.qty_in) - SUM(s.qty_out) AS qty, SUM(s.value_in_paise) - SUM(s.value_out_paise) AS value_paise
        FROM stock_ledger_entry s JOIN item i ON i.id = s.item_id JOIN warehouse w ON w.id = s.warehouse_id
       WHERE s.company_id = ${companyId}::uuid AND (${asOf ?? null}::date IS NULL OR s.doc_date <= ${asOf ?? null}::date)
       GROUP BY s.item_id, i.code, i.name, i.uom, s.warehouse_id, w.code, w.name, w.kind
      HAVING SUM(s.qty_in) - SUM(s.qty_out) <> 0
       ORDER BY i.code, w.code`;
    return rows.map((r) => ({ ...r, qty: num(r.qty), value_paise: BigInt(r.value_paise) }));
  }

  /** Total stock value per valued warehouse kind (for the inventory = ledger invariant). */
  async valueByKind(companyId: string, tx?: Tx): Promise<Record<string, bigint>> {
    const db = tx ?? this.prisma;
    const rows: any[] = await db.$queryRaw`
      SELECT w.kind, SUM(s.value_in_paise) - SUM(s.value_out_paise) AS v
        FROM stock_ledger_entry s JOIN warehouse w ON w.id = s.warehouse_id
       WHERE s.company_id = ${companyId}::uuid GROUP BY w.kind`;
    return Object.fromEntries(rows.map((r) => [r.kind, BigInt(r.v ?? 0)]));
  }

  /** Rebuild the cache from the ledger (nightly consistency job). */
  async rebuildCache(companyId: string) {
    await this.prisma.$transaction([
      this.prisma.$executeRaw`DELETE FROM stock_balance_cache WHERE company_id = ${companyId}::uuid`,
      this.prisma.$executeRaw`
        INSERT INTO stock_balance_cache (item_id, warehouse_id, lot_id, company_id, qty, value_paise, updated_at)
        SELECT item_id, warehouse_id, COALESCE(lot_id, ${ZERO_UUID}::uuid), company_id, SUM(qty_in) - SUM(qty_out), SUM(value_in_paise) - SUM(value_out_paise), now()
          FROM stock_ledger_entry WHERE company_id = ${companyId}::uuid
         GROUP BY item_id, warehouse_id, COALESCE(lot_id, ${ZERO_UUID}::uuid), company_id`,
    ]);
  }

  async cacheMatchesLedger(companyId: string): Promise<boolean> {
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT 1 FROM (
        SELECT item_id, warehouse_id, COALESCE(lot_id, ${ZERO_UUID}::uuid) lot_id, SUM(qty_in) - SUM(qty_out) q
          FROM stock_ledger_entry WHERE company_id = ${companyId}::uuid GROUP BY 1,2,3) l
      FULL JOIN (SELECT item_id, warehouse_id, lot_id, qty q FROM stock_balance_cache WHERE company_id = ${companyId}::uuid) c
        USING (item_id, warehouse_id, lot_id)
       WHERE COALESCE(l.q,0) <> COALESCE(c.q,0) LIMIT 1`;
    return rows.length === 0;
  }
}

export { Prisma };
