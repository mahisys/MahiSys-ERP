/**
 * TDS computation by section (SPEC 8.12). Every rate and threshold comes from settings.
 */
import { pct, roundHalfUp } from './money';

export interface TdsInput {
  amountPaise: bigint;
  sectionRatePercent: number;
  /** Single-payment threshold: TDS applies when this payment exceeds it */
  thresholdSinglePaise?: bigint;
  /** Aggregate threshold for the financial year: TDS applies when the running total exceeds it */
  thresholdAggregatePaise?: bigint;
  /** Amount already paid/credited to the party this financial year (before this payment) */
  aggregateSoFarPaise: bigint;
  panAvailable: boolean;
  /** Rate applied when PAN is not available (setting; the higher of this and the section rate is used) */
  noPanRatePercent: number;
  /**
   * When the aggregate threshold is crossed by this payment, also deduct on the earlier
   * amounts (aggregateSoFar) that were below threshold. Default false.
   */
  catchUpOnAggregate?: boolean;
  /** Round TDS to the nearest rupee (half-up). Default false (paise, half-up). */
  roundToRupee?: boolean;
}

export interface TdsResult {
  applicable: boolean;
  ratePercent: number;
  basePaise: bigint;
  tdsPaise: bigint;
  reason: string;
}

export function computeTds(input: TdsInput): TdsResult {
  const { amountPaise, thresholdSinglePaise: single, thresholdAggregatePaise: agg, aggregateSoFarPaise } = input;
  if (amountPaise < 0n) throw new RangeError('Amount cannot be negative');
  const ratePercent = input.panAvailable
    ? input.sectionRatePercent
    : Math.max(input.sectionRatePercent, input.noPanRatePercent);

  const overSingle = single !== undefined && amountPaise > single;
  const newAggregate = aggregateSoFarPaise + amountPaise;
  const overAgg = agg !== undefined && newAggregate > agg;
  // ASSUMPTION: with both thresholds set, TDS applies when EITHER is exceeded (194C pattern);
  // with neither set, TDS always applies.
  const applicable = (single === undefined && agg === undefined) || overSingle || overAgg;
  if (!applicable) {
    return { applicable: false, ratePercent, basePaise: 0n, tdsPaise: 0n, reason: 'Below threshold' };
  }
  const firstCrossing = overAgg && agg !== undefined && aggregateSoFarPaise <= agg && !overSingle;
  const basePaise = input.catchUpOnAggregate && firstCrossing ? newAggregate : amountPaise;
  let tdsPaise = pct(basePaise, ratePercent);
  if (input.roundToRupee) tdsPaise = roundHalfUp(tdsPaise, 100n) * 100n;
  const reason = overSingle
    ? 'Single payment above threshold'
    : overAgg
      ? 'Aggregate for the year above threshold'
      : 'No threshold for this section';
  return { applicable: true, ratePercent, basePaise, tdsPaise, reason: input.panAvailable ? reason : `${reason}; PAN not available` };
}
