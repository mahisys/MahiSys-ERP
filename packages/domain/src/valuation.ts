/**
 * Inventory valuation: weighted average (default) and FIFO (SPEC 8.6).
 *
 * Quantities are converted to integer quantity units (× 10^4) for exact arithmetic.
 * Issue values are rounded half-up to the paisa; the issue that empties stock (or a
 * FIFO layer) takes exactly the remaining value, so value never drifts from zero.
 */
import { roundHalfUp } from './money';
import { fromQtyUnits, roundQty, toQtyUnits } from './quantity';

export class NegativeStockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NegativeStockError';
  }
}

/** Throw if a quantity (or value) is negative. */
export function assertNonNegative(value: number | bigint, label = 'quantity'): void {
  if (typeof value === 'bigint' ? value < 0n : roundQty(value) < 0) {
    throw new NegativeStockError(`${label} cannot be negative (got ${String(value)})`);
  }
}

// ---------------------------------------------------------------- weighted average

export interface WacState {
  qty: number;
  valuePaise: bigint;
}

export const EMPTY_WAC: WacState = { qty: 0, valuePaise: 0n };

/** Average rate per unit in paise (half-up), for display. */
export function wacRate(state: WacState): bigint {
  const q = toQtyUnits(state.qty);
  if (q === 0n) return 0n;
  return roundHalfUp(state.valuePaise * 10_000n, q);
}

/** Receive `qty` at a total value of `valuePaise`. */
export function applyReceipt(state: WacState, qty: number, valuePaise: bigint): WacState {
  if (!(qty > 0)) throw new RangeError('Receipt quantity must be positive');
  assertNonNegative(valuePaise, 'receipt value');
  return { qty: roundQty(state.qty + qty), valuePaise: state.valuePaise + valuePaise };
}

export interface IssueResult<S> {
  state: S;
  issueValuePaise: bigint;
}

/**
 * Issue `qty` at the current average rate: value = qty × (stock value / stock qty), half-up.
 * Issuing the entire balance takes exactly the remaining value.
 * Negative stock is not supported here (the caller's setting decides whether to allow it upstream).
 */
export function applyIssue(state: WacState, qty: number): IssueResult<WacState> {
  if (!(qty > 0)) throw new RangeError('Issue quantity must be positive');
  const have = toQtyUnits(state.qty);
  const take = toQtyUnits(qty);
  if (take > have) throw new NegativeStockError(`Cannot issue ${qty}; only ${state.qty} in stock`);
  const issueValuePaise = take === have ? state.valuePaise : roundHalfUp(take * state.valuePaise, have);
  return {
    state: { qty: fromQtyUnits(have - take), valuePaise: state.valuePaise - issueValuePaise },
    issueValuePaise,
  };
}

// ---------------------------------------------------------------- FIFO

export interface FifoLayer {
  qty: number;
  valuePaise: bigint;
  /** Optional reference to the receipt (GRN line, batch) that created the layer */
  ref?: string;
}

export interface FifoConsumption {
  ref?: string;
  qty: number;
  valuePaise: bigint;
}

export interface FifoIssueResult {
  layers: FifoLayer[];
  issueValuePaise: bigint;
  consumed: FifoConsumption[];
}

export function fifoQty(layers: FifoLayer[]): number {
  return fromQtyUnits(layers.reduce((a, l) => a + toQtyUnits(l.qty), 0n));
}

export function fifoValue(layers: FifoLayer[]): bigint {
  return layers.reduce((a, l) => a + l.valuePaise, 0n);
}

/** Append a receipt layer (newest last). */
export function fifoReceipt(layers: FifoLayer[], qty: number, valuePaise: bigint, ref?: string): FifoLayer[] {
  if (!(qty > 0)) throw new RangeError('Receipt quantity must be positive');
  assertNonNegative(valuePaise, 'receipt value');
  return [...layers, { qty: roundQty(qty), valuePaise, ref }];
}

/** Issue from the oldest layers first. A partly consumed layer is valued pro rata, half-up. */
export function fifoIssue(layers: FifoLayer[], qty: number): FifoIssueResult {
  if (!(qty > 0)) throw new RangeError('Issue quantity must be positive');
  let left = toQtyUnits(qty);
  const total = layers.reduce((a, l) => a + toQtyUnits(l.qty), 0n);
  if (left > total) throw new NegativeStockError(`Cannot issue ${qty}; only ${fromQtyUnits(total)} in stock`);
  const out: FifoLayer[] = [];
  const consumed: FifoConsumption[] = [];
  let issueValuePaise = 0n;
  for (const layer of layers) {
    const lq = toQtyUnits(layer.qty);
    if (left === 0n) {
      out.push(layer);
      continue;
    }
    if (left >= lq) {
      consumed.push({ ref: layer.ref, qty: layer.qty, valuePaise: layer.valuePaise });
      issueValuePaise += layer.valuePaise;
      left -= lq;
    } else {
      const v = roundHalfUp(left * layer.valuePaise, lq);
      consumed.push({ ref: layer.ref, qty: fromQtyUnits(left), valuePaise: v });
      issueValuePaise += v;
      out.push({ ...layer, qty: fromQtyUnits(lq - left), valuePaise: layer.valuePaise - v });
      left = 0n;
    }
  }
  return { layers: out, issueValuePaise, consumed };
}
