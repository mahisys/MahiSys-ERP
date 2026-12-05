import { describe, expect, it } from 'vitest';
import { formatMoney, formatLakh, formatQty, formatDate, toPaise, daysBetween } from '@mahisys/ui';

describe('money formatting (paise strings, never floats)', () => {
  it('uses Indian lakh/crore grouping', () => {
    expect(formatMoney('153400000')).toBe('₹15,34,000');
    expect(formatMoney('123456789', { decimals: 2 })).toBe('₹12,34,567.89');
    expect(formatMoney('1300000000', { plain: true })).toBe('1,30,00,000');
  });
  it('compacts to L and Cr', () => {
    expect(formatMoney('48200000000', { compact: true })).toBe('₹48.2 Cr');
    expect(formatMoney('184000000', { compact: true })).toBe('₹18.4 L');
    expect(formatMoney('4820000000', { compact: true })).toBe('₹4.82 Cr');
  });
  it('keeps precision beyond Number.MAX_SAFE_INTEGER', () => {
    expect(formatMoney('900719925474099312', { decimals: 2 })).toBe('₹9,00,71,99,25,47,40,993.12');
  });
  it('handles signs, blanks and bad input', () => {
    expect(formatMoney('780000', { signed: true })).toBe('+₹7,800');
    expect(formatMoney('-780000')).toBe('-₹7,800');
    expect(formatMoney(null)).toBe('—');
    expect(toPaise('12.5')).toBeNull();
    expect(toPaise('42')).toBe(42n);
  });
  it('shows lakh figures for accounts screens', () => {
    expect(formatLakh('18440000000')).toBe('1,844.0');
    expect(formatLakh('920000', 2)).toBe('0.09');
    expect(formatLakh('-525000000')).toBe('-52.5');
  });
});

describe('quantity and date formatting', () => {
  it('groups quantities and normalises units', () => {
    expect(formatQty('1240.0000', 'KGS')).toBe('1,240 kg');
    expect(formatQty(6.51, 'NOS')).toBe('6.51 nos');
  });
  it('formats dates as DD Mon YYYY in IST', () => {
    // 20:00 UTC on 30 Nov is 01:30 IST on 1 Dec
    expect(formatDate('2026-11-30T20:00:00.000Z')).toBe('01 Dec 2026');
    expect(daysBetween('2026-11-23T00:00:00.000Z', '2026-12-01T06:00:00.000Z')).toBe(8);
  });
});
