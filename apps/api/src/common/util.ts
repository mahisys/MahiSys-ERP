import { Prisma } from '@mahisys/db';

/** Decimal / string / number -> number (quantities, 4 dp). */
export const num = (v: Prisma.Decimal | number | string | null | undefined): number =>
  v === null || v === undefined ? 0 : Math.round(Number(v.toString()) * 10000) / 10000;

export const dec = (n: number) => new Prisma.Decimal(n.toFixed(4));

/** 'YYYY-MM-DD' -> Date at UTC midnight (Prisma @db.Date). */
export const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

/** Date -> IST calendar date 'YYYY-MM-DD'. */
export const istDate = (t: Date) => new Date(t.getTime() + 330 * 60000).toISOString().slice(0, 10);

export const addDays = (s: string, n: number) => {
  const x = d(s);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

export const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

/** Make BigInt JSON-serialisable as a string (money travels as string paise). */
export function installBigIntJson() {
  (BigInt.prototype as any).toJSON = function () {
    return this.toString();
  };
}
