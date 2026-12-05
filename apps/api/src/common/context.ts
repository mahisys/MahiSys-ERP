import { AsyncLocalStorage } from 'async_hooks';
import { ForbiddenException } from '@nestjs/common';

export interface RoleGrant {
  role: string;
  plantId: string | null;
  warehouseId: string | null;
}

export interface Actor {
  userId: string;
  companyId: string;
  name: string;
  realm: 'staff' | 'customer' | 'vendor';
  partyId: string | null;
  roles: RoleGrant[];
  /** "resource:action" -> scope */
  permissions: Map<string, string>;
}

export interface RequestCtx {
  requestId: string;
  ip?: string;
  device?: string;
  actor?: Actor;
}

export const als = new AsyncLocalStorage<RequestCtx>();

export function ctx(): RequestCtx {
  return als.getStore() ?? { requestId: 'system' };
}

export function actor(): Actor {
  const a = ctx().actor;
  if (!a) throw new ForbiddenException('Not signed in');
  return a;
}

export function actorId(): string | null {
  return ctx().actor?.userId ?? null;
}

/** Run a block as a system actor (workers, seeds). */
export function runAsSystem<T>(companyId: string, fn: () => Promise<T>, userId = '00000000-0000-0000-0000-000000000000'): Promise<T> {
  const perms = new Map<string, string>([['*:*', 'company']]);
  return als.run(
    { requestId: 'system', actor: { userId, companyId, name: 'System', realm: 'staff', partyId: null, roles: [{ role: 'system_admin', plantId: null, warehouseId: null }], permissions: perms } },
    fn,
  );
}

/** Server-side scope check (SPEC §2.8): does the actor hold `resource:action` for this plant? */
export function can(a: Actor, resource: string, action: string): string | null {
  return (
    a.permissions.get(`${resource}:${action}`) ??
    a.permissions.get(`${resource}:*`) ??
    a.permissions.get(`*:${action}`) ??
    a.permissions.get('*:*') ??
    null
  );
}

export function assertPlantScope(a: Actor, plantId: string | null | undefined) {
  if (!plantId) return;
  const ok = a.roles.some((r) => r.plantId === null || r.plantId === plantId);
  if (!ok) throw new ForbiddenException('No access to this plant');
}
