/** Sign-in steps: credentials, then (for admins with two-factor on) an authenticator code. */
import { isTotpChallenge, type LoginResult } from './api';

export type LoginStep = { step: 'credentials' } | { step: 'totp'; challenge: string; recovery: boolean } | { step: 'done' };

export type LoginEvent = { type: 'result'; result: LoginResult } | { type: 'toggle_recovery' } | { type: 'back' } | { type: 'verified' };

export function loginReducer(s: LoginStep, e: LoginEvent): LoginStep {
  switch (e.type) {
    case 'result':
      return isTotpChallenge(e.result) ? { step: 'totp', challenge: e.result.challenge, recovery: false } : { step: 'done' };
    case 'toggle_recovery':
      return s.step === 'totp' ? { ...s, recovery: !s.recovery } : s;
    case 'back':
      return { step: 'credentials' };
    case 'verified':
      return s.step === 'totp' ? { step: 'done' } : s;
  }
}

/** Authenticator codes are 6 digits; recovery codes are letters, digits and dashes. */
export function normaliseCode(input: string, recovery: boolean): string {
  return recovery ? input.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24) : input.replace(/\D/g, '').slice(0, 6);
}

export function codeComplete(code: string, recovery: boolean): boolean {
  return recovery ? code.replace(/-/g, '').length >= 10 : /^\d{6}$/.test(code);
}
