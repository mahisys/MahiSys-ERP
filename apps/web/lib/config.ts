/**
 * Install-level labels for the top bar. One instance per customer (SPEC §3.1), so these are
 * deployment configuration. ASSUMPTION: set via env until the API exposes the company and
 * plant (there is no organisation endpoint yet — see report).
 */
export const COMPANY_NAME = process.env.NEXT_PUBLIC_COMPANY_NAME ?? '';
export const PLANT_NAME = process.env.NEXT_PUBLIC_PLANT_NAME ?? '';
