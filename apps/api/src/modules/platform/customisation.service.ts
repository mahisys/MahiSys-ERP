import { Injectable } from '@nestjs/common';
import { Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';

/**
 * Custom fields (SPEC §5): typed values in the `custom` JSONB column, validated against
 * field_definition rows. Formula fields are computed, never stored from input.
 */
@Injectable()
export class CustomisationService {
  async validateCustom(tx: Tx, companyId: string, entityType: string, input: Record<string, unknown> | undefined, existing: Record<string, unknown> = {}) {
    const defs = await tx.field_definition.findMany({ where: { company_id: companyId, entity_type: entityType, active: true } });
    const out: Record<string, unknown> = { ...existing };
    const src = input ?? {};
    for (const k of Object.keys(src)) if (!defs.find((d) => d.key === k)) fail('unknown_field', `Unknown custom field ${k}`, `custom.${k}`);
    for (const d of defs) {
      const v = src[d.key];
      if (d.type === 'formula') continue;
      if (v === undefined) {
        if (d.required && out[d.key] === undefined) fail('required', `${d.label} is required`, `custom.${d.key}`);
        continue;
      }
      if (v === null) { out[d.key] = null; continue; }
      switch (d.type) {
        case 'number': if (typeof v !== 'number' || Number.isNaN(v)) fail('type', `${d.label} must be a number`, `custom.${d.key}`); break;
        case 'checkbox': if (typeof v !== 'boolean') fail('type', `${d.label} must be yes/no`, `custom.${d.key}`); break;
        case 'date': if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail('type', `${d.label} must be a date`, `custom.${d.key}`); break;
        case 'dropdown': {
          const opts = ((d.options as any)?.values ?? []) as string[];
          if (!opts.includes(String(v))) fail('type', `${d.label} must be one of ${opts.join(', ')}`, `custom.${d.key}`);
          break;
        }
        default: if (typeof v !== 'string') fail('type', `${d.label} must be text`, `custom.${d.key}`);
      }
      out[d.key] = v;
    }
    for (const d of defs.filter((x) => x.type === 'formula')) {
      out[d.key] = evalFormula(String((d.options as any)?.expression ?? ''), out);
    }
    return out;
  }
}

/** Tiny safe arithmetic evaluator for formula fields: numbers, field keys, + - * / ( ). */
export function evalFormula(expr: string, scope: Record<string, unknown>): number | null {
  const tokens = expr.match(/\d+(\.\d+)?|[A-Za-z_][\w]*|[-+*/()]/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const primary = (): number => {
    const t = next();
    if (t === '(') { const v = sum(); next(); return v; }
    if (t === '-') return -primary();
    if (t && /^\d/.test(t)) return Number(t);
    if (t && /^[A-Za-z_]/.test(t)) return Number(scope[t] ?? 0);
    throw new Error('bad formula');
  };
  const product = (): number => { let v = primary(); while (peek() === '*' || peek() === '/') { const op = next(); const r = primary(); v = op === '*' ? v * r : v / r; } return v; };
  const sum = (): number => { let v = product(); while (peek() === '+' || peek() === '-') { const op = next(); const r = product(); v = op === '+' ? v + r : v - r; } return v; };
  // Reject anything the tokenizer did not fully understand (e.g. "process.exit()").
  if (tokens.join('') !== expr.replace(/\s+/g, '')) return null;
  try {
    const v = sum();
    if (i !== tokens.length) return null;
    return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : null;
  } catch {
    return null;
  }
}

/** Print templates: {{field}}, {{#each lines}}…{{/each}}, {{#if field}}…{{/if}}. */
export function renderPrint(html: string, data: any): string {
  const get = (o: any, p: string) => p.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
  const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  let out = html.replace(/\{\{#each ([\w.]+)\}\}([\s\S]*?)\{\{\/each\}\}/g, (_m, p, body) => ((get(data, p) as any[]) ?? []).map((row, idx) => renderPrint(body, { ...data, ...row, '@index': idx + 1 })).join(''));
  // Resolve innermost {{#if}} blocks first so nested conditions work; repeat until none remain.
  const innermostIf = /\{\{#if ([\w.@]+)\}\}((?:(?!\{\{#if )[\s\S])*?)\{\{\/if\}\}/g;
  for (let i = 0; i < 20 && innermostIf.test(out); i++) {
    innermostIf.lastIndex = 0;
    out = out.replace(innermostIf, (_m, p, body) => (get(data, p) ? body : ''));
  }
  // {{{field}}} inserts trusted, pre-built HTML (e.g. the QR code SVG); {{field}} is always escaped.
  out = out.replace(/\{\{\{\s*([\w.@]+)\s*\}\}\}/g, (_m, p) => String(get(data, p) ?? ''));
  return out.replace(/\{\{\s*([\w.@]+)\s*\}\}/g, (_m, p) => esc(get(data, p)));
}
