import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { als, can } from '../../common/context';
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
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;
    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers['authorization'];
    const token = header?.startsWith('Bearer ') ? header.slice(7) : req.cookies?.sid;
    if (!token) throw new UnauthorizedException({ error: 'unauthenticated', message: 'Sign in first' });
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
    return true;
  }
}
