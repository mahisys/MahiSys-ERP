import { describe, expect, it } from 'vitest';
import { codeComplete, loginReducer, normaliseCode, type LoginStep } from '@/lib/loginFlow';

describe('login with two-factor authentication', () => {
  const start: LoginStep = { step: 'credentials' };
  it('goes straight through when the login returns a token', () => {
    expect(loginReducer(start, { type: 'result', result: { token: 't', user: { id: 'u', name: 'A' } } })).toEqual({ step: 'done' });
  });
  it('asks for a code when the login returns a challenge', () => {
    const s = loginReducer(start, { type: 'result', result: { totp_required: true, challenge: 'c1' } });
    expect(s).toEqual({ step: 'totp', challenge: 'c1', recovery: false });
    const r = loginReducer(s, { type: 'toggle_recovery' });
    expect(r).toEqual({ step: 'totp', challenge: 'c1', recovery: true });
    expect(loginReducer(r, { type: 'verified' })).toEqual({ step: 'done' });
    expect(loginReducer(r, { type: 'back' })).toEqual(start);
  });
  it('ignores events that do not apply', () => {
    expect(loginReducer(start, { type: 'toggle_recovery' })).toBe(start);
    expect(loginReducer(start, { type: 'verified' })).toBe(start);
  });
  it('normalises and checks codes', () => {
    expect(normaliseCode('12 34-567', false)).toBe('123456');
    expect(codeComplete('123456', false)).toBe(true);
    expect(codeComplete('12345', false)).toBe(false);
    expect(normaliseCode('abcd-efgh ', true)).toBe('ABCD-EFGH');
    expect(codeComplete('ABCD-EFGH', true)).toBe(false);
    expect(codeComplete('3F9A2-C41B7', true)).toBe(true);
    expect(codeComplete('ABC', true)).toBe(false);
  });
});
