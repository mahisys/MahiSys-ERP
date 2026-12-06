import { describe, expect, it } from 'vitest';
import { formatDocNo, nextNumber, shortFyCode } from '../src';

describe('formatDocNo', () => {
  it('formats with fiscal year', () => {
    expect(formatDocNo({ prefix: 'INV', padding: 5, fiscalYearCode: '2026-27', includeFy: true, separator: '/' }, 127)).toBe('INV/26-27/00127');
  });
  it('formats without fiscal year', () => {
    expect(formatDocNo({ prefix: 'SO', padding: 0, includeFy: false, separator: '-' }, 2284)).toBe('SO-2284');
    expect(formatDocNo({ prefix: 'SO', padding: 3, includeFy: false, separator: '-' }, 2284)).toBe('SO-2284');
    expect(formatDocNo({ prefix: '', padding: 4, includeFy: false, separator: '-' }, 7)).toBe('0007');
  });
  it('validates input', () => {
    expect(() => formatDocNo({ prefix: 'X', padding: 1, includeFy: true, separator: '/' }, 1)).toThrow();
    expect(() => formatDocNo({ prefix: 'X', padding: 1, includeFy: false, separator: '/' }, 0)).toThrow();
    expect(() => shortFyCode('26-27')).toThrow();
    expect(shortFyCode('2099-00')).toBe('99-00');
  });
});

describe('nextNumber', () => {
  it('increments or resets per fiscal year', () => {
    expect(nextNumber(126, 'fiscal_year', '2026-27', '2026-27')).toBe(127);
    expect(nextNumber(9999, 'fiscal_year', '2025-26', '2026-27')).toBe(1);
    expect(nextNumber(0, 'fiscal_year', undefined, '2026-27')).toBe(1);
    expect(nextNumber(2283, 'never', '2025-26', '2026-27')).toBe(2284);
  });
});
