import { describe, expect, it } from 'vitest';
import { editorText, groupSettings, parseSettingInput, settingKeys, settingLabel, valueKind, type SettingRow } from '@/lib/settings';

const row = (key: string, value: unknown, from: string, extra: Partial<SettingRow> = {}): SettingRow => ({ id: `${key}@${from}`, key, value, effective_from: `${from}T00:00:00.000Z`, needs_verification: false, created_at: '2026-01-01T00:00:00Z', ...extra });

describe('company settings', () => {
  const rows = [
    row('gst.eway_threshold_paise', '5000000', '2020-04-01', { needs_verification: true }),
    row('gst.eway_threshold_paise', '10000000', '2027-04-01'),
    row('msme.payment_limit_days', { with_agreement_days: 45 }, '2020-04-01'),
    row('msme.payment_limit_days', { with_agreement_days: 30 }, '2018-04-01'),
    row('custom.thing', 1, '2020-01-01'),
  ];
  it('picks the version in force today, with upcoming and earlier versions', () => {
    const k = settingKeys(rows, '2026-12-02');
    const eway = k.find((x) => x.key === 'gst.eway_threshold_paise')!;
    expect(eway.current.value).toBe('5000000');
    expect(eway.upcoming.map((r) => r.value)).toEqual(['10000000']);
    const msme = k.find((x) => x.key === 'msme.payment_limit_days')!;
    expect(msme.current.value).toEqual({ with_agreement_days: 45 });
    expect(msme.history).toHaveLength(1);
  });
  it('groups by prefix in the fixed order, unknown prefixes last', () => {
    expect(groupSettings(rows, '2026-12-02').map((g) => g.prefix)).toEqual(['gst', 'msme', 'custom']);
  });
  it('validates JSON for object settings', () => {
    expect(parseSettingInput('{"qty": 2, "rate": 0.5}', 'object')).toEqual({ ok: true, value: { qty: 2, rate: 0.5 } });
    const bad = parseSettingInput('{"qty": 2,}', 'object');
    expect(bad.ok).toBe(false);
    expect(parseSettingInput('42', 'object').ok).toBe(false);
    expect(parseSettingInput('', 'object').ok).toBe(false);
  });
  it('validates scalars by the kind of the current value', () => {
    expect(parseSettingInput('1,200', 'number')).toEqual({ ok: true, value: 1200 });
    expect(parseSettingInput('twelve', 'number').ok).toBe(false);
    expect(parseSettingInput(' 5000000 ', 'string')).toEqual({ ok: true, value: '5000000' });
    expect(parseSettingInput('maybe', 'boolean').ok).toBe(false);
    expect(valueKind('5000000')).toBe('string');
    expect(valueKind({ a: 1 })).toBe('object');
  });
  it('labels and editor text', () => {
    expect(settingLabel('gst.einvoice_cancel_window_hours')).toBe('Einvoice cancel window hours');
    expect(settingLabel('tds.section.194C')).toBe('Section · 194C');
    expect(editorText({ a: 1 })).toBe('{\n  "a": 1\n}');
  });
});
