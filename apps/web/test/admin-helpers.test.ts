import { describe, expect, it } from 'vitest';
import { costVariance, hasStandardBreakdown } from '@/lib/costing';
import { drawingMime, nextRevision } from '@/lib/drawings';
import { newUserProblem } from '@/lib/users';

describe('standard vs actual job cost', () => {
  it('computes variance and percent by element, with totals', () => {
    const v = costVariance({ material: '100000', machine: '50000', labour: '20000', jobwork: '0', overhead: '10000' }, { material: '110000', machine: '45000', labour: '20000', jobwork: '5000', scrap: '2000' });
    const by = Object.fromEntries(v.rows.map((r) => [r.key, r]));
    expect(v.rows.map((r) => r.key)).toEqual(['material', 'machine', 'labour', 'jobwork', 'overhead']);
    expect(by.material.variance).toBe(10000n);
    expect(by.material.percent).toBe(10);
    expect(by.machine.percent).toBe(-10);
    expect(by.jobwork.percent).toBeNull();
    expect(by.overhead.actual).toBe(0n);
    expect(v.total.standard).toBe(180000n);
    expect(v.total.actual).toBe(180000n);
    expect(v.total.variance).toBe(0n);
    expect(v.total.percent).toBe(0);
  });
  it('treats an empty standard breakdown as absent', () => {
    expect(hasStandardBreakdown({})).toBe(false);
    expect(hasStandardBreakdown(null)).toBe(false);
    expect(hasStandardBreakdown({ material: '0' })).toBe(true);
  });
});

describe('drawing revisions', () => {
  it('maps allowed file types', () => {
    expect(drawingMime('BRK-102 rev C.PDF')).toBe('application/pdf');
    expect(drawingMime('part.dxf')).toBe('application/dxf');
    expect(drawingMime('scan.png')).toBe('image/png');
    expect(drawingMime('model.step')).toBeNull();
  });
  it('suggests the next revision', () => {
    expect(nextRevision([])).toBe('A');
    expect(nextRevision(['A', 'C', 'B'])).toBe('D');
    expect(nextRevision(['Z'])).toBe('AA');
    expect(nextRevision(['AZ', 'B'])).toBe('BA');
    expect(nextRevision(['1', '2'])).toBe('3');
  });
});

describe('new user form', () => {
  const ok = { name: 'Sunita Patil', email: '', mobile: '9876543210', password: '', locale: 'mr', roles: [{ role_code: 'operator', plant_id: 'p1' }] };
  it('accepts an OTP-only shop-floor user', () => expect(newUserProblem(ok)).toBeNull());
  it('needs a password without a mobile', () => expect(newUserProblem({ ...ok, mobile: '', email: 's@x.in' })).toMatch(/password/));
  it('enforces 12-character passwords', () => expect(newUserProblem({ ...ok, password: 'short' })).toMatch(/12/));
  it('needs a role on every row', () => expect(newUserProblem({ ...ok, roles: [...ok.roles, { role_code: '', plant_id: null }] })).toMatch(/role/));
});
