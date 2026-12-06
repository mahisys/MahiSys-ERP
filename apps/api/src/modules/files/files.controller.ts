import { Body, Controller, Get, Inject, Param, Post, Query, Res } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { signFileToken, StorageAdapter, verifyFileToken } from '@mahisys/integrations';
import { PrismaService } from '../../common/prisma.service';
import { actor } from '../../common/context';
import { z, parse, uuid } from '../../common/zod';
import { fail } from '../../common/errors';
import { Clock } from '../../common/clock';
import { Public } from '../platform/guards';
import { AuditService } from '../platform/audit.service';

export const STORAGE = 'STORAGE';

const ALLOWED = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/dxf', 'image/vnd.dwg'];
const MAX_BYTES = 15 * 1024 * 1024;

export const fileSecret = () => {
  const s = process.env.SECRETS_KEY;
  if (!s && process.env.NODE_ENV === 'production') throw new Error('SECRETS_KEY must be set in production');
  return s || 'dev-only-secret-change-me';
};

/**
 * Files (SPEC §3.2, §14 signed URLs): upload as base64 JSON (drawings, POD, photos, certificates),
 * attach to any document, download via a short-lived signed link.
 */
@Controller('files')
export class FilesController {
  constructor(private readonly prisma: PrismaService, @Inject(STORAGE) private readonly storage: StorageAdapter, private readonly clock: Clock, private readonly audit: AuditService) {}

  @Post()
  async upload(@Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ name: z.string().min(1).max(200), mime: z.string(), data_base64: z.string().min(1), entity_type: z.string().optional(), entity_id: uuid.optional() }), body);
    if (!ALLOWED.includes(b.mime)) fail('file_type', `Files of type ${b.mime} are not allowed`, 'mime');
    const buf = Buffer.from(b.data_base64, 'base64');
    if (buf.length > MAX_BYTES) fail('file_size', 'File is larger than 15 MB', 'data_base64');
    const id = randomUUID();
    const key = `${a.companyId}/${id.slice(0, 2)}/${id}`;
    await this.storage.put(key, buf, b.mime);
    return this.prisma.tx(async (tx) => {
      const row = await tx.file.create({ data: { id, company_id: a.companyId, entity_type: b.entity_type, entity_id: b.entity_id, name: b.name.replace(/[^\w.\- ]/g, '_'), mime: b.mime, size: buf.length, storage_key: key, created_by: a.userId } });
      await this.audit.record(tx, 'file', id, 'create', undefined, { name: row.name, entity_type: row.entity_type, entity_id: row.entity_id, size: row.size });
      return row;
    });
  }

  @Get()
  list(@Query('entity_type') entityType: string, @Query('entity_id') entityId: string) {
    return this.prisma.file.findMany({ where: { company_id: actor().companyId, entity_type: entityType, entity_id: entityId }, orderBy: { created_at: 'desc' } });
  }

  /** A signed link valid for 10 minutes. */
  @Get(':id/url')
  async url(@Param('id') id: string) {
    const f = await this.prisma.file.findFirstOrThrow({ where: { id, company_id: actor().companyId } });
    const exp = new Date(this.clock.now().getTime() + 10 * 60000);
    return { url: `/files/download?token=${signFileToken(f.id, exp, fileSecret())}`, expires_at: exp };
  }

  @Public() @Get('download')
  async download(@Query('token') token: string, @Res() res: any) {
    const id = token ? verifyFileToken(token, fileSecret(), this.clock.now()) : null;
    if (!id) return res.status(403).json({ error: 'forbidden', message: 'Link expired or invalid' });
    const f = await this.prisma.file.findUniqueOrThrow({ where: { id } });
    const data = await this.storage.get(f.storage_key);
    res.setHeader('content-type', f.mime);
    res.setHeader('content-disposition', `attachment; filename="${f.name}"`);
    res.setHeader('x-content-type-options', 'nosniff');
    res.send(data);
  }
}
