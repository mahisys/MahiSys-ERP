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
    // nested conditions and raw (trusted) HTML
    expect(renderPrint('{{#if a}}A{{#if b}}B{{/if}}{{#if c}}C{{/if}}!{{/if}}', { a: 1, b: 1, c: 0 })).toBe('AB!');
    expect(renderPrint('{{#each rows}}{{#if x}}<i>{{x}}</i>{{/if}}{{/each}}', { rows: [{ x: 'p' }, { x: '' }] })).toBe('<i>p</i>');
    expect(renderPrint('{{{svg}}}|{{svg}}', { svg: '<svg/>' })).toBe('<svg/>|&lt;svg/&gt;');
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

describe('vendor reply dates', () => {
  it('reads common Indian date forms; past day-month rolls to next year', async () => {
    const { parseReplyDate } = await import('../src/modules/operations.controllers');
    const now = new Date('2026-12-01T05:00:00Z');
    expect(parseReplyDate('Will send back on 9/12', now)).toBe('2026-12-09');
    expect(parseReplyDate('ready by 09-12-2026', now)).toBe('2026-12-09');
    expect(parseReplyDate('dispatch 12 Dec evening', now)).toBe('2026-12-12');
    expect(parseReplyDate('Jan 5 for sure', now)).toBe('2027-01-05');
    expect(parseReplyDate('2026-12-15', now)).toBe('2026-12-15');
    expect(parseReplyDate('31/02', now)).toBeNull();
    expect(parseReplyDate('ok noted', now)).toBeNull();
  });
});

describe('production config check', () => {
  it('refuses to start in production without secrets, origin or a real GSP', async () => {
    const { checkProductionEnv } = await import('../src/main');
    expect(checkProductionEnv({ NODE_ENV: 'development' })).toEqual([]);
    expect(checkProductionEnv({ NODE_ENV: 'production', DATABASE_URL: 'x' }).length).toBe(4);
    expect(checkProductionEnv({ NODE_ENV: 'production', DATABASE_URL: 'x', SECRETS_KEY: 'k'.repeat(44), WEB_ORIGIN: 'https://erp.example', ALLOW_MOCK_ADAPTERS: 'true' })).toEqual([]);
  });
});

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC test vector and accepts ±1 step', async () => {
    const { base32Encode, totp, verifyTotp, hotp } = await import('../src/common/totp');
    // RFC 6238 Appendix B (SHA-1 secret "12345678901234567890"), T = 59 s → 94287082 (8 digits) → last 6: 287082
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(totp(secret, new Date(59_000))).toBe('287082');
    expect(hotp(Buffer.from('12345678901234567890'), 0)).toBe('755224'); // RFC 4226 vector
    expect(verifyTotp(secret, '287082', new Date(59_000 + 30_000))).toBe(true);
    expect(verifyTotp(secret, '287082', new Date(59_000 + 90_000))).toBe(false);
    expect(verifyTotp(secret, 'abc', new Date())).toBe(false);
  });
});
