import { Injectable } from '@nestjs/common';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';

/** Effective-dated settings (SPEC §2.6): nothing statutory is hard-coded. */
@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get<T = any>(companyId: string, key: string, on: Date = new Date(), tx?: Tx): Promise<T> {
    const v = await this.find<T>(companyId, key, on, tx);
    if (v === undefined) fail('setting_missing', `Setting ${key} is not configured`);
    return v as T;
  }

  async find<T = any>(companyId: string, key: string, on: Date = new Date(), tx?: Tx): Promise<T | undefined> {
    const db = tx ?? this.prisma;
    const row = await db.setting.findFirst({
      where: { company_id: companyId, key, effective_from: { lte: on }, OR: [{ effective_to: null }, { effective_to: { gte: on } }] },
      orderBy: { effective_from: 'desc' },
    });
    return row ? (row.value as T) : undefined;
  }
}
