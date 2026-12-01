/** Running actual cost per work order (job costing, SPEC §8.12). */
export type WoCost = { material: string; machine: string; labour: string; jobwork: string; scrap: string; fg: string };
export const ZERO_COST: WoCost = { material: '0', machine: '0', labour: '0', jobwork: '0', scrap: '0', fg: '0' };
export const addCost = (c: any, k: keyof WoCost, v: bigint): WoCost => ({ ...ZERO_COST, ...(c ?? {}), [k]: (BigInt((c ?? {})[k] ?? 0) + v).toString() });
export const wipOf = (c: any): bigint => {
  const x = { ...ZERO_COST, ...(c ?? {}) };
  return BigInt(x.material) + BigInt(x.machine) + BigInt(x.labour) + BigInt(x.jobwork) - BigInt(x.scrap) - BigInt(x.fg);
};

