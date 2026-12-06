import type { Tone } from '@mahisys/ui';

/** IRN status as a pill (never colour alone: always a word). */
export function irnTone(s: string): { label: string; tone: Tone } {
  if (s === 'generated') return { label: 'IRN generated', tone: 'g' };
  if (s === 'rejected') return { label: 'Rejected', tone: 'r' };
  if (s === 'cancelled') return { label: 'Cancelled', tone: 'n' };
  if (s === 'not_applicable') return { label: 'Not applicable', tone: 'n' };
  return { label: 'Waiting for IRN', tone: 'a' };
}
