/**
 * E-way bill validity and applicability (SPEC 10.4). Limits come from settings.
 */
import { addDays, istEndOfDay, toIstDateString } from './dates';

// needs_verification: km of validity per day for normal cargo.
export const DEFAULT_EWAY_KM_PER_DAY = 200;
// needs_verification: km of validity per day for over-dimensional cargo.
export const DEFAULT_EWAY_ODC_KM_PER_DAY = 20;
// needs_verification: consignment value above which an e-way bill is required (₹50,000), in paise.
export const DEFAULT_EWAY_THRESHOLD_PAISE = 5_000_000n;

export interface EwayValidityInput {
  distanceKm: number;
  generatedAt: Date;
  kmPerDay?: number;
  overDimensional?: { kmPerDay: number };
}

export interface EwayValidity {
  /** Number of validity days: ceil(distance / km per day), at least 1 */
  days: number;
  /** Last valid instant: 23:59:59.999 IST on the last day */
  validUntil: Date;
  /** 'YYYY-MM-DD' of the last valid day (IST) */
  lastValidDate: string;
}

/**
 * Validity is one day per `kmPerDay` km or part thereof (minimum one day).
 * ASSUMPTION: each "day" expires at midnight of the day immediately following, so a bill
 * generated on day D with N days of validity is valid until 23:59:59.999 IST on D + N.
 * Confirm against the current rule before relying on it.
 */
export function ewayBillValidity(input: EwayValidityInput): EwayValidity {
  if (!(input.distanceKm > 0)) throw new RangeError('Distance must be positive');
  const kmPerDay = input.overDimensional?.kmPerDay ?? input.kmPerDay ?? DEFAULT_EWAY_KM_PER_DAY;
  if (!(kmPerDay > 0)) throw new RangeError('kmPerDay must be positive');
  const days = Math.max(1, Math.ceil(input.distanceKm / kmPerDay));
  const lastValidDate = addDays(toIstDateString(input.generatedAt), days);
  return { days, validUntil: istEndOfDay(lastValidDate), lastValidDate };
}

/** An e-way bill is required when the consignment value exceeds the threshold. */
export function ewayBillRequired(valuePaise: bigint, thresholdPaise: bigint): boolean {
  return valuePaise > thresholdPaise;
}
