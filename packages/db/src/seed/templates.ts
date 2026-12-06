import { readFileSync } from 'fs';
import { join } from 'path';

/** Default print templates shipped with the product; customers clone and edit them in the UI. */
const read = (name: string) => readFileSync(join(__dirname, 'templates', name), 'utf8');
export const INVOICE_TEMPLATE = read('invoice.html');
