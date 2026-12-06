import { Injectable } from '@nestjs/common';
import { Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { fiscalYearOf, formatDocNo } from '@mahisys/domain';

/**
 * Number series per doc type / plant / FY (SPEC §5). Row-locked inside the caller's
 * transaction, so numbers are gap-free for tax documents: if the transaction rolls back,
 * the increment rolls back with it.
 */
@Injectable()
export class NumberSeriesService {
  async next(tx: Tx, companyId: string, docType: string, plantId: string | null, docDate: Date): Promise<string> {
    const rows: any[] = await tx.$queryRaw`
      SELECT * FROM number_series
       WHERE company_id = ${companyId}::uuid AND doc_type = ${docType}
         AND (plant_id = ${plantId}::uuid OR plant_id IS NULL)
       ORDER BY plant_id NULLS LAST LIMIT 1 FOR UPDATE`;
    const s = rows[0];
    if (!s) fail('number_series_missing', `No number series configured for ${docType}`);
    const fy = fiscalYearOf(docDate).code;
    let value = s.current_value as number;
    if (s.reset_rule === 'fiscal_year' && s.current_fy !== fy) value = 0;
    value += 1;
    await tx.number_series.update({ where: { id: s.id }, data: { current_value: value, current_fy: fy } });
    return formatDocNo({ prefix: s.prefix, padding: s.padding, separator: s.separator, includeFy: s.include_fy, fiscalYearCode: fy }, value);
  }
}
