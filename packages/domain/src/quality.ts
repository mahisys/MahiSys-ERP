/**
 * Quality inspection helpers (SPEC 8.9).
 */
import { addDays } from './dates';

export interface Spec {
  nominal: number;
  /** Allowed deviation below nominal; sign ignored (−0.05 and 0.05 both mean 0.05 below) */
  lowerTol: number;
  /** Allowed deviation above nominal; sign ignored */
  upperTol: number;
}

export interface ReadingResult {
  result: 'pass' | 'fail';
  lowerLimit: number;
  upperLimit: number;
  deviation: number;
}

const EPS = 1e-9;

/** Pass when lower limit ≤ value ≤ upper limit (limits inclusive). */
export function evaluateReading(value: number, spec: Spec): ReadingResult {
  const lowerLimit = spec.nominal - Math.abs(spec.lowerTol);
  const upperLimit = spec.nominal + Math.abs(spec.upperTol);
  const pass = value >= lowerLimit - EPS && value <= upperLimit + EPS;
  return { result: pass ? 'pass' : 'fail', lowerLimit, upperLimit, deviation: value - spec.nominal };
}

export type InspectionReading =
  | { characteristic: string; value: number; spec: Spec }
  /** Attribute (go / no-go, visual) characteristic */
  | { characteristic: string; ok: boolean };

export interface InspectionResult {
  result: 'pass' | 'fail';
  failed: string[];
}

/** The inspection passes only when every reading passes. An inspection with no readings fails. */
export function evaluateInspection(readings: InspectionReading[]): InspectionResult {
  // ASSUMPTION: an inspection with no readings cannot pass.
  if (readings.length === 0) return { result: 'fail', failed: [] };
  const failed = readings
    .filter((r) => ('ok' in r ? !r.ok : evaluateReading(r.value, r.spec).result === 'fail'))
    .map((r) => r.characteristic);
  return { result: failed.length === 0 ? 'pass' : 'fail', failed: [...new Set(failed)] };
}

export interface DefectRecord {
  item: string;
  characteristic: string;
  /** 'YYYY-MM-DD' */
  date: string;
}

/**
 * Repeat defect: the same item + characteristic failed at least `threshold` times within the last
 * `windowDays` days (today inclusive: dates in (today − windowDays, today]).
 */
export function repeatDefect(
  history: DefectRecord[],
  key: { item: string; characteristic: string },
  threshold: number,
  windowDays: number,
  today: string,
): { count: number; repeat: boolean } {
  const from = addDays(today, -windowDays);
  const count = history.filter(
    (h) => h.item === key.item && h.characteristic === key.characteristic && h.date > from && h.date <= today,
  ).length;
  return { count, repeat: count >= threshold };
}

export interface AqlRow {
  minLot: number;
  maxLot: number;
  sampleSize: number;
  acceptNumber?: number;
  rejectNumber?: number;
}

/** Look up the sampling row for a lot size from an AQL table supplied as data. */
export function aqlSampleSize(lotSize: number, table: AqlRow[]): AqlRow & { inspectAll: boolean } {
  if (!(lotSize > 0)) throw new RangeError('Lot size must be positive');
  const row = table.find((r) => lotSize >= r.minLot && lotSize <= r.maxLot);
  if (!row) throw new RangeError(`No sampling plan row covers lot size ${lotSize}`);
  // If the sample is larger than the lot, inspect the whole lot.
  if (row.sampleSize >= lotSize) return { ...row, sampleSize: lotSize, inspectAll: true };
  return { ...row, inspectAll: false };
}
