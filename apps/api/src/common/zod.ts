import { z } from 'zod';

export { z };
export const uuid = z.string().uuid();
export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
/** Paise in JSON travel as strings or integers. */
export const paise = z.union([z.string().regex(/^-?\d+$/), z.number().int()]).transform((v) => BigInt(v));
export const qty = z.coerce.number().nonnegative();
export const parse = <T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> => {
  const v = schema.parse(body);
  return (schema as unknown) === listQuery ? capPage(v) : v;
};

export const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100000).default(50),
  sort: z.string().optional(), // field or -field
  q: z.string().optional(),
  filter: z.string().optional(), // JSON {field: value}
  format: z.enum(['json', 'csv']).default('json'),
});
export type ListQuery = z.infer<typeof listQuery>;
/** JSON pages are capped at 500 rows; CSV exports may take up to 100,000. */
export const capPage = (q: ListQuery): ListQuery => ({ ...q, pageSize: q.format === 'csv' ? q.pageSize : Math.min(q.pageSize, 500) });
