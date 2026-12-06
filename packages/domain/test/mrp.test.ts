import { describe, expect, it } from 'vitest';
import { BomCycleError, computeLowLevelCodes, runMrp, type MrpInput, type MrpItem } from '../src';

const TODAY = '2026-12-01';

const items: MrpItem[] = [
  { code: 'FG', leadTimeDays: 2, lotSizing: { kind: 'lot_for_lot' }, safetyStock: 0, makeOrBuy: 'make' },
  { code: 'SA', leadTimeDays: 3, lotSizing: { kind: 'lot_for_lot' }, safetyStock: 0, makeOrBuy: 'make' },
  { code: 'RM', leadTimeDays: 5, lotSizing: { kind: 'lot_for_lot' }, safetyStock: 0, makeOrBuy: 'buy' },
];
// FG = 2 × SA + 1 × RM; SA = 1.5 × RM with 10% scrap. RM appears at levels 1 and 2 → LLC 2.
const boms = [
  { parent: 'FG', lines: [{ child: 'SA', qtyPer: 2, scrapPercent: 0 }, { child: 'RM', qtyPer: 1, scrapPercent: 0 }] },
  { parent: 'SA', lines: [{ child: 'RM', qtyPer: 1.5, scrapPercent: 10 }] },
];

const base = (over: Partial<MrpInput> = {}): MrpInput => ({
  items,
  boms,
  demands: [{ item: 'FG', qty: 100, dueDate: '2026-12-20', sourceRef: 'SO-1' }],
  onHand: {},
  reserved: {},
  scheduledReceipts: [],
  today: TODAY,
  ...over,
});

const ordersFor = (r: ReturnType<typeof runMrp>, item: string) => r.plannedOrders.filter((o) => o.item === item);

describe('low-level codes', () => {
  it('assigns the deepest level', () => {
    expect(computeLowLevelCodes(['FG', 'SA', 'RM'], boms)).toEqual({ FG: 0, SA: 1, RM: 2 });
  });
  it('detects cycles', () => {
    expect(() =>
      computeLowLevelCodes(['A', 'B'], [
        { parent: 'A', lines: [{ child: 'B', qtyPer: 1, scrapPercent: 0 }] },
        { parent: 'B', lines: [{ child: 'A', qtyPer: 1, scrapPercent: 0 }] },
      ]),
    ).toThrow(BomCycleError);
    expect(() => computeLowLevelCodes(['A'], [{ parent: 'A', lines: [{ child: 'A', qtyPer: 1, scrapPercent: 0 }] }])).toThrow(
      /A -> A/,
    );
  });
});

describe('runMrp: multi-level explosion', () => {
  it('explodes with lead-time offsets and scrap, netting RM once', () => {
    const r = runMrp(base());
    expect(ordersFor(r, 'FG')).toEqual([
      { item: 'FG', qty: 100, dueDate: '2026-12-20', startDate: '2026-12-18', kind: 'work_order', peggedTo: ['SO-1'] },
    ]);
    // SA gross 200 placed on FG start date 12-18
    expect(ordersFor(r, 'SA')).toEqual([
      { item: 'SA', qty: 200, dueDate: '2026-12-18', startDate: '2026-12-15', kind: 'work_order', peggedTo: ['SO-1'] },
    ]);
    // RM: 200 × 1.5 × 1.1 = 330 on SA start 12-15; 100 on FG start 12-18
    expect(ordersFor(r, 'RM')).toEqual([
      { item: 'RM', qty: 330, dueDate: '2026-12-15', startDate: '2026-12-10', kind: 'purchase_indent', peggedTo: ['SO-1'] },
      { item: 'RM', qty: 100, dueDate: '2026-12-18', startDate: '2026-12-13', kind: 'purchase_indent', peggedTo: ['SO-1'] },
    ]);
    const rm = r.requirements.find((x) => x.item === 'RM')!;
    expect(rm).toMatchObject({ lowLevelCode: 2, gross: 430, net: 430, plannedQty: 430 });
    expect(r.exceptions).toEqual([]);
    expect(r.shortages.map((s) => s.item).sort()).toEqual(['FG', 'RM', 'SA']);
  });

  it('nets against on hand, reserved and open POs', () => {
    // RM available = 300 − 50 = 250; open PO 100 on 12-16.
    // 12-15: 250 − 330 = −80 → plan 80; 12-16: +100 = 100; 12-18: 100 − 100 = 0 → nothing.
    const r = runMrp(
      base({
        onHand: { RM: 300, FG: 30 },
        reserved: { RM: 50 },
        scheduledReceipts: [{ item: 'RM', qty: 100, dueDate: '2026-12-16', sourceRef: 'PO-9' }],
      }),
    );
    expect(ordersFor(r, 'FG')[0].qty).toBe(70); // 100 − 30 on hand
    expect(ordersFor(r, 'SA')[0].qty).toBe(140);
    // RM: SA 140 × 1.65 = 231 on 12-15; FG 70 on 12-18.
    // 12-15: 250 − 231 = 19; 12-16: 119; 12-18: 119 − 70 = 49 → no orders
    expect(ordersFor(r, 'RM')).toEqual([]);
    const rm = r.requirements.find((x) => x.item === 'RM')!;
    expect(rm).toMatchObject({ gross: 301, available: 250, scheduledReceipts: 100, net: 0, projectedEnd: 49 });
    expect(r.shortages.find((s) => s.item === 'RM')).toBeUndefined();
  });

  it('plans only the shortfall when stock partly covers', () => {
    const r = runMrp(
      base({
        onHand: { RM: 300 },
        reserved: { RM: 50 },
        scheduledReceipts: [{ item: 'RM', qty: 100, dueDate: '2026-12-16' }],
      }),
    );
    expect(ordersFor(r, 'RM')).toEqual([
      { item: 'RM', qty: 80, dueDate: '2026-12-15', startDate: '2026-12-10', kind: 'purchase_indent', peggedTo: ['SO-1'] },
    ]);
    expect(r.shortages.find((s) => s.item === 'RM')).toEqual({ item: 'RM', qty: 80, firstShortDate: '2026-12-15', late: false });
  });

  it('flags late orders when the start date is in the past and clamps child demand to today', () => {
    const r = runMrp(base({ demands: [{ item: 'FG', qty: 10, dueDate: '2026-12-03', sourceRef: 'SO-2' }] }));
    expect(ordersFor(r, 'FG')[0].startDate).toBe('2026-12-01'); // not late
    expect(ordersFor(r, 'SA')[0]).toMatchObject({ dueDate: '2026-12-01', startDate: '2026-11-28' });
    const late = r.exceptions.filter((e) => e.code === 'late').map((e) => e.item);
    expect(late).toEqual(['SA', 'RM']);
    // SA starts in the past, so its RM requirement is placed today
    expect(ordersFor(r, 'RM').every((o) => o.dueDate === '2026-12-01')).toBe(true);
    expect(r.shortages.find((s) => s.item === 'SA')!.late).toBe(true);
  });

  it('plans past-due demand today and reports it', () => {
    const r = runMrp(base({ demands: [{ item: 'RM', qty: 5, dueDate: '2026-11-25', sourceRef: 'SO-OLD' }] }));
    expect(ordersFor(r, 'RM')[0]).toMatchObject({ qty: 5, dueDate: TODAY });
    expect(r.exceptions.map((e) => e.code)).toEqual(['past_due_demand', 'late']);
  });

  it('pegs orders to the demands they serve', () => {
    const r = runMrp(
      base({
        demands: [
          { item: 'FG', qty: 10, dueDate: '2026-12-20', sourceRef: 'SO-A' },
          { item: 'FG', qty: 5, dueDate: '2026-12-20', sourceRef: 'SO-B' },
          { item: 'FG', qty: 7, dueDate: '2026-12-24', sourceRef: 'SO-C' },
        ],
      }),
    );
    expect(ordersFor(r, 'FG').map((o) => [o.qty, o.peggedTo])).toEqual([
      [15, ['SO-A', 'SO-B']],
      [7, ['SO-C']],
    ]);
    expect(ordersFor(r, 'SA').map((o) => o.peggedTo)).toEqual([['SO-A', 'SO-B'], ['SO-C']]);
  });

  it('creates job-work orders and explodes their inputs', () => {
    const r = runMrp({
      items: [
        { code: 'PLATED', leadTimeDays: 4, lotSizing: { kind: 'lot_for_lot' }, safetyStock: 0, makeOrBuy: 'jobwork' },
        { code: 'RAW', leadTimeDays: 0, lotSizing: { kind: 'lot_for_lot' }, safetyStock: 0, makeOrBuy: 'buy' },
      ],
      boms: [{ parent: 'PLATED', lines: [{ child: 'RAW', qtyPer: 1, scrapPercent: 2 }] }],
      demands: [{ item: 'PLATED', qty: 50, dueDate: '2026-12-10', sourceRef: 'WO-1' }],
      onHand: {},
      reserved: {},
      scheduledReceipts: [],
      today: TODAY,
    });
    expect(r.plannedOrders[0]).toMatchObject({ kind: 'jobwork_order', startDate: '2026-12-06' });
    expect(r.plannedOrders[1]).toMatchObject({ item: 'RAW', qty: 51, dueDate: '2026-12-06' });
  });

  it('throws on BOM cycles and unknown items', () => {
    expect(() =>
      runMrp(
        base({
          boms: [...boms, { parent: 'RM', lines: [{ child: 'FG', qtyPer: 1, scrapPercent: 0 }] }],
        }),
      ),
    ).toThrow(BomCycleError);
    expect(() => runMrp(base({ demands: [{ item: 'X', qty: 1, dueDate: TODAY, sourceRef: 's' }] }))).toThrow();
  });
});

describe('runMrp: lot sizing and safety stock', () => {
  const single = (it: Partial<MrpItem>, demands: MrpInput['demands'], onHand = 0) =>
    runMrp({
      items: [{ code: 'P', leadTimeDays: 0, lotSizing: { kind: 'lot_for_lot' }, safetyStock: 0, makeOrBuy: 'buy', ...it }],
      boms: [],
      demands,
      onHand: { P: onHand },
      reserved: {},
      scheduledReceipts: [],
      today: TODAY,
    });
  const d = (qty: number, dueDate: string) => ({ item: 'P', qty, dueDate, sourceRef: `D-${dueDate}` });

  it('lot-for-lot orders exactly the shortfall', () => {
    const r = single({}, [d(12.3456, '2026-12-05')]);
    expect(r.plannedOrders.map((o) => o.qty)).toEqual([12.3456]);
  });

  it('fixed lot orders in multiples of the lot size', () => {
    const r = single({ lotSizing: { kind: 'fixed', qty: 250 } }, [d(100, '2026-12-10'), d(100, '2026-12-12'), d(400, '2026-12-20')]);
    // 12-10: −100 → 250 (pab 150); 12-12: 50; 12-20: −350 → 500 (pab 150)
    expect(r.plannedOrders.map((o) => [o.dueDate, o.qty])).toEqual([
      ['2026-12-10', 250],
      ['2026-12-20', 500],
    ]);
    expect(r.requirements[0].projectedEnd).toBe(150);
  });

  it('min/max orders up to max when below min', () => {
    const r = single({ lotSizing: { kind: 'min_max', min: 50, max: 300 } }, [d(100, '2026-12-10')], 120);
    // 12-10: 120 − 100 = 20 < 50 → order 300 − 20 = 280
    expect(r.plannedOrders.map((o) => o.qty)).toEqual([280]);
    expect(r.requirements[0]).toMatchObject({ net: 30, projectedEnd: 300 });
  });

  it('multiple rounds up to the multiple, respecting minimum quantity', () => {
    const r = single({ lotSizing: { kind: 'multiple', multiple: 12, minQty: 30 } }, [d(5, '2026-12-05'), d(50, '2026-12-08')]);
    // 12-05: need 5 → max(5, 30) = 30 → 36 (pab 31); 12-08: 31 − 50 = −19 → 30 → 36 (pab 17)
    expect(r.plannedOrders.map((o) => o.qty)).toEqual([36, 36]);
    const r2 = single({ lotSizing: { kind: 'multiple', multiple: 10 } }, [d(41, '2026-12-05')]);
    expect(r2.plannedOrders.map((o) => o.qty)).toEqual([50]);
  });

  it('replenishes up to safety stock', () => {
    const r = single({ safetyStock: 20, leadTimeDays: 3 }, [d(30, '2026-12-10')], 10);
    // today: 10 < 20 → order 10 due today (late: start 11-28), pegged to safety stock
    // 12-10: 20 − 30 = −10 → order 30 to restore 20
    expect(r.plannedOrders.map((o) => [o.dueDate, o.qty, o.peggedTo])).toEqual([
      [TODAY, 10, ['safety_stock']],
      ['2026-12-10', 30, ['D-2026-12-10']],
    ]);
    expect(r.exceptions.filter((e) => e.code === 'late')).toHaveLength(1);
    expect(r.requirements[0].projectedEnd).toBe(20);
  });

  it('counts overdue open orders as arriving today', () => {
    const r = runMrp({
      items: [{ code: 'P', leadTimeDays: 0, lotSizing: { kind: 'lot_for_lot' }, safetyStock: 0, makeOrBuy: 'buy' }],
      boms: [],
      demands: [d(10, '2026-12-05')],
      onHand: {},
      reserved: {},
      scheduledReceipts: [{ item: 'P', qty: 10, dueDate: '2026-11-20', sourceRef: 'PO-OLD' }],
      today: TODAY,
    });
    expect(r.plannedOrders).toEqual([]);
    expect(r.exceptions[0]).toMatchObject({ code: 'past_due_receipt', ref: 'PO-OLD' });
  });
});
