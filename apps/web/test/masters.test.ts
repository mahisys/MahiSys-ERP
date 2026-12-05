import { describe, expect, it } from 'vitest';
import { ENTITIES, bomBody, bomProblems, csvDataRows, entityDef, fromGstin, lineKindFor, paiseToRupeesText, routingBody, routingProblems, toBody, toFormValues, validateForm } from '@/lib/masters';

const item = entityDef('item')!;
const customer = entityDef('customer')!;

describe('master forms', () => {
  it('has a config for every entity the masters API supports', () => {
    expect(ENTITIES.map((e) => e.key).sort()).toEqual(['customer', 'instrument', 'item', 'machine', 'tool', 'transporter', 'vendor', 'warehouse', 'work_centre']);
  });

  it('builds a create body with numbers, paise strings and no empty fields', () => {
    const v = { ...toFormValues(item, null), code: 'FA-100', name: 'Flange 100', hsn: '7307', standard_cost_paise: '1250.5', lead_time_days: '7' };
    expect(validateForm(item, v)).toEqual({});
    const b = toBody(item, v);
    expect(b).toMatchObject({ code: 'FA-100', name: 'Flange 100', type: 'finished', uom: 'NOS', gst_percent: 18, make_or_buy: 'make', standard_cost_paise: '125050', lead_time_days: 7, inspection_required: false });
    expect(b).not.toHaveProperty('min_qty');
  });

  it('sends only changed fields on edit and never hidden cost fields', () => {
    const row = { id: 'x', code: 'C1', name: 'Acme', gstin: null, state_code: '27', credit_days: 30, credit_limit_paise: '5000000', email: 'a@b.in' };
    const init = toFormValues(customer, row);
    expect(init.credit_limit_paise).toBe('50000');
    const b = toBody(customer, { ...init, name: 'Acme Pumps', credit_limit_paise: '1' }, init, ['credit_limit_paise']);
    expect(b).toEqual({ name: 'Acme Pumps' });
  });

  it('checks GSTIN, HSN and required fields in plain words', () => {
    const v = { ...toFormValues(customer, null), code: 'C9', name: '', gstin: '27ABCDE1234' };
    const e = validateForm(customer, v);
    expect(e.name).toMatch(/needed/);
    expect(e.gstin).toMatch(/GSTIN is not valid/);
    expect(validateForm(item, { ...toFormValues(item, null), code: 'a', name: 'b', hsn: '123' }).hsn).toMatch(/4, 6 or 8/);
  });

  it('fills state and PAN from a valid GSTIN', () => {
    expect(fromGstin('27AAPFU0939F1ZV')).toEqual({ state_code: '27', pan: 'AAPFU0939F' });
    expect(fromGstin('nope')).toEqual({});
  });

  it('converts paise for inputs', () => {
    expect(paiseToRupeesText('125050')).toBe('1250.5');
    expect(paiseToRupeesText('125005')).toBe('1250.05');
    expect(paiseToRupeesText(null)).toBe('');
  });

  it('counts CSV data rows', () => {
    expect(csvDataRows('a,b\r\n1,2\r\n,\r\n3,4\n')).toBe(2);
  });
});

describe('BOM and routing forms', () => {
  it('validates and builds a BOM', () => {
    expect(bomProblems('P', [{ child_item_id: 'P', qty: '0', uom: 'NOS', scrap_percent: '', line_kind: 'made' }])).toEqual(['Line 1: an item cannot contain itself.', 'Line 1: quantity must be more than 0.']);
    expect(bomBody('P', [{ child_item_id: 'C', qty: '6.2', uom: 'KGS', scrap_percent: '5', line_kind: 'bought' }])).toEqual({ item_id: 'P', lines: [{ child_item_id: 'C', qty: 6.2, uom: 'KGS', scrap_percent: 5, line_kind: 'bought' }] });
    expect(lineKindFor('make')).toBe('made');
    expect(lineKindFor('buy')).toBe('bought');
  });

  it('validates and builds a routing with an outside operation', () => {
    const ops = [
      { seq: '20', name: 'Plating', work_centre_id: 'W2', setup_minutes: '', cycle_minutes: '', is_outside: true, jobwork_vendor_id: 'V', rate: '12.5', is_inspection_point: false },
      { seq: '10', name: 'Turning', work_centre_id: 'W1', setup_minutes: '30', cycle_minutes: '4.5', is_outside: false, jobwork_vendor_id: '', rate: '', is_inspection_point: true },
    ];
    expect(routingProblems(ops)).toEqual([]);
    const b = routingBody('P', ops);
    expect(b.operations.map((o) => o.seq)).toEqual([10, 20]);
    expect(b.operations[1]).toMatchObject({ is_outside: true, jobwork_vendor_id: 'V', jobwork_rate_paise: '1250' });
    expect(b.operations[0]).not.toHaveProperty('jobwork_vendor_id');
    expect(routingProblems([{ ...ops[0], jobwork_vendor_id: '' }])).toContain('Operation 1: choose the job-work vendor.');
  });
});
