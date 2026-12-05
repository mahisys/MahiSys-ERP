import { portalLoginProblem } from '@/lib/portalLogins';

const base = { party_id: 'p1', name: 'Norvex stores', email: 'stores@norvex.example', mobile: '', password: 'portal-pass-123' };

describe('portalLoginProblem', () => {
  it('accepts a complete form', () => {
    expect(portalLoginProblem(base)).toBeNull();
    expect(portalLoginProblem({ ...base, email: '', password: '', mobile: '9876500011' })).toBeNull();
  });
  it('explains what is missing in plain words', () => {
    expect(portalLoginProblem({ ...base, party_id: '' })).toMatch(/customer or vendor/);
    expect(portalLoginProblem({ ...base, email: '', mobile: '' })).toMatch(/email or a mobile/);
    expect(portalLoginProblem({ ...base, password: '' })).toMatch(/set a password/);
    expect(portalLoginProblem({ ...base, password: 'short' })).toMatch(/12 characters/);
    expect(portalLoginProblem({ ...base, mobile: '12345' })).toMatch(/10 digits/);
  });
});
