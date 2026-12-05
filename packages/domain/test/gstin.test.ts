import { describe, expect, it } from 'vitest';
import { computeGstinChecksum, validateGstin, validateHsn, validatePan } from '../src';

describe('computeGstinChecksum', () => {
  it('matches a published example GSTIN', () => {
    // 27AAPFU0939F1ZV is the sample GSTIN widely used in GSTN documentation.
    expect(computeGstinChecksum('27AAPFU0939F1Z')).toBe('V');
  });
  it('rejects wrong length or characters', () => {
    expect(() => computeGstinChecksum('27AAPFU0939F1')).toThrow();
    expect(() => computeGstinChecksum('27AAPFU0939F1#')).toThrow();
  });
});

describe('validateGstin', () => {
  const generated = (first14: string): string => first14 + computeGstinChecksum(first14);

  it('accepts valid GSTINs and returns state and PAN', () => {
    expect(validateGstin('27AAPFU0939F1ZV')).toEqual({ valid: true, stateCode: '27', pan: 'AAPFU0939F' });
    const g = generated('29ABCDE1234F1Z');
    expect(validateGstin(g).valid).toBe(true);
    expect(validateGstin(g).stateCode).toBe('29');
    const g2 = generated('24AAACM1234QAZ'); // entity code A
    expect(validateGstin(g2).valid).toBe(true);
  });
  it('normalises case and whitespace', () => {
    expect(validateGstin(' 27aapfu0939f1zv ').valid).toBe(true);
  });
  it('rejects a wrong check character', () => {
    const r = validateGstin('27AAPFU0939F1ZA');
    expect(r.valid).toBe(false);
    expect(r.reason).toMatch(/check character should be V/);
  });
  it('rejects bad length, format and state code', () => {
    expect(validateGstin('').valid).toBe(false);
    expect(validateGstin('27AAPFU0939F1Z').reason).toMatch(/15 characters/);
    expect(validateGstin('27AAPFU0939F0ZV').reason).toMatch(/format/); // entity number 0
    expect(validateGstin('27AAPF10939F1ZV').reason).toMatch(/format/); // PAN digit in letter slot
    expect(validateGstin('27AAPFU0939F1XV').reason).toMatch(/format/); // 14th char not Z
    const badState = generated('40ABCDE1234F1Z');
    expect(validateGstin(badState).reason).toMatch(/Unknown state code 40/);
    expect(validateGstin(badState, { stateCodes: ['40'] }).valid).toBe(true);
  });
  it('catches a single transposition', () => {
    expect(validateGstin('27AAPFU9039F1ZV').valid).toBe(false);
  });
});

describe('validatePan', () => {
  it('validates PAN format', () => {
    expect(validatePan('AAPFU0939F').valid).toBe(true);
    expect(validatePan('aapfu0939f').valid).toBe(true);
    expect(validatePan('AAPFU0939').valid).toBe(false);
    expect(validatePan('AAPF10939F').valid).toBe(false);
  });
});

describe('validateHsn', () => {
  it('checks digits and minimum length from settings', () => {
    expect(validateHsn('73181500', 6).valid).toBe(true);
    expect(validateHsn('7318', 4).valid).toBe(true);
    expect(validateHsn('7318', 6).reason).toMatch(/at least 6/);
    expect(validateHsn('73A8', 4).valid).toBe(false);
    expect(validateHsn('731815001', 4).valid).toBe(false);
    expect(validateHsn('73181', 4).valid).toBe(false); // odd length
    expect(validateHsn('', 4).valid).toBe(false);
    expect(validateHsn('998898', 6).valid).toBe(true); // SAC
  });
});
