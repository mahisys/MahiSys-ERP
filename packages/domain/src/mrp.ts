/**
 * Regenerative MRP (SPEC 8.4).
 *
 * Algorithm:
 *  1. Compute a low-level code (deepest BOM level) for every item; detect cycles.
 *  2. Process items level by level (0, 1, 2 …) so each item is netted exactly once, after
 *     every parent that can generate demand for it has been planned.
 *  3. For each item, walk day buckets in date order keeping a projected available balance:
 *       start = on hand − reserved; + scheduled receipts; − gross requirements.
 *     When the balance falls below the item's threshold (safety stock, or min for min/max),
 *     the shortfall is the net requirement; lot sizing turns it into a planned order due that day,
 *     starting `leadTimeDays` earlier.
 *  4. Each planned order of a make/job-work item explodes its BOM: child gross requirement =
 *     order qty × qtyPer × (1 + scrap%/100), dated on the parent order's START date and pegged to
 *     the same demand references.
 */
import { addDays, parseDateString } from './dates';
import { roundQty } from './quantity';

export type LotSizing =
  | { kind: 'lot_for_lot' }
  | { kind: 'fixed'; qty: number }
  | { kind: 'min_max'; min: number; max: number }
  | { kind: 'multiple'; multiple: number; minQty?: number };

export type MakeOrBuy = 'make' | 'buy' | 'jobwork';

export interface MrpItem {
  code: string;
  leadTimeDays: number;
  lotSizing: LotSizing;
  safetyStock: number;
  makeOrBuy: MakeOrBuy;
}

export interface MrpBomLine {
  child: string;
  qtyPer: number;
  scrapPercent: number;
}

export interface MrpBom {
  parent: string;
  lines: MrpBomLine[];
}

export interface MrpDemand {
  item: string;
  qty: number;
  /** 'YYYY-MM-DD' */
  dueDate: string;
  sourceRef: string;
}

export interface MrpScheduledReceipt {
  item: string;
  qty: number;
  dueDate: string;
  sourceRef?: string;
}

export interface MrpInput {
  items: MrpItem[];
  boms: MrpBom[];
  demands: MrpDemand[];
  onHand: Record<string, number>;
  reserved: Record<string, number>;
  scheduledReceipts: MrpScheduledReceipt[];
  /** 'YYYY-MM-DD' (IST) — the plan date; pass it in, never read the clock */
  today: string;
}

export type PlannedOrderKind = 'work_order' | 'purchase_indent' | 'jobwork_order';

export interface PlannedOrder {
  item: string;
  qty: number;
  dueDate: string;
  startDate: string;
  kind: PlannedOrderKind;
  /** Demand sourceRefs (or 'safety_stock') this order serves */
  peggedTo: string[];
}

export interface ItemRequirement {
  item: string;
  lowLevelCode: number;
  /** Total gross requirement (independent + dependent) */
  gross: number;
  /** on hand − reserved at the start of the plan */
  available: number;
  scheduledReceipts: number;
  safetyStock: number;
  /** Sum of shortfalls that had to be covered by planned orders */
  net: number;
  plannedQty: number;
  /** Projected available balance after the last bucket */
  projectedEnd: number;
}

export interface Shortage {
  item: string;
  qty: number;
  /** First date on which the item falls short */
  firstShortDate: string;
  /** True when at least one covering order should already have started */
  late: boolean;
}

export type MrpExceptionCode = 'late' | 'past_due_demand' | 'past_due_receipt';

export interface MrpException {
  code: MrpExceptionCode;
  item: string;
  date: string;
  message: string;
  ref?: string;
}

export interface MrpResult {
  plannedOrders: PlannedOrder[];
  requirements: ItemRequirement[];
  shortages: Shortage[];
  exceptions: MrpException[];
  lowLevelCodes: Record<string, number>;
}

export class BomCycleError extends Error {
  constructor(public readonly path: string[]) {
    super(`BOM cycle detected: ${path.join(' -> ')}`);
    this.name = 'BomCycleError';
  }
}

/** Compute low-level codes (max depth at which each item appears). Throws BomCycleError. */
export function computeLowLevelCodes(itemCodes: string[], boms: MrpBom[]): Record<string, number> {
  const children = new Map<string, string[]>();
  for (const b of boms) children.set(b.parent, [...(children.get(b.parent) ?? []), ...b.lines.map((l) => l.child)]);

  // Cycle detection by DFS colouring.
  const state = new Map<string, 1 | 2>(); // 1 = on stack, 2 = done
  const stack: string[] = [];
  const visit = (code: string): void => {
    const st = state.get(code);
    if (st === 2) return;
    if (st === 1) {
      throw new BomCycleError([...stack.slice(stack.indexOf(code)), code]);
    }
    state.set(code, 1);
    stack.push(code);
    for (const c of children.get(code) ?? []) visit(c);
    stack.pop();
    state.set(code, 2);
  };
  const all = new Set<string>([...itemCodes, ...children.keys()]);
  for (const c of all) visit(c);

  // Longest-path depth: relax repeatedly in topological order (graph is now known to be acyclic).
  const llc: Record<string, number> = {};
  for (const c of all) llc[c] = 0;
  const order: string[] = [];
  const seen = new Set<string>();
  const topo = (code: string): void => {
    if (seen.has(code)) return;
    seen.add(code);
    for (const c of children.get(code) ?? []) topo(c);
    order.push(code);
  };
  for (const c of all) topo(c);
  order.reverse(); // parents before children
  for (const p of order) {
    for (const c of children.get(p) ?? []) llc[c] = Math.max(llc[c] ?? 0, llc[p] + 1);
  }
  return llc;
}

interface GrossReq {
  date: string;
  qty: number;
  pegs: string[];
}

const KIND: Record<MakeOrBuy, PlannedOrderKind> = {
  make: 'work_order',
  buy: 'purchase_indent',
  jobwork: 'jobwork_order',
};

/**
 * Size an order given the shortfall `net` (> 0) and the projected balance `pab` after demand.
 * ASSUMPTION (fixed): a fixed lot is ordered in whole multiples of the lot size in one order.
 * ASSUMPTION (min_max): when the balance drops below max(min, safety stock), order up to `max`
 *   (never less than the shortfall).
 */
function sizeLot(ls: LotSizing, net: number, pab: number): number {
  switch (ls.kind) {
    case 'lot_for_lot':
      return net;
    case 'fixed': {
      if (!(ls.qty > 0)) throw new RangeError('Fixed lot size must be positive');
      return Math.ceil(roundQty(net / ls.qty)) * ls.qty;
    }
    case 'min_max':
      return Math.max(net, ls.max - pab);
    case 'multiple': {
      if (!(ls.multiple > 0)) throw new RangeError('Lot multiple must be positive');
      const target = Math.max(net, ls.minQty ?? 0);
      return Math.ceil(roundQty(target / ls.multiple)) * ls.multiple;
    }
  }
}

export function runMrp(input: MrpInput): MrpResult {
  const { today } = input;
  parseDateString(today);
  const items = new Map<string, MrpItem>();
  for (const it of input.items) {
    if (items.has(it.code)) throw new RangeError(`Duplicate item ${it.code}`);
    if (!Number.isInteger(it.leadTimeDays) || it.leadTimeDays < 0) {
      throw new RangeError(`Lead time for ${it.code} must be a non-negative whole number of days`);
    }
    items.set(it.code, it);
  }
  const bomOf = new Map<string, MrpBomLine[]>();
  for (const b of input.boms) {
    if (!items.has(b.parent)) throw new RangeError(`BOM parent ${b.parent} is not in items`);
    for (const l of b.lines) if (!items.has(l.child)) throw new RangeError(`BOM child ${l.child} is not in items`);
    bomOf.set(b.parent, [...(bomOf.get(b.parent) ?? []), ...b.lines]);
  }
  const llc = computeLowLevelCodes([...items.keys()], input.boms);

  const exceptions: MrpException[] = [];
  const gross = new Map<string, GrossReq[]>();
  const addGross = (item: string, r: GrossReq): void => {
    gross.set(item, [...(gross.get(item) ?? []), r]);
  };
  for (const d of input.demands) {
    if (!items.has(d.item)) throw new RangeError(`Demand for unknown item ${d.item}`);
    parseDateString(d.dueDate);
    if (d.qty <= 0) continue;
    // ASSUMPTION: past-due demand is planned as due today and flagged as an exception.
    if (d.dueDate < today) {
      exceptions.push({
        code: 'past_due_demand',
        item: d.item,
        date: d.dueDate,
        ref: d.sourceRef,
        message: `Demand ${d.sourceRef} for ${d.item} was due on ${d.dueDate}; planned as due today`,
      });
    }
    addGross(d.item, { date: d.dueDate < today ? today : d.dueDate, qty: roundQty(d.qty), pegs: [d.sourceRef] });
  }

  const receipts = new Map<string, { date: string; qty: number }[]>();
  for (const r of input.scheduledReceipts) {
    if (!items.has(r.item)) throw new RangeError(`Scheduled receipt for unknown item ${r.item}`);
    parseDateString(r.dueDate);
    // ASSUMPTION: an overdue open PO/WO is still expected; it is counted as arriving today and flagged.
    if (r.dueDate < today) {
      exceptions.push({
        code: 'past_due_receipt',
        item: r.item,
        date: r.dueDate,
        ref: r.sourceRef,
        message: `Open order${r.sourceRef ? ` ${r.sourceRef}` : ''} for ${r.item} was due on ${r.dueDate}; expedite it`,
      });
    }
    const date = r.dueDate < today ? today : r.dueDate;
    receipts.set(r.item, [...(receipts.get(r.item) ?? []), { date, qty: roundQty(r.qty) }]);
  }

  const plannedOrders: PlannedOrder[] = [];
  const requirements: ItemRequirement[] = [];
  const shortages: Shortage[] = [];

  const codes = [...items.keys()].sort((a, b) => llc[a] - llc[b] || (a < b ? -1 : a > b ? 1 : 0));
  for (const code of codes) {
    const item = items.get(code)!;
    const reqs = gross.get(code) ?? [];
    const recs = receipts.get(code) ?? [];
    const available = roundQty((input.onHand[code] ?? 0) - (input.reserved[code] ?? 0));
    const threshold =
      item.lotSizing.kind === 'min_max' ? Math.max(item.safetyStock, item.lotSizing.min) : item.safetyStock;

    const dates = [...new Set([today, ...reqs.map((r) => r.date), ...recs.map((r) => r.date)])].sort();
    let pab = available;
    let netTotal = 0;
    let plannedQty = 0;
    let firstShort: string | undefined;
    let anyLate = false;

    for (const date of dates) {
      const inQty = recs.filter((r) => r.date === date).reduce((a, r) => a + r.qty, 0);
      const bucket = reqs.filter((r) => r.date === date);
      const outQty = bucket.reduce((a, r) => a + r.qty, 0);
      pab = roundQty(pab + inQty - outQty);
      if (pab < threshold) {
        const net = roundQty(threshold - pab);
        const qty = roundQty(sizeLot(item.lotSizing, net, pab));
        const startDate = addDays(date, -item.leadTimeDays);
        const pegs = bucket.length > 0 ? [...new Set(bucket.flatMap((r) => r.pegs))] : ['safety_stock'];
        const order: PlannedOrder = { item: code, qty, dueDate: date, startDate, kind: KIND[item.makeOrBuy], peggedTo: pegs };
        plannedOrders.push(order);
        netTotal = roundQty(netTotal + net);
        plannedQty = roundQty(plannedQty + qty);
        pab = roundQty(pab + qty);
        firstShort ??= date;
        if (startDate < today) {
          anyLate = true;
          exceptions.push({
            code: 'late',
            item: code,
            date: startDate,
            message: `Planned ${order.kind.replace('_', ' ')} for ${qty} ${code} due ${date} should have started on ${startDate}`,
          });
        }
        // Explode BOM for made / job-work items onto the order start date.
        // ASSUMPTION: a BOM on a 'buy' item is ignored (bought complete).
        if (item.makeOrBuy !== 'buy') {
          for (const line of bomOf.get(code) ?? []) {
            // ASSUMPTION: scrap % marks up the child quantity (× (1 + s%)), same convention as the cost sheet.
            const childQty = roundQty(qty * line.qtyPer * (1 + line.scrapPercent / 100));
            if (childQty > 0) addGross(line.child, { date: startDate < today ? today : startDate, qty: childQty, pegs });
          }
        }
      }
    }

    const grossTotal = roundQty(reqs.reduce((a, r) => a + r.qty, 0));
    const recTotal = roundQty(recs.reduce((a, r) => a + r.qty, 0));
    requirements.push({
      item: code,
      lowLevelCode: llc[code],
      gross: grossTotal,
      available,
      scheduledReceipts: recTotal,
      safetyStock: item.safetyStock,
      net: netTotal,
      plannedQty,
      projectedEnd: pab,
    });
    if (netTotal > 0 && firstShort) shortages.push({ item: code, qty: netTotal, firstShortDate: firstShort, late: anyLate });
  }

  return { plannedOrders, requirements, shortages, exceptions, lowLevelCodes: llc };
}
