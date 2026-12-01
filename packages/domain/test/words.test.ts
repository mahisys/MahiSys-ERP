import { describe, expect, it } from 'vitest';
import { amountInWords, numberInIndianWords } from '../src/words';

describe('amount in words (Indian numbering)', () => {
  it('handles lakh and crore groupings', () => {
    expect(numberInIndianWords(185024n)).toBe('One Lakh Eighty-Five Thousand Twenty-Four');
    expect(numberInIndianWords(48200000n)).toBe('Four Crore Eighty-Two Lakh');
    expect(numberInIndianWords(1000n)).toBe('One Thousand');
    expect(numberInIndianWords(999n)).toBe('Nine Hundred Ninety-Nine');
    expect(numberInIndianWords(0n)).toBe('Zero');
    expect(numberInIndianWords(12345678901n)).toBe('One Thousand Two Hundred Thirty-Four Crore Fifty-Six Lakh Seventy-Eight Thousand Nine Hundred One');
  });
  it('formats rupees and paise for invoices', () => {
    expect(amountInWords(18502400n)).toBe('Rupees One Lakh Eighty-Five Thousand Twenty-Four Only');
    expect(amountInWords(566450n)).toBe('Rupees Five Thousand Six Hundred Sixty-Four and Fifty Paise Only');
    expect(amountInWords(5n)).toBe('Rupees Zero and Five Paise Only');
  });
});
