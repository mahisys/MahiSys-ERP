import { describe, expect, it } from 'vitest';
import { catalogues, t } from '../src';

describe('i18n catalogues', () => {
  const en = Object.keys(catalogues.en).sort();
  it.each(['mr', 'hi'] as const)('%s has exactly the English keys', (loc) => {
    expect(Object.keys(catalogues[loc]).sort()).toEqual(en);
  });
  it.each(['mr', 'hi'] as const)('%s operator strings are in Devanagari', (loc) => {
    for (const k of en.filter((k) => k.startsWith('operator.') && !k.includes('Rev') && !k.includes('reason.setup'))) {
      expect(catalogues[loc][k], k).toMatch(/[ऀ-ॿ]/);
    }
  });
  it('translates with placeholders and falls back to English', () => {
    expect(t('operator.start', 'mr')).toBe('सुरू करा');
    expect(t('operator.saved', 'hi', { good: 5, reject: 1 })).toBe('सहेजा गया: 5 सही, 1 रिजेक्ट।');
    expect(t('missing.key', 'hi')).toBe('missing.key');
  });
});
