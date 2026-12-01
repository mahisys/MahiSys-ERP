import { describe, expect, it } from 'vitest';
import { computeCostSheet, type CostSheetInput } from '../src';

/*
 * Hand-worked example — batch of 500 brackets.
 *
 * Material
 *   Steel  0.85 kg × (1 + 4%) = 0.884 kg × ₹72.50 = ₹64.09/unit; × 500 = ₹32,045.00
 *   Paint  0.02 L  × (1 + 0%) × ₹350.00          = ₹7.00/unit;  × 500 = ₹3,500.00
 *   Material total                                                  = ₹35,545.00
 * Machine and labour (batch minutes = setup + cycle × 500)
 *   CNC-10 : 45 + 2.5 × 500 = 1,295 min
 *            machine 1,295 × ₹900/60 = 1,295 × 15 = ₹19,425.00
 *            labour  1,295 × ₹180/60 = 1,295 × 3  = ₹3,885.00
 *   DRL-20 : 20 + 0.8 × 500 = 420 min; machine 420 × ₹600/60 = ₹4,200.00; no labour rate
 *   Machine total ₹23,625.00; labour total ₹3,885.00
 * Job work: plating ₹4.25 × 500                                    = ₹2,125.00
 * Tooling amortisation (given)                                     = ₹15,000.00
 * Packing ₹1.50 × 500 = ₹750.00; freight ₹2.10 × 500               = ₹1,050.00
 * Overhead 12.5% × (35,545 + 23,625 + 3,885 + 2,125 = ₹65,180.00) = ₹8,147.50
 * Total cost = 65,180 + 15,000 + 750 + 1,050 + 8,147.50           = ₹90,127.50
 * Margin 17.5% × 90,127.50 = 15,772.3125 → half-up                 = ₹15,772.31
 * Total price = 90,127.50 + 15,772.31                              = ₹1,05,899.81
 * Unit price  = 1,05,899.81 / 500 = 211.79962 → half-up            = ₹211.80
 * Margin 17.5% < floor 20% → marginBelowFloor = true
 */
const example: CostSheetInput = {
  quantity: 500,
  materials: [
    { itemCode: 'RM-STEEL', qtyPerUnit: 0.85, ratePaise: 7250n, scrapPercent: 4 },
    { itemCode: 'RM-PAINT', qtyPerUnit: 0.02, ratePaise: 35000n, scrapPercent: 0 },
  ],
  operations: [
    { code: 'CNC-10', setupMinutes: 45, cycleMinutes: 2.5, hourlyRatePaise: 90000n, labourHourlyRatePaise: 18000n },
    { code: 'DRL-20', setupMinutes: 20, cycleMinutes: 0.8, hourlyRatePaise: 60000n },
  ],
  jobWork: [{ process: 'Zinc plating', ratePerUnitPaise: 425n }],
  toolingAmortisationPaise: 1500000n,
  packingPerUnitPaise: 150n,
  freightPerUnitPaise: 210n,
  overheadPercent: 12.5,
  marginPercent: 17.5,
  marginFloorPercent: 20,
};

describe('computeCostSheet', () => {
  it('reproduces the hand-worked example to the paisa', () => {
    const r = computeCostSheet(example);
    expect(r.totals).toEqual({
      material: 3554500n,
      machine: 2362500n,
      labour: 388500n,
      jobWork: 212500n,
      tooling: 1500000n,
      packing: 75000n,
      freight: 105000n,
      overhead: 814750n,
    });
    expect(r.totalCostPaise).toBe(9012750n);
    expect(r.marginPaise).toBe(1577231n);
    expect(r.totalPricePaise).toBe(10589981n);
    expect(r.unitPricePaise).toBe(21180n);
    expect(r.unitCostPaise).toBe(18026n); // 90,127.50 / 500 = 180.255 → 180.26
    expect(r.marginBelowFloor).toBe(true);
  });

  it('reports per-unit lines and details', () => {
    const r = computeCostSheet(example);
    const perUnit = Object.fromEntries(r.lines.map((l) => [l.component, l.perUnitPaise]));
    expect(perUnit).toEqual({
      material: 7109n,
      machine: 4725n,
      labour: 777n,
      job_work: 425n,
      tooling: 3000n,
      packing: 150n,
      freight: 210n,
      overhead: 1630n, // 1629.5 → 1630
    });
    expect(r.details.find((d) => d.ref === 'RM-STEEL')).toMatchObject({ totalPaise: 3204500n, perUnitPaise: 6409n });
    expect(r.details.filter((d) => d.component === 'labour')).toHaveLength(1);
  });

  it('recomputes when a raw-material rate changes', () => {
    const r = computeCostSheet({
      ...example,
      materials: [{ ...example.materials[0], ratePaise: 8000n }, example.materials[1]],
    });
    // Steel 0.884 × 80 × 500 = 35,360.00
    expect(r.totals.material).toBe(3536000n + 350000n);
    expect(r.totalCostPaise).toBeGreaterThan(9012750n);
  });

  it('amortises setup over the batch: smaller batch costs more per unit', () => {
    const small = computeCostSheet({ ...example, quantity: 50 });
    const big = computeCostSheet(example);
    expect(small.unitPricePaise).toBeGreaterThan(big.unitPricePaise);
  });

  it('flags margin floor only when below', () => {
    expect(computeCostSheet({ ...example, marginPercent: 20 }).marginBelowFloor).toBe(false);
    expect(computeCostSheet({ ...example, marginFloorPercent: undefined }).marginBelowFloor).toBe(false);
  });

  it('rejects non-positive quantity', () => {
    expect(() => computeCostSheet({ ...example, quantity: 0 })).toThrow();
  });
});
