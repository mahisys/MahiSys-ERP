/**
 * Scheduling-board helpers (SPEC 8.4): double-booking checks, promised date, capacity load.
 * Slots are half-open intervals [start, end): a slot ending at 10:00 does not clash with one
 * starting at 10:00.
 */
import { addDays, toIstDateString } from './dates';

export interface Slot {
  id: string;
  machine: string;
  start: Date;
  end: Date;
}

export interface Overlap {
  machine: string;
  a: string;
  b: string;
  /** Overlapping minutes */
  minutes: number;
}

function overlapMs(x: Slot, y: Slot): number {
  return Math.min(x.end.getTime(), y.end.getTime()) - Math.max(x.start.getTime(), y.start.getTime());
}

/** All pairs of slots on the same machine that overlap in time. */
export function findOverlaps(slots: Slot[]): Overlap[] {
  for (const s of slots) {
    if (s.end.getTime() <= s.start.getTime()) throw new RangeError(`Slot ${s.id} ends before it starts`);
  }
  const byMachine = new Map<string, Slot[]>();
  for (const s of slots) byMachine.set(s.machine, [...(byMachine.get(s.machine) ?? []), s]);
  const out: Overlap[] = [];
  for (const [machine, list] of byMachine) {
    const sorted = [...list].sort((a, b) => a.start.getTime() - b.start.getTime());
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        if (sorted[j].start.getTime() >= sorted[i].end.getTime()) break;
        const ms = overlapMs(sorted[i], sorted[j]);
        if (ms > 0) out.push({ machine, a: sorted[i].id, b: sorted[j].id, minutes: ms / 60_000 });
      }
    }
  }
  return out;
}

/** Can `newSlot` be placed without double-booking its machine? A slot with the same id is ignored (move). */
export function canPlace(slots: Slot[], newSlot: Slot): { ok: boolean; clashes: string[] } {
  if (newSlot.end.getTime() <= newSlot.start.getTime()) throw new RangeError('Slot ends before it starts');
  const clashes = slots
    .filter((s) => s.machine === newSlot.machine && s.id !== newSlot.id && overlapMs(s, newSlot) > 0)
    .map((s) => s.id);
  return { ok: clashes.length === 0, clashes };
}

/**
 * Promised delivery date = IST date of the last operation's end + buffer days.
 * ASSUMPTION: buffer is counted in calendar days (not working days).
 */
export function promisedDate(lastOperationEnd: Date, bufferDays: number): string {
  return addDays(toIstDateString(lastOperationEnd), bufferDays);
}

export interface LoadOperation {
  workCentre: string;
  setupMinutes: number;
  cycleMinutes: number;
  qty: number;
  /** 'YYYY-MM-DD' */
  date: string;
}

export interface CapacityLoadRow {
  workCentre: string;
  date: string;
  loadMinutes: number;
  availableMinutes: number;
  /** load / available × 100, rounded to 1 decimal; Infinity when nothing is available */
  loadPercent: number;
  overloaded: boolean;
}

/** Load per work centre per day from routing times (setup + cycle × qty). Sorted by work centre, date. */
export function capacityLoad(operations: LoadOperation[], available: Record<string, number>): CapacityLoadRow[] {
  const load = new Map<string, number>();
  for (const op of operations) {
    const k = `${op.workCentre}\u0000${op.date}`;
    load.set(k, (load.get(k) ?? 0) + op.setupMinutes + op.cycleMinutes * op.qty);
  }
  const rows: CapacityLoadRow[] = [];
  for (const [k, minutes] of load) {
    const [workCentre, date] = k.split('\u0000');
    const avail = available[workCentre] ?? 0;
    const loadMinutes = Math.round(minutes * 10_000) / 10_000;
    rows.push({
      workCentre,
      date,
      loadMinutes,
      availableMinutes: avail,
      loadPercent: avail > 0 ? Math.round((loadMinutes / avail) * 1000) / 10 : loadMinutes > 0 ? Infinity : 0,
      overloaded: loadMinutes > avail,
    });
  }
  return rows.sort((a, b) => (a.workCentre === b.workCentre ? (a.date < b.date ? -1 : 1) : a.workCentre < b.workCentre ? -1 : 1));
}
