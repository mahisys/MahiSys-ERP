import { Body, Controller, Get, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { Clock } from '../../common/clock';
import { actor } from '../../common/context';
import { z, parse, listQuery, uuid } from '../../common/zod';
import { AuthService } from './auth.service';
import { Permission, Public } from './guards';
import { TaskEngine, evaluateConditions, renderTemplate } from './task-engine.service';
import { ApprovalService } from './approval.service';
import { renderPrint } from './customisation.service';
import { listArgs, paged } from './list';
import { AuditService } from './audit.service';
import { fail } from '../../common/errors';
import { HrmsSyncService } from './hrms-sync.service';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly prisma: PrismaService) {}

  @Public() @Post('login')
  async login(@Body() body: unknown, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const b = parse(z.object({ login: z.string().min(3), password: z.string().min(1) }), body);
    const r = await this.auth.login(b.login, b.password, req.ip, req.headers['user-agent']);
    if ('token' in r) res.cookie('sid', r.token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' });
    return r;
  }

  /** Second step when the account has two-factor sign-in: the 6-digit code or a recovery code. */
  @Public() @Post('totp/verify')
  async totpVerify(@Body() body: unknown, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const b = parse(z.object({ challenge: z.string().min(10), code: z.string().min(6).max(20) }), body);
    const r = await this.auth.verifyTotpLogin(b.challenge, b.code, req.ip, req.headers['user-agent']);
    res.cookie('sid', r.token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' });
    return r;
  }

  @Post('totp/setup')
  totpSetup() {
    return this.auth.totpSetup(actor().userId);
  }

  @Post('totp/enable')
  totpEnable(@Body() body: unknown) {
    return this.auth.totpEnable(actor().userId, parse(z.object({ code: z.string().regex(/^\d{6}$/) }), body).code);
  }

  @Post('totp/disable')
  totpDisable(@Body() body: unknown) {
    return this.auth.totpDisable(actor().userId, parse(z.object({ code: z.string().min(6).max(40) }), body).code);
  }

  @Public() @Post('otp/request')
  requestOtp(@Body() body: unknown) {
    const b = parse(z.object({ mobile: z.string().min(10) }), body);
    return this.auth.requestOtp(b.mobile);
  }

  @Public() @Post('otp/verify')
  async verifyOtp(@Body() body: unknown, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const b = parse(z.object({ mobile: z.string(), code: z.string().length(6) }), body);
    const r = await this.auth.verifyOtp(b.mobile, b.code, req.ip, req.headers['user-agent']);
    res.cookie('sid', r.token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' });
    return r;
  }

  @Post('logout')
  async logout(@Req() req: any, @Res({ passthrough: true }) res: any) {
    const h: string | undefined = req.headers['authorization'];
    const token = h?.startsWith('Bearer ') ? h.slice(7) : req.cookies?.sid;
    if (token) await this.auth.logout(token);
    res.clearCookie('sid', { path: '/' });
    return { ok: true };
  }

  @Post('password')
  async password(@Body() body: unknown, @Req() req: any) {
    const b = parse(z.object({ current_password: z.string().min(1), new_password: z.string().min(1) }), body);
    const h: string | undefined = req.headers['authorization'];
    const token = h?.startsWith('Bearer ') ? h.slice(7) : req.cookies?.sid;
    await this.auth.changePassword(actor().userId, b.current_password, b.new_password, token);
    return { ok: true };
  }

  @Get('me')
  async me() {
    const a = actor();
    const [company, plants] = await Promise.all([
      this.prisma.company.findUnique({ where: { id: a.companyId }, select: { id: true, name: true, einvoice_applicable: true } }),
      this.prisma.plant.findMany({ where: { company_id: a.companyId }, select: { id: true, code: true, name: true }, orderBy: { code: 'asc' } }),
    ]);
    const allPlants = a.roles.some((r) => r.plantId === null);
    const myPlants = allPlants ? plants : plants.filter((p) => a.roles.some((r) => r.plantId === p.id));
    const totp = (await this.prisma.user.findUnique({ where: { id: a.userId }, select: { totp_enabled: true } }))?.totp_enabled ?? false;
    return { id: a.userId, name: a.name, realm: a.realm, roles: a.roles, company, plants: myPlants, totp_enabled: totp, permissions: [...a.permissions.entries()].map(([k, scope]) => ({ key: k, scope })) };
  }
}

/** Role home screen (SPEC §4.4): overdue, due today, awaiting my approval, raised by me. */
@Controller()
export class TasksController {
  constructor(private readonly prisma: PrismaService, private readonly engine: TaskEngine, private readonly clock: Clock, private readonly approvals: ApprovalService) {}

  @Get('home')
  async home() {
    const a = actor();
    const now = this.clock.now();
    const endOfDay = new Date(new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10) + 'T18:29:59.999Z');
    const mine = { company_id: a.companyId, status: { in: ['open', 'acknowledged'] }, owner_user_id: a.userId };
    const isOwner = a.roles.some((r) => r.role === 'owner');
    const order: any = isOwner ? [{ impact_amount_paise: { sort: 'desc', nulls: 'last' } }, { due_at: 'asc' }] : [{ due_at: 'asc' }];
    const [overdue, dueToday, approvals, raised] = await Promise.all([
      this.prisma.task.findMany({ where: { ...mine, due_at: { lt: now } }, orderBy: order, take: 100 }),
      this.prisma.task.findMany({ where: { ...mine, due_at: { gte: now, lte: endOfDay } }, orderBy: order, take: 100 }),
      this.prisma.task.findMany({ where: { ...mine, type: 'approval' }, orderBy: order, take: 100 }),
      this.prisma.task.findMany({ where: { company_id: a.companyId, created_by: a.userId, status: { in: ['open', 'acknowledged'] } }, orderBy: { due_at: 'asc' }, take: 100 }),
    ]);
    return { overdue, dueToday, awaitingApproval: approvals, raisedByMe: raised, now };
  }

  @Get('tasks')
  async list(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    const a = actor();
    const lq = parse(listQuery, q);
    const args = listArgs(lq, ['status', 'type', 'owner_role', 'owner_user_id', 'priority', 'due_at', 'created_at', 'entity_type', 'entity_id'], ['title']);
    const where = { ...args.where, company_id: a.companyId };
    return paged(lq, () => this.prisma.task.count({ where }), () => this.prisma.task.findMany({ ...args, where }), res);
  }

  @Get('tasks/:id')
  async get(@Param('id') id: string) {
    return this.prisma.task.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { events: { orderBy: { at: 'asc' } } } });
  }

  @Post('tasks')
  async adhoc(@Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ title: z.string().min(3), owner_role: z.string(), plant_id: uuid.nullable().optional(), due_at: z.string().datetime().optional(), entity_type: z.string().optional(), entity_id: z.string().optional() }), body);
    return this.prisma.tx((tx) =>
      this.engine.createTask(tx, {
        companyId: a.companyId, plantId: b.plant_id ?? null, type: 'ad_hoc', title: b.title, ownerRole: b.owner_role,
        entityType: b.entity_type, entityId: b.entity_id, closesOn: [], actions: ['done'], priority: 'normal', at: this.clock.now(),
        createdBy: a.userId, dueAt: b.due_at ? new Date(b.due_at) : undefined,
      }),
    );
  }

  @Post('tasks/:id/:action')
  async action(@Param('id') id: string, @Param('action') action: string, @Body() body: any) {
    const a = actor();
    const t = await this.prisma.task.findFirstOrThrow({ where: { id, company_id: a.companyId } });
    switch (action) {
      case 'acknowledge': return this.engine.acknowledge(id, a.userId);
      case 'reschedule': return this.engine.reschedule(id, a.userId, new Date(body?.due_at), body?.reason);
      case 'reassign': return this.engine.reassign(id, parse(uuid, body?.user_id), body?.note);
      case 'done': return this.engine.completeAdHoc(id, a.userId);
      case 'approve':
      case 'reject': {
        const approvalId = (t.context as any)?.payload?.approval_id;
        if (!approvalId) fail('not_approval', 'This task is not an approval');
        const r = await this.prisma.tx((tx) => this.approvals.decide(tx, a, approvalId, action, body?.note));
        return { result: r };
      }
      default: return fail('bad_action', `Unknown action ${action}`);
    }
  }
}

@Controller('workflows')
export class WorkflowController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get() @Permission('workflow_rule', 'view')
  async list() {
    const rows = await this.prisma.workflow_rule.findMany({ where: { company_id: actor().companyId }, orderBy: [{ key: 'asc' }, { version: 'desc' }] });
    const latest = new Map<string, any>();
    for (const r of rows) if (!latest.has(r.key)) latest.set(r.key, { ...r, versions: rows.filter((x) => x.key === r.key).length });
    return [...latest.values()];
  }

  @Get(':key/history') @Permission('workflow_rule', 'view')
  history(@Param('key') key: string) {
    return this.prisma.workflow_rule.findMany({ where: { company_id: actor().companyId, key }, orderBy: { version: 'desc' } });
  }

  /** Saving creates a new version; changes apply to new events only. */
  @Put(':key') @Permission('workflow_rule', 'edit')
  async save(@Param('key') key: string, @Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ name: z.string(), trigger_event: z.string(), conditions: z.array(z.any()), actions: z.array(z.any()), active: z.boolean().default(true) }), body);
    return this.prisma.tx(async (tx) => {
      const last = await tx.workflow_rule.findFirst({ where: { company_id: a.companyId, key }, orderBy: { version: 'desc' } });
      const row = await tx.workflow_rule.create({ data: { company_id: a.companyId, key, ...b, version: (last?.version ?? 0) + 1, created_by: a.userId } });
      await this.audit.record(tx, 'workflow_rule', row.id, 'create', last, row);
      return row;
    });
  }

  /** "Test on a sample document": dry run showing who would get what, when. */
  @Post(':key/test') @Permission('workflow_rule', 'view')
  async test(@Param('key') key: string, @Body() body: any) {
    const a = actor();
    const rule = await this.prisma.workflow_rule.findFirstOrThrow({ where: { company_id: a.companyId, key }, orderBy: { version: 'desc' } });
    const scope = { event: { type: rule.trigger_event, entity_type: body?.entity_type, entity_id: body?.entity_id }, payload: body?.payload ?? {} };
    const matched = evaluateConditions(rule.conditions as any, scope);
    const steps: any[] = [];
    if (matched) {
      for (const act of rule.actions as any[]) {
        if (act.kind === 'task') {
          const sla = await this.prisma.sla_rule.findFirst({ where: { company_id: a.companyId, task_type: act.task_type } });
          steps.push({ kind: 'task', title: renderTemplate(act.title, scope), owner_role: act.owner_role ?? act.owner_role_path, due_after_minutes: sla?.due_after_minutes ?? 480, calendar: sla?.calendar ?? 'working', reminders_before_due: sla?.reminder_offsets ?? [], escalation: sla?.escalation_steps ?? [], closes_on: act.closes_on });
        } else steps.push({ kind: act.kind, title: renderTemplate(act.title ?? '', scope), roles: act.roles });
      }
    }
    return { matched, steps };
  }
}

@Controller('admin')
export class AdminController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly hrms: HrmsSyncService, private readonly authSvc: AuthService) {}

  /** Pull employees and the roster for a date from MahiSys HRMS (SPEC §8.13). */
  @Post('hrms/sync') @Permission('setting', 'edit')
  hrmsSync(@Body() body: any) {
    return this.hrms.sync(actor().companyId, parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), body).date);
  }

  @Get('users/all') @Permission('user', 'view')
  async allUsers() {
    const rows = await this.prisma.user.findMany({ where: { company_id: actor().companyId }, include: { role_assignments: true }, orderBy: { name: 'asc' } });
    return rows.map((u) => ({ id: u.id, name: u.name, email: u.email, mobile: u.mobile, locale: u.locale, realm: u.realm, party_id: u.party_id, active: u.active, last_login_at: u.last_login_at, totp_enabled: u.totp_enabled, roles: u.role_assignments.map((r) => ({ role_code: r.role_code, plant_id: r.plant_id })) }));
  }

  @Get('roles')
  roles() {
    return this.prisma.role.findMany({ where: { company_id: actor().companyId }, select: { code: true, name: true, head_role: true }, orderBy: { name: 'asc' } });
  }

  /** Create a staff user with roles per plant (system admin). */
  @Post('users') @Permission('user', 'create')
  async createUser(@Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ name: z.string().min(2), email: z.string().email().optional(), mobile: z.string().regex(/^\d{10}$/).optional(), password: z.string().min(12).optional(), locale: z.enum(['en', 'mr', 'hi']).default('en'), roles: z.array(z.object({ role_code: z.string(), plant_id: uuid.nullable().default(null) })).min(1) }), body);
    if (!b.email && !b.mobile) fail('login_required', 'Give an email or a mobile number to sign in with', 'email');
    if (!b.password && !b.mobile) fail('password_required', 'Without a mobile number for OTP, set a password', 'password');
    const known = await this.prisma.role.findMany({ where: { company_id: a.companyId, code: { in: b.roles.map((r) => r.role_code) } } });
    if (known.length !== new Set(b.roles.map((r) => r.role_code)).size) fail('unknown_role', 'Unknown role in the list', 'roles');
    return this.prisma.tx(async (tx) => {
      const u = await tx.user.create({ data: { company_id: a.companyId, name: b.name, email: b.email?.toLowerCase(), mobile: b.mobile, locale: b.locale, password_hash: b.password ? await AuthService.hash(b.password) : null, role_assignments: { create: b.roles.map((r) => ({ company_id: a.companyId, role_code: r.role_code, plant_id: r.plant_id })) } }, include: { role_assignments: true } });
      await this.audit.record(tx, 'user', u.id, 'create', undefined, { name: u.name, email: u.email, mobile: u.mobile, roles: b.roles });
      return { id: u.id, name: u.name, email: u.email, mobile: u.mobile, roles: u.role_assignments.map((r) => ({ role_code: r.role_code, plant_id: r.plant_id })) };
    });
  }

  /**
   * Create a customer or vendor portal login (system admin). The login only sees its own party's
   * records (PortalController checks realm and party_id); it is never a staff user.
   */
  @Post('portal-users') @Permission('user', 'create')
  async createPortalUser(@Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ realm: z.enum(['customer', 'vendor']), party_id: uuid, name: z.string().trim().min(2), email: z.string().email().optional(), mobile: z.string().regex(/^\d{10}$/).optional(), password: z.string().min(12).optional(), locale: z.enum(['en', 'mr', 'hi']).default('en') }), body);
    if (!b.email && !b.mobile) fail('login_required', 'Give an email or a mobile number to sign in with', 'email');
    if (!b.password && !b.mobile) fail('password_required', 'Without a mobile number for OTP, set a password', 'password');
    const party = b.realm === 'customer'
      ? await this.prisma.customer.findFirst({ where: { id: b.party_id, company_id: a.companyId }, select: { id: true, name: true } })
      : await this.prisma.vendor.findFirst({ where: { id: b.party_id, company_id: a.companyId }, select: { id: true, name: true } });
    if (!party) fail('unknown_party', b.realm === 'customer' ? 'Choose one of your customers' : 'Choose one of your vendors', 'party_id');
    const email = b.email?.toLowerCase();
    const taken = await this.prisma.user.findFirst({ where: { OR: [...(email ? [{ email }] : []), ...(b.mobile ? [{ mobile: b.mobile }] : [])] }, select: { email: true } });
    if (taken) fail('login_taken', email && taken.email === email ? 'This email already has a login' : 'This mobile number already has a login', email && taken.email === email ? 'email' : 'mobile');
    // The portal role carries no staff permissions; it only labels the login in the user list.
    const role = await this.prisma.role.findFirst({ where: { company_id: a.companyId, code: b.realm } });
    return this.prisma.tx(async (tx) => {
      const u = await tx.user.create({ data: { company_id: a.companyId, name: b.name, email, mobile: b.mobile, locale: b.locale, realm: b.realm, party_id: party!.id, password_hash: b.password ? await AuthService.hash(b.password) : null, ...(role ? { role_assignments: { create: [{ company_id: a.companyId, role_code: role.code, plant_id: null }] } } : {}) } });
      await this.audit.record(tx, 'user', u.id, 'create', undefined, { name: u.name, email: u.email, mobile: u.mobile, realm: u.realm, party_id: u.party_id });
      return { id: u.id, name: u.name, email: u.email, mobile: u.mobile, realm: u.realm, party_id: u.party_id, party_name: party!.name };
    });
  }

  /** Change roles, deactivate, or reset the password of a user (system admin). */
  @Put('users/:id') @Permission('user', 'edit')
  async updateUser(@Param('id') id: string, @Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ active: z.boolean().optional(), reset_password: z.string().min(12).optional(), roles: z.array(z.object({ role_code: z.string(), plant_id: uuid.nullable().default(null) })).min(1).optional() }), body);
    const old = await this.prisma.user.findFirstOrThrow({ where: { id, company_id: a.companyId }, include: { role_assignments: true } });
    if (id === a.userId && b.active === false) fail('self_deactivate', 'You cannot deactivate yourself');
    await this.prisma.tx(async (tx) => {
      if (b.roles) {
        await tx.role_assignment.deleteMany({ where: { user_id: id } });
        await tx.role_assignment.createMany({ data: b.roles.map((r) => ({ company_id: a.companyId, user_id: id, role_code: r.role_code, plant_id: r.plant_id })) });
      }
      await tx.user.update({ where: { id }, data: { ...(b.active !== undefined ? { active: b.active } : {}), ...(b.reset_password ? { password_hash: await AuthService.hash(b.reset_password) } : {}) } });
      await this.audit.record(tx, 'user', id, 'update', { active: old.active, roles: old.role_assignments.map((r) => r.role_code) }, { active: b.active, roles: b.roles?.map((r) => r.role_code), password_reset: !!b.reset_password });
    });
    if (b.active === false || b.reset_password || b.roles) await this.authSvc.revokeAll(id);
    return { ok: true };
  }

  /** Minimal staff directory for reassigning tasks: name and roles only. */
  @Get('users')
  async users(@Query('role') role?: string) {
    const a = actor();
    const rows = await this.prisma.user.findMany({ where: { company_id: a.companyId, realm: 'staff', active: true, ...(role ? { role_assignments: { some: { role_code: role } } } : {}) }, select: { id: true, name: true, role_assignments: { select: { role_code: true, plant_id: true } } }, orderBy: { name: 'asc' } });
    return rows.map((u) => ({ id: u.id, name: u.name, roles: u.role_assignments.map((r) => r.role_code) }));
  }

  @Get('settings') @Permission('setting', 'view')
  settings() {
    return this.prisma.setting.findMany({ where: { company_id: actor().companyId }, orderBy: [{ key: 'asc' }, { effective_from: 'desc' }] });
  }

  @Post('settings') @Permission('setting', 'edit')
  async addSetting(@Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ key: z.string(), value: z.any(), effective_from: z.string(), note: z.string().optional() }), body);
    return this.prisma.tx(async (tx) => {
      const row = await tx.setting.create({ data: { company_id: a.companyId, key: b.key, value: b.value, effective_from: new Date(b.effective_from), note: b.note } });
      await this.audit.record(tx, 'setting', row.id, 'create', undefined, row);
      return row;
    });
  }

  @Get('fields/:entity') @Permission('field_definition', 'view')
  fields(@Param('entity') entity: string) {
    return this.prisma.field_definition.findMany({ where: { company_id: actor().companyId, entity_type: entity }, orderBy: { sort_order: 'asc' } });
  }

  @Post('fields') @Permission('field_definition', 'create')
  async addField(@Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ entity_type: z.string(), key: z.string().regex(/^[a-z][a-z0-9_]*$/), label: z.string(), type: z.enum(['text', 'number', 'date', 'dropdown', 'lookup', 'checkbox', 'file', 'formula']), options: z.any().optional(), required: z.boolean().default(false), searchable: z.boolean().default(false) }), body);
    return this.prisma.tx(async (tx) => {
      const row = await tx.field_definition.create({ data: { company_id: a.companyId, ...b } });
      await this.audit.record(tx, 'field_definition', row.id, 'create', undefined, row);
      return row;
    });
  }

  @Get('forms/:entity') @Permission('form_layout', 'view')
  form(@Param('entity') entity: string) {
    const a = actor();
    return this.prisma.form_layout.findFirst({ where: { company_id: a.companyId, entity_type: entity, OR: [{ role_code: { in: a.roles.map((r) => r.role) } }, { role_code: null }] }, orderBy: [{ role_code: { sort: 'asc', nulls: 'last' } }, { version: 'desc' }] });
  }

  @Put('forms/:entity') @Permission('form_layout', 'edit')
  async saveForm(@Param('entity') entity: string, @Body() body: any) {
    const a = actor();
    const last = await this.prisma.form_layout.findFirst({ where: { company_id: a.companyId, entity_type: entity, role_code: body?.role_code ?? null }, orderBy: { version: 'desc' } });
    return this.prisma.form_layout.create({ data: { company_id: a.companyId, entity_type: entity, role_code: body?.role_code ?? null, layout: body?.layout ?? {}, version: (last?.version ?? 0) + 1 } });
  }

  @Get('number-series') @Permission('number_series', 'view')
  series() {
    return this.prisma.number_series.findMany({ where: { company_id: actor().companyId }, orderBy: { doc_type: 'asc' } });
  }

  @Get('approval-rules') @Permission('approval_rule', 'view')
  approvalRules() {
    return this.prisma.approval_rule.findMany({ where: { company_id: actor().companyId }, orderBy: [{ doc_type: 'asc' }, { min_paise: 'asc' }] });
  }

  @Get('sla-rules') @Permission('workflow_rule', 'view')
  slaRules() {
    return this.prisma.sla_rule.findMany({ where: { company_id: actor().companyId }, orderBy: { task_type: 'asc' } });
  }

  @Get('audit/:entity/:id') @Permission('audit_log', 'view')
  auditTrail(@Param('entity') entity: string, @Param('id') id: string) {
    return this.prisma.audit_log.findMany({ where: { entity_type: entity, entity_id: id }, orderBy: { at: 'asc' } });
  }

  @Get('views/:entity')
  views(@Param('entity') entity: string) {
    const a = actor();
    return this.prisma.saved_view.findMany({ where: { company_id: a.companyId, entity_type: entity, OR: [{ user_id: a.userId }, { user_id: null }] } });
  }

  @Post('views')
  saveView(@Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ entity_type: z.string(), name: z.string(), config: z.any(), shared: z.boolean().default(false) }), body);
    return this.prisma.saved_view.create({ data: { company_id: a.companyId, user_id: b.shared ? null : a.userId, entity_type: b.entity_type, name: b.name, config: b.config } });
  }

  @Get('notifications') @Permission('notification_log', 'view')
  notifications(@Query('to') to?: string) {
    return this.prisma.notification_log.findMany({ where: { company_id: actor().companyId, ...(to ? { to } : {}) }, orderBy: { created_at: 'desc' }, take: 200 });
  }

  @Post('print/:docType/preview') @Permission('print_template', 'view')
  async preview(@Param('docType') docType: string, @Body() data: any) {
    const t = await this.prisma.print_template.findFirstOrThrow({ where: { company_id: actor().companyId, doc_type: docType, is_default: true } });
    return { html: renderPrint(t.html, data) };
  }
}
