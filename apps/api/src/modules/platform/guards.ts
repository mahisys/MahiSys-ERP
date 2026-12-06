import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { als, can } from '../../common/context';
import { PrismaService } from '../../common/prisma.service';
import { AuthService } from './auth.service';

export const PERM_KEY = 'perm';
export const PUBLIC_KEY = 'public';
export const REALM_KEY = 'realm';

/** Declare the permission an endpoint needs (SPEC §4.3). Enforced server-side by PermissionGuard. */
export const Permission = (resource: string, action: string) => SetMetadata(PERM_KEY, { resource, action });
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Portal endpoints: restrict to customer / vendor realms. */
export const Realm = (...realms: string[]) => SetMetadata(REALM_KEY, realms);

export const CurrentActor = createParamDecorator((_d, _c: ExecutionContext) => als.getStore()?.actor);

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService, private readonly prisma: PrismaService) {}

  /** Resource → table holding company_id / plant_id, for document-level scope checks on :id routes. */
  private static readonly SCOPED: Record<string, string> = {
    work_order: 'work_order', job_card: 'job_card', purchase_order: 'purchase_order', grn: 'grn', indent: 'indent', sales_order: 'sales_order',
    quotation: 'quotation', invoice: 'invoice', jobwork_challan: 'jobwork_challan', breakdown_ticket: 'breakdown_ticket', ncr: 'ncr',
    vendor_bill: 'vendor_bill', enquiry: 'enquiry', gate_entry: 'gate_entry',
  };

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;
    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers['authorization'];
    const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    const token = bearer ?? req.cookies?.sid;
    if (!token) throw new UnauthorizedException({ error: 'unauthenticated', message: 'Sign in first' });
    // CSRF (SPEC §14): a cookie-authenticated write must come from our own origin with a custom header.
    if (!bearer && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const allowed = (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',');
      const origin = req.headers['origin'];
      if (!req.headers['x-requested-with'] || (origin && !allowed.includes(origin))) {
        throw new ForbiddenException({ error: 'csrf', message: 'Request blocked: missing CSRF header or foreign origin' });
      }
    }
    const actor = await this.auth.actorFromToken(token);
    if (!actor) throw new UnauthorizedException({ error: 'unauthenticated', message: 'Session expired' });
    const store = als.getStore();
    if (store) store.actor = actor;
    req.actor = actor;

    const realms = this.reflector.getAllAndOverride<string[]>(REALM_KEY, [context.getHandler(), context.getClass()]) ?? ['staff'];
    if (!realms.includes(actor.realm)) throw new ForbiddenException({ error: 'forbidden', message: 'Not available for your account type' });

    const perm = this.reflector.getAllAndOverride<{ resource: string; action: string }>(PERM_KEY, [context.getHandler(), context.getClass()]);
    if (!perm) return true; // authenticated-only endpoint
    if (!can(actor, perm.resource, perm.action)) {
      throw new ForbiddenException({ error: 'forbidden', message: `You do not have ${perm.action} access to ${perm.resource}` });
    }
    // Document scope (SPEC §2.8): the document must belong to the actor's company and a plant they hold.
    const table = PermissionGuard.SCOPED[perm.resource];
    const id = req.params?.id;
    if (table && id && /^[0-9a-f-]{36}$/i.test(id)) {
      const row = await (this.prisma as any)[table].findUnique({ where: { id }, select: { company_id: true, plant_id: true } });
      if (row) {
        if (row.company_id !== actor.companyId) throw new ForbiddenException({ error: 'forbidden', message: 'Not your company' });
        if (row.plant_id && !actor.roles.some((r) => r.plantId === null || r.plantId === row.plant_id)) {
          throw new ForbiddenException({ error: 'forbidden', message: 'No access to this plant' });
        }
      }
    }
    return true;
  }
}
