/**
 * OEE = availability × performance × quality (SPEC 8.7).
 *  availability = (planned − downtime) / planned
 *  performance  = (ideal cycle × total count) / run time, capped at 1
 *  quality      = good / total
 * Ratios are returned as fractions (0–1), unrounded.
 */
export interface OeeInput {
  plannedMinutes: number;
  downtimeMinutes: number;
  idealCycleMinutes: number;
  totalCount: number;
  goodCount: number;
}

export interface OeeResult {
  availability: number;
  performance: number;
  quality: number;
  oee: number;
  runMinutes: number;
}

export function computeOee(input: OeeInput): OeeResult {
  const { plannedMinutes, downtimeMinutes, idealCycleMinutes, totalCount, goodCount } = input;
  if ([plannedMinutes, downtimeMinutes, idealCycleMinutes, totalCount, goodCount].some((v) => !(v >= 0))) {
    throw new RangeError('OEE inputs must be non-negative numbers');
  }
  if (downtimeMinutes > plannedMinutes) throw new RangeError('Downtime cannot exceed planned time');
  if (goodCount > totalCount) throw new RangeError('Good count cannot exceed total count');
  const runMinutes = plannedMinutes - downtimeMinutes;
  const availability = plannedMinutes > 0 ? runMinutes / plannedMinutes : 0;
  const performance = runMinutes > 0 ? Math.min(1, (idealCycleMinutes * totalCount) / runMinutes) : 0;
  const quality = totalCount > 0 ? goodCount / totalCount : 0;
  return { availability, performance, quality, oee: availability * performance * quality, runMinutes };
}
