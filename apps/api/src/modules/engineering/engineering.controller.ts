import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { actor } from '../../common/context';
import { z, parse, uuid, dateStr, paise } from '../../common/zod';
import { d } from '../../common/util';
import { Permission } from '../platform/guards';
import { EngineeringService } from './engineering.service';

@Controller('engineering')
export class EngineeringController {
  constructor(private readonly prisma: PrismaService, private readonly eng: EngineeringService) {}

  @Post('boms') @Permission('bom', 'create')
  createBom(@Body() body: unknown) {
    const b = parse(z.object({ item_id: uuid, kind: z.enum(['bom', 'formula']).default('bom'), yield_percent: z.coerce.number().default(100), lines: z.array(z.object({ child_item_id: uuid, qty: z.coerce.number().positive(), uom: z.string(), scrap_percent: z.coerce.number().min(0).default(0), line_kind: z.enum(['made', 'bought', 'jobwork', 'phantom', 'by_product']).default('made'), operation_seq: z.number().int().optional(), alternates: z.array(uuid).optional() })).min(1) }), body);
    return this.prisma.tx((tx) => this.eng.createBom(tx, actor().companyId, b.item_id, b.lines, b.kind, b.yield_percent));
  }

  @Post('boms/:id/release') @Permission('bom', 'approve')
  release(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.eng.releaseBom(tx, id));
  }

  @Get('items/:id') @Permission('item', 'view')
  async item(@Param('id') id: string) {
    const c = actor().companyId;
    const item = await this.prisma.item.findFirstOrThrow({ where: { id, company_id: c } });
    const [boms, routing, drawing, whereUsed, tree] = await Promise.all([
      this.prisma.bom.findMany({ where: { item_id: id }, include: { lines: true }, orderBy: { revision: 'desc' } }),
      this.prisma.routing.findFirst({ where: { item_id: id, status: 'released' }, include: { operations: { orderBy: { seq: 'asc' } } } }),
      this.prisma.drawing.findFirst({ where: { item_id: id }, include: { revisions: { orderBy: { created_at: 'desc' } } } }),
      this.eng.whereUsed(id),
      this.eng.explode(id, 1),
    ]);
    return { item, boms, routing, drawing, whereUsed, tree };
  }

  @Post('routings') @Permission('routing', 'create')
  routing(@Body() body: unknown) {
    const b = parse(z.object({ item_id: uuid, operations: z.array(z.object({ seq: z.number().int(), name: z.string(), work_centre_id: uuid, setup_minutes: z.coerce.number().default(0), cycle_minutes: z.coerce.number().default(0), is_outside: z.boolean().default(false), jobwork_vendor_id: uuid.optional(), jobwork_rate_paise: paise.optional(), is_inspection_point: z.boolean().default(false) })).min(1) }), body);
    return this.prisma.tx((tx) => this.eng.createRouting(tx, actor().companyId, b.item_id, b.operations));
  }

  @Post('drawings') @Permission('drawing', 'create')
  drawing(@Body() body: unknown) {
    const b = parse(z.object({ item_id: uuid, number: z.string(), title: z.string(), revision: z.string().default('A'), file_id: uuid.optional() }), body);
    return this.prisma.drawing.create({ data: { company_id: actor().companyId, item_id: b.item_id, number: b.number, title: b.title, revisions: { create: [{ revision: b.revision, file_id: b.file_id }] } }, include: { revisions: true } });
  }

  @Post('drawings/:id/revisions') @Permission('drawing', 'create')
  revision(@Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ revision: z.string(), file_id: uuid.optional() }), body);
    return this.prisma.drawing_revision.create({ data: { drawing_id: id, revision: b.revision, file_id: b.file_id } });
  }

  @Post('drawing-revisions/:id/release') @Permission('drawing', 'approve')
  releaseRev(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.eng.releaseDrawingRevision(tx, id));
  }

  @Get('ecns') @Permission('ecn', 'view')
  ecns() {
    return this.prisma.ecn.findMany({ where: { company_id: actor().companyId }, orderBy: { created_at: 'desc' } });
  }

  @Post('ecns') @Permission('ecn', 'create')
  ecn(@Body() body: unknown) {
    const b = parse(z.object({ item_id: uuid, description: z.string(), to_revision: z.string(), wip_decision: z.enum(['use_up', 'rework', 'scrap']).default('use_up'), doc_date: dateStr }), body);
    return this.prisma.tx((tx) => this.eng.createEcn(tx, actor().companyId, { ...b, doc_date: d(b.doc_date) }));
  }
}
