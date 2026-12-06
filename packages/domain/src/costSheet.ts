/**
 * Cost sheet (SPEC 8.2).
 *
 * Method — everything is computed for the whole batch first, then divided:
 *  1. Each component's batch total is computed exactly (bigint, scaled quantities and
 *     percentages) and rounded half-up to the paisa ONCE, per material line / per operation.
 *  2. Overhead % applies to (material + machine + labour + job work).
 *  3. Margin % applies to total cost (all components + overhead).
 *  4. ASSUMPTION: per-unit figures = batch total ÷ quantity, half-up to the paisa.
 *     `unitPricePaise` = total price ÷ quantity, half-up. Because each per-unit line is rounded
 *     on its own, per-unit lines may differ from `unitPricePaise` by a few paise in sum.
 */
import { PERCENT_SCALE, percentToScaled, pct, roundHalfUp } from './money';
import { QTY_SCALE_BIG, toQtyUnits } from './quantity';

export interface CostSheetMaterial {
  itemCode: string;
  /** Net quantity per finished unit */
  qtyPerUnit: number;
  /** Rate per unit of the material in paise */
  ratePaise: bigint;
  /** Scrap %: gross quantity = net × (1 + scrap/100) */
  // ASSUMPTION: scrap % is applied as a mark-up on net quantity (net × (1 + s%)), not as a yield loss (net ÷ (1 − s%)).
  scrapPercent: number;
}

export interface CostSheetOperation {
  code: string;
  /** Setup minutes per batch (amortised over the batch quantity) */
  setupMinutes: number;
  /** Cycle minutes per unit */
  cycleMinutes: number;
  /** Work-centre (machine) rate per hour in paise */
  hourlyRatePaise: bigint;
  /** Operator rate per hour in paise; omit when labour is included in the machine rate */
  labourHourlyRatePaise?: bigint;
}

export interface CostSheetJobWork {
  process: string;
  ratePerUnitPaise: bigint;
}

export interface CostSheetInput {
  /** Batch quantity the sheet is costed for (setup and tooling are spread over it) */
  quantity: number;
  materials: CostSheetMaterial[];
  operations: CostSheetOperation[];
  jobWork: CostSheetJobWork[];
  /** Total tooling amortisation charged to this batch */
  toolingAmortisationPaise: bigint;
  packingPerUnitPaise: bigint;
  freightPerUnitPaise: bigint;
  /** On material + machine + labour + job work */
  overheadPercent: number;
  /** On total cost */
  marginPercent: number;
  marginFloorPercent?: number;
}

export type CostComponent =
  | 'material'
  | 'machine'
  | 'labour'
  | 'job_work'
  | 'tooling'
  | 'packing'
  | 'freight'
  | 'overhead';

export interface CostSheetLine {
  component: CostComponent;
  /** itemCode / operation code / process, when the line is a detail line */
  ref?: string;
  totalPaise: bigint;
  perUnitPaise: bigint;
}

export interface CostSheetComponentTotals {
  material: bigint;
  machine: bigint;
  labour: bigint;
  jobWork: bigint;
  tooling: bigint;
  packing: bigint;
  freight: bigint;
  overhead: bigint;
}

export interface CostSheetResult {
  quantity: number;
  /** Detail lines (one per material, operation machine/labour, job-work process) */
  details: CostSheetLine[];
  /** One line per component, totals and per unit */
  lines: CostSheetLine[];
  totals: CostSheetComponentTotals;
  totalCostPaise: bigint;
  marginPaise: bigint;
  totalPricePaise: bigint;
  unitCostPaise: bigint;
  unitMarginPaise: bigint;
  unitPricePaise: bigint;
  marginBelowFloor: boolean;
}

const MINUTES_PER_HOUR = 60n;

export function computeCostSheet(input: CostSheetInput): CostSheetResult {
  const Q = toQtyUnits(input.quantity); // quantity × 10^4
  if (Q <= 0n) throw new RangeError('Cost sheet quantity must be positive');
  const perUnit = (total: bigint): bigint => roundHalfUp(total * QTY_SCALE_BIG, Q);
  const details: CostSheetLine[] = [];

  // Material: Q × qpu × (100% + scrap%) × rate. Scales: Q 1e4, qpu 1e4, percent 1e4 (100% = 1e6).
  let material = 0n;
  for (const m of input.materials) {
    if (m.scrapPercent < 0) throw new RangeError(`Negative scrap % on ${m.itemCode}`);
    const grossFactor = 100n * PERCENT_SCALE + percentToScaled(m.scrapPercent);
    const total = roundHalfUp(
      Q * toQtyUnits(m.qtyPerUnit) * grossFactor * m.ratePaise,
      QTY_SCALE_BIG * QTY_SCALE_BIG * 100n * PERCENT_SCALE,
    );
    material += total;
    details.push({ component: 'material', ref: m.itemCode, totalPaise: total, perUnitPaise: perUnit(total) });
  }

  // Machine and labour: batch minutes = setup + cycle × Q, cost = minutes × hourly rate / 60.
  // ASSUMPTION: labour is charged for setup and cycle time alike (operator attends the setup).
  let machine = 0n;
  let labour = 0n;
  for (const op of input.operations) {
    const minutesUnits = toQtyUnits(op.setupMinutes) * QTY_SCALE_BIG + toQtyUnits(op.cycleMinutes) * Q; // × 1e8
    const denom = QTY_SCALE_BIG * QTY_SCALE_BIG * MINUTES_PER_HOUR;
    const m = roundHalfUp(minutesUnits * op.hourlyRatePaise, denom);
    machine += m;
    details.push({ component: 'machine', ref: op.code, totalPaise: m, perUnitPaise: perUnit(m) });
    if (op.labourHourlyRatePaise !== undefined) {
      const l = roundHalfUp(minutesUnits * op.labourHourlyRatePaise, denom);
      labour += l;
      details.push({ component: 'labour', ref: op.code, totalPaise: l, perUnitPaise: perUnit(l) });
    }
  }

  let jobWork = 0n;
  for (const jw of input.jobWork) {
    const t = roundHalfUp(Q * jw.ratePerUnitPaise, QTY_SCALE_BIG);
    jobWork += t;
    details.push({ component: 'job_work', ref: jw.process, totalPaise: t, perUnitPaise: perUnit(t) });
  }

  const tooling = input.toolingAmortisationPaise;
  const packing = roundHalfUp(Q * input.packingPerUnitPaise, QTY_SCALE_BIG);
  const freight = roundHalfUp(Q * input.freightPerUnitPaise, QTY_SCALE_BIG);
  const overhead = pct(material + machine + labour + jobWork, input.overheadPercent);

  const totals: CostSheetComponentTotals = { material, machine, labour, jobWork, tooling, packing, freight, overhead };
  const totalCostPaise = material + machine + labour + jobWork + tooling + packing + freight + overhead;
  const marginPaise = pct(totalCostPaise, input.marginPercent);
  const totalPricePaise = totalCostPaise + marginPaise;

  const comp: [CostComponent, bigint][] = [
    ['material', material],
    ['machine', machine],
    ['labour', labour],
    ['job_work', jobWork],
    ['tooling', tooling],
    ['packing', packing],
    ['freight', freight],
    ['overhead', overhead],
  ];

  return {
    quantity: input.quantity,
    details,
    lines: comp.map(([component, t]) => ({ component, totalPaise: t, perUnitPaise: perUnit(t) })),
    totals,
    totalCostPaise,
    marginPaise,
    totalPricePaise,
    unitCostPaise: perUnit(totalCostPaise),
    unitMarginPaise: perUnit(marginPaise),
    unitPricePaise: perUnit(totalPricePaise),
    marginBelowFloor:
      input.marginFloorPercent !== undefined && input.marginPercent < input.marginFloorPercent,
  };
}
