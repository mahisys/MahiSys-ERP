import { Body, Controller, Get, Param, Post, Put, Query, Res } from '@nestjs/common';
import { validateGstin, validateHsn } from '@mahisys/domain';
import { PrismaService } from '../../common/prisma.service';
import { actor, can } from '../../common/context';
import { z, parse, listQuery, uuid, paise } from '../../common/zod';
import { fail } from '../../common/errors';
import { dec } from '../../common/util';
import { AuditService } from '../platform/audit.service';
import { CustomisationService } from '../platform/customisation.service';
import { listArgs, paged } from '../platform/list';
import { ForbiddenException } from '@nestjs/common';
import { EventBus } from '../platform/events.service';

/** Generic master CRUD, configured per entity (SPEC §7 masters, §5 lists, §4.3 field permissions). */
interface MasterCfg {
  model: string;
  schema: z.ZodTypeAny;
  sortable: string[];
  search: string[];
  /** Sensitive fields hidden unless the actor has `<resource>:view_cost` (field-level permission). */
  sensitive?: string[];
  validate?: (b: any) => void;
  /** The table has no `custom` JSON column (no custom fields on this master). */
  noCustom?: boolean;
}

const gstinCheck = (field: string) => (b: any) => {
  if (b[field]) {
    const r = validateGstin(b[field]);
    if (!r.valid) fail('invalid_gstin', `GSTIN is not valid: ${r.reason}`, field);
  }
};

const CFG: Record<string, MasterCfg> = {
  item: {
    model: 'item',
    schema: z.object({
      code: z.string().min(1), name: z.string().min(1),
      type: z.enum(['raw', 'bought_out', 'semi_finished', 'finished', 'consumable', 'tool', 'service']),
      category_id: uuid.nullable().optional(), uom: z.string(), hsn: z.string().optional(), gst_percent: z.coerce.number().optional(),
      valuation_method: z.enum(['weighted_average', 'fifo']).optional(), inspection_required: z.boolean().optional(),
      reorder_level: z.coerce.number().optional(), min_qty: z.coerce.number().optional(), max_qty: z.coerce.number().optional(),
      safety_stock: z.coerce.number().optional(), lead_time_days: z.coerce.number().int().optional(), lot_sizing: z.any().optional(),
      make_or_buy: z.enum(['make', 'buy', 'jobwork']).optional(), production_mode: z.string().optional(),
      tracking: z.enum(['none', 'lot', 'serial', 'heat']).optional(), shelf_life_days: z.coerce.number().int().optional(),
      standard_cost_paise: paise.optional(), rejection_limit_percent: z.coerce.number().optional(), custom: z.record(z.any()).optional(),
    }),
    sortable: ['code', 'name', 'type', 'created_at', 'make_or_buy', 'category_id', 'active'],
    search: ['code', 'name'],
    sensitive: ['standard_cost_paise', 'last_purchase_rate_paise'],
    validate: (b) => {
      if (b.hsn && !validateHsn(b.hsn, 4).valid) fail('invalid_hsn', 'HSN must be 4, 6 or 8 digits', 'hsn');
    },
  },
  customer: {
    model: 'customer',
    schema: z.object({
      code: z.string(), name: z.string(), gstin: z.string().optional(), state_code: z.string().length(2), billing_address: z.string().optional(),
      shipping_address: z.string().optional(), pincode: z.string().optional(), credit_limit_paise: paise.optional(), credit_days: z.coerce.number().int().optional(),
      margin_floor_percent: z.coerce.number().optional(), whatsapp: z.string().optional(), email: z.string().email().optional(), custom: z.record(z.any()).optional(),
    }),
    sortable: ['code', 'name', 'state_code', 'created_at'],
    search: ['code', 'name', 'gstin'],
    sensitive: ['credit_limit_paise', 'margin_floor_percent'],
    validate: gstinCheck('gstin'),
  },
  vendor: {
    model: 'vendor',
    schema: z.object({
      code: z.string(), name: z.string(), gstin: z.string().optional(), state_code: z.string().length(2), address: z.string().optional(),
      msme_category: z.enum(['micro', 'small', 'medium']).nullable().optional(), udyam_no: z.string().optional(), has_written_payment_agreement: z.boolean().optional(),
      agreed_credit_days: z.coerce.number().int().optional(), tds_section: z.string().optional(), pan: z.string().optional(), whatsapp: z.string().optional(),
      email: z.string().email().optional(), custom: z.record(z.any()).optional(),
    }),
    sortable: ['code', 'name', 'msme_category', 'rating_score', 'created_at'],
    search: ['code', 'name', 'gstin'],
    validate: gstinCheck('gstin'),
  },
  work_centre: {
    model: 'work_centre',
    schema: z.object({ code: z.string(), name: z.string(), plant_id: uuid, hourly_rate_paise: paise.optional(), labour_rate_paise: paise.optional(), is_outside: z.boolean().optional(), available_minutes_per_day: z.coerce.number().int().optional() }),
    sortable: ['code', 'name'],
    search: ['code', 'name'],
    sensitive: ['hourly_rate_paise', 'labour_rate_paise'],
  },
  machine: {
    model: 'machine',
    schema: z.object({ code: z.string(), name: z.string(), plant_id: uuid, work_centre_id: uuid, parent_id: uuid.nullable().optional() }),
    sortable: ['code', 'name', 'status'],
    search: ['code', 'name'],
  },
  transporter: { model: 'transporter', schema: z.object({ code: z.string(), name: z.string(), gstin: z.string().optional(), whatsapp: z.string().optional() }), sortable: ['code', 'name'], search: ['code', 'name'], noCustom: true },
  tool: {
    model: 'tool',
    schema: z.object({ code: z.string(), name: z.string(), kind: z.enum(['tool', 'die', 'mould', 'fixture', 'gauge']), life_limit: z.coerce.number().int().positive(), life_unit: z.enum(['strokes', 'shots', 'pieces']), warn_percent: z.coerce.number().int().optional() }),
    sortable: ['code', 'name', 'used_life'],
    search: ['code', 'name'],
    noCustom: true,
  },
  warehouse: {
    model: 'warehouse',
    schema: z.object({ code: z.string(), name: z.string(), plant_id: uuid, kind: z.enum(['stores', 'wip', 'fg', 'qc_hold', 'rejected', 'at_vendor', 'customer_owned']), party_id: uuid.nullable().optional(), is_valued: z.boolean().optional() }),
    sortable: ['code', 'name', 'kind'],
    search: ['code', 'name'],
  },
  instrument: { model: 'instrument', schema: z.object({ code: z.string(), name: z.string(), calibration_due: z.string() }), sortable: ['code', 'calibration_due'], search: ['code', 'name'], noCustom: true },
};

const toData = (b: any) => {
  const out: any = { ...b };
  for (const k of ['reorder_level', 'min_qty', 'max_qty', 'safety_stock']) if (out[k] !== undefined) out[k] = dec(out[k]);
  if (out.calibration_due) out.calibration_due = new Date(out.calibration_due);
  return out;
};

@Controller('masters')
export class MastersController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly custom: CustomisationService, private readonly bus: EventBus) {}

  private cfg(entity: string) {
    const c = CFG[entity];
    if (!c) throw new ForbiddenException({ error: 'unknown_entity', message: `Unknown master ${entity}` });
    return c;
  }

  private check(entity: string, action: string) {
    if (!can(actor(), entity, action)) throw new ForbiddenException({ error: 'forbidden', message: `You do not have ${action} access to ${entity}` });
  }

  private mask(entity: string, rows: any[]) {
    const c = this.cfg(entity);
    if (!c.sensitive?.length || can(actor(), entity, 'view_cost')) return rows;
    return rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !c.sensitive!.includes(k))));
  }

  @Get(':entity')
  async list(@Param('entity') entity: string, @Query() q: unknown, @Res({ passthrough: true }) res: any) {
    this.check(entity, 'view');
    const c = this.cfg(entity);
    const lq = parse(listQuery, q);
    const args = listArgs(lq, c.sortable, c.search);
    const where = { ...args.where, company_id: actor().companyId };
    const m = (this.prisma as any)[c.model];
    const r = await paged(lq, () => m.count({ where }), async () => this.mask(entity, await m.findMany({ ...args, where })), res);
    return r;
  }

  @Get(':entity/:id')
  async get(@Param('entity') entity: string, @Param('id') id: string) {
    this.check(entity, 'view');
    const row = await (this.prisma as any)[this.cfg(entity).model].findFirstOrThrow({ where: { id, company_id: actor().companyId } });
    return this.mask(entity, [row])[0];
  }

  @Post(':entity')
  async create(@Param('entity') entity: string, @Body() body: unknown) {
    this.check(entity, 'create');
    const c = this.cfg(entity);
    const b = parse(c.schema, body);
    c.validate?.(b);
    const a = actor();
    return this.prisma.tx(async (tx) => {
      const customVals = c.noCustom ? undefined : await this.custom.validateCustom(tx, a.companyId, entity, b.custom);
      const row = await (tx as any)[c.model].create({ data: { ...toData(b), ...(c.noCustom ? {} : { custom: customVals }), company_id: a.companyId } });
      await this.audit.record(tx, entity, row.id, 'create', undefined, row);
      await this.bus.emit(tx, { type: `${entity}.created`, companyId: a.companyId, entityType: entity, entityId: row.id, payload: { code: row.code } });
      return row;
    });
  }

  @Put(':entity/:id')
  async update(@Param('entity') entity: string, @Param('id') id: string, @Body() body: unknown) {
    this.check(entity, 'edit');
    const c = this.cfg(entity);
    const b = parse((c.schema as any).partial(), body);
    c.validate?.(b);
    const a = actor();
    return this.prisma.tx(async (tx) => {
      const m = (tx as any)[c.model];
      const old = await m.findFirstOrThrow({ where: { id, company_id: a.companyId } });
      const customVals = b.custom ? await this.custom.validateCustom(tx, a.companyId, entity, b.custom, old.custom) : old.custom;
      const row = await m.update({ where: { id }, data: { ...toData(b), custom: customVals } });
      await this.audit.record(tx, entity, id, 'update', old, row);
      return row;
    });
  }
}
