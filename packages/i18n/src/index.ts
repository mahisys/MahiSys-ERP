/**
 * Message catalogues for the shop-floor, stores and gate flows (SPEC §2 rule 10, §14).
 * Keys are flat "area.name" strings; `{name}` placeholders are filled from `vars`.
 */
import en from './locales/en.json';
import mr from './locales/mr.json';
import hi from './locales/hi.json';

export type Locale = 'en' | 'mr' | 'hi';
export type MessageKey = keyof typeof en;

export const LOCALES: { code: Locale; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'mr', label: 'मराठी' },
  { code: 'hi', label: 'हिंदी' },
];

export const catalogues: Record<Locale, Record<string, string>> = { en, mr, hi };

export function isLocale(v: unknown): v is Locale {
  return v === 'en' || v === 'mr' || v === 'hi';
}

/** Translate `key` into `locale`, falling back to English, then to the key itself. */
export function t(key: MessageKey | string, locale: Locale = 'en', vars?: Record<string, string | number>): string {
  const msg = catalogues[locale]?.[key] ?? catalogues.en[key] ?? key;
  return vars ? msg.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : msg;
}

/** Bind a locale once: `const tr = translator('mr'); tr('operator.start')`. */
export const translator = (locale: Locale) => (key: MessageKey | string, vars?: Record<string, string | number>) => t(key, locale, vars);
