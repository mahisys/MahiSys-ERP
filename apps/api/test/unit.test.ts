import { evaluateConditions, nextReminder, renderTemplate } from '../src/modules/platform/task-engine.service';
import { evalFormula, renderPrint } from '../src/modules/platform/customisation.service';

describe('task engine helpers', () => {
  const due = new Date('2026-12-10T12:00:00Z');
  const created = new Date('2026-12-01T12:00:00Z');
  it('reminder ladder: before due, at due, then repeating while overdue', () => {
    expect(nextReminder(created, due, [1440, 60], 240, created)?.toISOString()).toBe('2026-12-09T12:00:00.000Z');
    expect(nextReminder(created, due, [1440, 60], 240, new Date('2026-12-09T12:00:01Z'))?.toISOString()).toBe('2026-12-10T11:00:00.000Z');
    expect(nextReminder(created, due, [1440, 60], 240, new Date('2026-12-10T11:00:01Z'))?.toISOString()).toBe('2026-12-10T12:00:00.000Z');
    expect(nextReminder(created, due, [1440, 60], 240, new Date('2026-12-10T12:00:01Z'))?.toISOString()).toBe('2026-12-10T16:00:00.000Z');
    expect(nextReminder(created, due, [], 0, new Date('2026-12-10T12:00:01Z'))).toBeNull();
  });
  it('conditions and templates', () => {
    const scope = { payload: { qty: 5, item: { inspection_required: true }, code: 'EN8' } };
    expect(evaluateConditions([{ field: 'payload.item.inspection_required', op: 'truthy' }, { field: 'payload.qty', op: 'gt', value: 3 }], scope)).toBe(true);
    expect(evaluateConditions([{ field: 'payload.code', op: 'in', value: ['X', 'Y'] }], scope)).toBe(false);
    expect(renderTemplate('Inspect {{payload.code}} ({{payload.qty}}){{payload.none}}', scope)).toBe('Inspect EN8 (5)');
  });
  it('formula fields evaluate safely', () => {
    expect(evalFormula('(a + b) * 2 - c / 4', { a: 1, b: 2, c: 8 })).toBe(4);
    expect(evalFormula('process.exit()', {})).toBeNull();
  });
  it('print templates escape HTML and support each/if', () => {
    const html = renderPrint('<b>{{doc}}</b>{{#if irn}}IRN {{irn}}{{/if}}{{#each lines}}[{{@index}}:{{name}}]{{/each}}', { doc: '<x>', irn: 'abc', lines: [{ name: 'A' }, { name: 'B' }] });
    expect(html).toBe('<b>&lt;x&gt;</b>IRN abc[1:A][2:B]');
  });
});

describe('csv parser', () => {
  it('handles quotes, commas and CRLF', async () => {
    const { parseCsv } = await import('../src/modules/imports/import.service');
    expect(parseCsv('a,b\r\n"x, y","he said ""hi"""\n\n1,2')).toEqual([['a', 'b'], ['x, y', 'he said "hi"'], ['1', '2']]);
  });
});

describe('tally export', () => {
  it('writes ledgers and balanced voucher entries with Tally sign convention', async () => {
    const { toTallyXml } = await import('@mahisys/integrations');
    const xml = toTallyXml('Precision & Co', [{ name: 'HDFC Bank', parent: 'Bank Accounts' }], [{ number: 'BP/26-27/00001', date: '2026-12-01', type: 'payment', narration: 'Pay <vendor>', lines: [{ ledger: 'Trade Payables', debitPaise: 12345n, creditPaise: 0n }, { ledger: 'HDFC Bank', debitPaise: 0n, creditPaise: 12345n }] }]);
    expect(xml).toContain('<SVCURRENTCOMPANY>Precision &amp; Co</SVCURRENTCOMPANY>');
    expect(xml).toContain('<DATE>20261201</DATE>');
    expect(xml).toContain('<AMOUNT>-123.45</AMOUNT>');
    expect(xml).toContain('<AMOUNT>123.45</AMOUNT>');
    expect(xml).toContain('Pay &lt;vendor&gt;');
  });
});
