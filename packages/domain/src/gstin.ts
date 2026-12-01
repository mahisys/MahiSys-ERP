/**
 * GSTIN, PAN and HSN validation.
 *
 * GSTIN layout (15 chars) for a normal taxpayer:
 *   [0-1]  state code (2 digits)
 *   [2-11] PAN of the holder (AAAAA9999A)
 *   [12]   entity number for the same PAN in the state (1-9, A-Z)
 *   [13]   'Z' by default
 *   [14]   check character (mod-36 checksum over the first 14 chars)
 */

const CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// needs_verification: confirm against the current GSTN state-code list; pass your own list to override.
/** GST state/UT codes accepted by default (01–38, 97 Other Territory, 99 Centre Jurisdiction). */
export const DEFAULT_GST_STATE_CODES: readonly string[] = [
  ...Array.from({ length: 38 }, (_, i) => String(i + 1).padStart(2, '0')),
  '97',
  '99',
];

// ASSUMPTION: only the normal-taxpayer layout is accepted (14th char 'Z'). Special registrations
// (TDS/TCS deductors, NRTP, OIDAR, UN bodies) use other layouts and are rejected by this check.
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/**
 * Official GSTIN check character over the first 14 characters:
 * for each char (left to right) value × factor (1, 2, 1, 2, ...);
 * add quotient and remainder of product / 36; check = (36 − sum mod 36) mod 36.
 */
export function computeGstinChecksum(first14: string): string {
  const s = first14.toUpperCase();
  if (s.length !== 14) throw new RangeError('computeGstinChecksum expects the first 14 characters');
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARSET.indexOf(s[i]);
    if (v < 0) throw new RangeError(`Invalid GSTIN character "${s[i]}"`);
    const product = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARSET[(36 - (sum % 36)) % 36];
}

export interface GstinValidation {
  valid: boolean;
  reason?: string;
  stateCode?: string;
  pan?: string;
}

/** Validate a GSTIN: format, state code and checksum. Input is trimmed and upper-cased. */
export function validateGstin(
  input: string,
  opts: { stateCodes?: readonly string[] } = {},
): GstinValidation {
  const s = (input ?? '').trim().toUpperCase();
  if (s.length === 0) return { valid: false, reason: 'GSTIN is empty' };
  if (s.length !== 15) return { valid: false, reason: `GSTIN must be 15 characters (found ${s.length})` };
  if (!GSTIN_RE.test(s)) {
    return {
      valid: false,
      reason: 'GSTIN format is wrong: expected 2-digit state code, 10-character PAN, entity number, "Z" and a check character',
    };
  }
  const stateCode = s.slice(0, 2);
  const pan = s.slice(2, 12);
  const codes = opts.stateCodes ?? DEFAULT_GST_STATE_CODES;
  if (!codes.includes(stateCode)) return { valid: false, reason: `Unknown state code ${stateCode}`, stateCode, pan };
  const expected = computeGstinChecksum(s.slice(0, 14));
  if (expected !== s[14]) {
    return { valid: false, reason: `GSTIN check character should be ${expected}, found ${s[14]}`, stateCode, pan };
  }
  return { valid: true, stateCode, pan };
}

export interface SimpleValidation {
  valid: boolean;
  reason?: string;
}

/** Validate a PAN (AAAAA9999A). Input is trimmed and upper-cased. */
export function validatePan(input: string): SimpleValidation {
  const s = (input ?? '').trim().toUpperCase();
  if (s.length !== 10) return { valid: false, reason: `PAN must be 10 characters (found ${s.length})` };
  if (!PAN_RE.test(s)) return { valid: false, reason: 'PAN format is wrong: expected 5 letters, 4 digits, 1 letter' };
  return { valid: true };
}

/**
 * Validate an HSN/SAC code. `minLength` comes from settings (the length required
 * depends on turnover and document type). Codes are digits only, at most 8 long.
 * ASSUMPTION: valid lengths are 2, 4, 6 or 8 digits (HSN chapter/heading/sub-heading/tariff item).
 */
export function validateHsn(code: string, minLength: number): SimpleValidation {
  const s = (code ?? '').trim();
  if (s.length === 0) return { valid: false, reason: 'HSN/SAC code is missing' };
  if (!/^\d+$/.test(s)) return { valid: false, reason: 'HSN/SAC code must contain digits only' };
  if (s.length > 8) return { valid: false, reason: 'HSN/SAC code cannot be longer than 8 digits' };
  if (s.length < minLength) return { valid: false, reason: `HSN/SAC code must have at least ${minLength} digits` };
  if (s.length % 2 !== 0) return { valid: false, reason: 'HSN/SAC code must be 2, 4, 6 or 8 digits long' };
  return { valid: true };
}

/** GST state / UT names by state code (as printed on invoices). */
export const GST_STATE_NAMES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
  '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
  '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '96': 'Other country', '97': 'Other territory',
};

export function gstStateName(code: string): string {
  return GST_STATE_NAMES[code] ?? 'State';
}
