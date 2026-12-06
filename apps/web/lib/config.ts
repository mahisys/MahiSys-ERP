/**
 * Fallback top-bar labels, used only until GET /auth/me (company, plants) has loaded or when
 * it does not return them. Optional deployment configuration.
 */
export const COMPANY_NAME = process.env.NEXT_PUBLIC_COMPANY_NAME ?? '';
export const PLANT_NAME = process.env.NEXT_PUBLIC_PLANT_NAME ?? '';
