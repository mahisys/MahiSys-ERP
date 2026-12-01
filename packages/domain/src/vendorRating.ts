/**
 * Vendor rating from delivery and quality data (SPEC 8.5).
 */
import { diffDays } from './dates';

export interface VendorRatingInput {
  /** One entry per delivery (GRN) with promised and actual dates 'YYYY-MM-DD' */
  deliveries: { promised: string; received: string }[];
  receivedQty: number;
  rejectedQty: number;
  /** Relative weights, e.g. { delivery: 60, quality: 40 } */
  weights: { delivery: number; quality: number };
  /** Days late still counted as on time (setting). Default 0. */
  graceDays?: number;
}

export interface VendorRating {
  onTimePercent: number;
  /** Rejected parts per million received */
  ppm: number;
  qualityPercent: number;
  /** Weighted score 0–100, 2 decimals */
  score: number;
}

const r2 = (n: number): number => Math.round(n * 100) / 100;

export function computeVendorRating(input: VendorRatingInput): VendorRating {
  const { deliveries, receivedQty, rejectedQty, weights } = input;
  if (rejectedQty < 0 || receivedQty < 0 || rejectedQty > receivedQty) {
    throw new RangeError('Rejected quantity must be between 0 and received quantity');
  }
  const wSum = weights.delivery + weights.quality;
  if (!(wSum > 0) || weights.delivery < 0 || weights.quality < 0) throw new RangeError('Weights must be non-negative with a positive sum');
  const grace = input.graceDays ?? 0;
  // ASSUMPTION: with no deliveries / no received quantity, the vendor scores 100 on that dimension.
  const onTime = deliveries.filter((d) => diffDays(d.promised, d.received) <= grace).length;
  const onTimePercent = deliveries.length > 0 ? (onTime / deliveries.length) * 100 : 100;
  const ppm = receivedQty > 0 ? (rejectedQty / receivedQty) * 1_000_000 : 0;
  const qualityPercent = receivedQty > 0 ? (1 - rejectedQty / receivedQty) * 100 : 100;
  const score = (weights.delivery * onTimePercent + weights.quality * qualityPercent) / wSum;
  return { onTimePercent: r2(onTimePercent), ppm: Math.round(ppm), qualityPercent: r2(qualityPercent), score: r2(score) };
}
