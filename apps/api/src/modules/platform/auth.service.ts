import { Injectable, UnauthorizedException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { randomBytes, createHash, createHmac, randomInt, timingSafeEqual } from 'crypto';
import { newTotpSecret, otpauthUrl, verifyTotp } from '../../common/totp';
import { decryptSecret, encryptSecret } from '../../common/secrets';
import { Inject } from '@nestjs/common';
import type { MessagingAdapter } from '@mahisys/integrations';
import { MESSAGING_ADAPTERS } from './notification.service';
import { PrismaService } from '../../common/prisma.service';
import { Actor } from '../../common/context';
import { Clock } from '../../common/clock';
import { fail } from '../../common/errors';
import { AuditService } from './audit.service';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Auth (SPEC §3.2, §14): email/mobile + password (argon2), OTP for shop-floor roles,
 * opaque session ids stored hashed in the `session` table.
 */
@Injectable()
export class AuthService {
  private readonly attempts = new Map<string, { n: number; until: number }>();
  /** Last OTP issued per mobile — exposed only to the mock SMS adapter in tests. */
  readonly lastOtp = new Map<string, string>();

  constructor(private readonly prisma: PrismaService, private readonly clock: Clock, private readonly audit: AuditService, @Inject(MESSAGING_ADAPTERS) private readonly messaging: Record<string, MessagingAdapter>) {}

  static hash(pw: string) {
    return argon2.hash(pw, { type: argon2.argon2id });
  }

  private rateLimit(key: string) {
    const a = this.attempts.get(key);
    if (a && a.n >= 5 && a.until > Date.now()) fail('rate_limited', 'Too many attempts. Try again in a few minutes.');
  }
  private bump(key: string) {
    const a = this.attempts.get(key) ?? { n: 0, until: 0 };
    this.attempts.set(key, { n: a.n + 1, until: Date.now() + 5 * 60000 });
  }

  async login(login: string, password: string, ip?: string, device?: string) {
    this.rateLimit(login);
    const user = await this.prisma.user.findFirst({ where: { OR: [{ email: login.toLowerCase() }, { mobile: login }], active: true } });
    if (!user?.password_hash || !(await argon2.verify(user.password_hash, password))) {
      this.bump(login);
      throw new UnauthorizedException({ error: 'bad_credentials', message: 'Wrong login or password' });
    }
    this.attempts.delete(login);
    if (user.totp_enabled) return { totp_required: true as const, challenge: this.signChallenge(user.id) };
    return this.createSession(user.id, ip, device);
  }

  // ── Two-factor (TOTP) for admins (SPEC §3.2) ──
  private challengeKey() {
    return createHash('sha256').update(`totp-challenge:${process.env.SECRETS_KEY || 'dev-only-secret-change-me'}`).digest();
  }

  /** Short-lived (5 min) signed proof that the password step passed. */
  signChallenge(userId: string) {
    const body = Buffer.from(JSON.stringify({ u: userId, e: Date.now() + 5 * 60000 })).toString('base64url');
    return `${body}.${createHmac('sha256', this.challengeKey()).update(body).digest('base64url')}`;
  }

  private readChallenge(challenge: string): string {
    const [body, mac] = challenge.split('.');
    const want = createHmac('sha256', this.challengeKey()).update(body ?? '').digest('base64url');
    if (!body || !mac || mac.length !== want.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(want))) throw new UnauthorizedException({ error: 'bad_challenge', message: 'Sign in again' });
    const { u, e } = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (Date.now() > e) throw new UnauthorizedException({ error: 'challenge_expired', message: 'Took too long; sign in again' });
    return u;
  }

  async verifyTotpLogin(challenge: string, code: string, ip?: string, device?: string) {
    const userId = this.readChallenge(challenge);
    this.rateLimit(`totp:${userId}`);
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!u.active || !u.totp_enabled || !u.totp_secret) throw new UnauthorizedException({ error: 'bad_challenge', message: 'Sign in again' });
    const clean = code.replace(/[\s-]/g, '');
    let ok = verifyTotp(decryptSecret(u.totp_secret), clean, this.clock.now());
    if (!ok && clean.length >= 10) {
      const h = sha(clean.toLowerCase());
      if (u.totp_recovery.includes(h)) {
        ok = true;
        await this.prisma.user.update({ where: { id: u.id }, data: { totp_recovery: u.totp_recovery.filter((x) => x !== h) } });
      }
    }
    if (!ok) {
      this.bump(`totp:${userId}`);
      throw new UnauthorizedException({ error: 'bad_code', message: 'Wrong code' });
    }
    this.attempts.delete(`totp:${userId}`);
    return this.createSession(u.id, ip, device);
  }

  async totpSetup(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (u.totp_enabled) fail('totp_enabled', 'Two-factor sign-in is already on; turn it off first to reset it');
    const secret = newTotpSecret();
    await this.prisma.user.update({ where: { id: userId }, data: { totp_secret: encryptSecret(secret) } });
    return { secret, otpauth_url: otpauthUrl(secret, u.email ?? u.mobile ?? u.name) };
  }

  async totpEnable(userId: string, code: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!u.totp_secret) fail('totp_not_setup', 'Start the setup first');
    if (!verifyTotp(decryptSecret(u.totp_secret!), code, this.clock.now())) fail('bad_code', 'That code is not right; check the time on your phone', 'code');
    const recovery = Array.from({ length: 8 }, () => randomBytes(5).toString('hex'));
    await this.prisma.user.update({ where: { id: userId }, data: { totp_enabled: true, totp_recovery: recovery.map((c) => sha(c)) } });
    await this.prisma.$transaction((tx) => this.audit.record(tx, 'user', userId, 'totp_enabled'));
    return { ok: true, recovery_codes: recovery };
  }

  async totpDisable(userId: string, code: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!u.totp_enabled || !u.totp_secret) fail('totp_off', 'Two-factor sign-in is not on');
    // An authenticator code, or an unused recovery code (for someone who lost the phone).
    const clean = code.replace(/[\s-]/g, '');
    const okCode = verifyTotp(decryptSecret(u.totp_secret!), clean, this.clock.now()) || (clean.length >= 10 && u.totp_recovery.includes(sha(clean.toLowerCase())));
    if (!okCode) fail('bad_code', 'That code is not right', 'code');
    await this.prisma.user.update({ where: { id: userId }, data: { totp_enabled: false, totp_secret: null, totp_recovery: [] } });
    await this.prisma.$transaction((tx) => this.audit.record(tx, 'user', userId, 'totp_disabled'));
    return { ok: true };
  }

  async requestOtp(mobile: string) {
    this.rateLimit(`otp:${mobile}`);
    const user = await this.prisma.user.findFirst({ where: { mobile, active: true } });
    if (!user) return { sent: true }; // do not reveal whether the number exists
    const code = String(randomInt(100000, 999999));
    this.lastOtp.set(mobile, code);
    await this.prisma.otp_challenge.create({ data: { mobile, code_hash: sha(code), expires_at: new Date(this.clock.now().getTime() + 5 * 60000) } });
    try {
      await this.messaging.sms.send({ to: mobile, template: 'otp', params: { code } });
    } catch (e: any) {
      // Never log the code itself.
      console.error(JSON.stringify({ level: 'error', msg: 'otp sms failed', error: String(e?.message ?? e) }));
    }
    return { sent: true };
  }

  async verifyOtp(mobile: string, code: string, ip?: string, device?: string) {
    this.rateLimit(`otp:${mobile}`);
    const ch = await this.prisma.otp_challenge.findFirst({ where: { mobile, consumed: false, expires_at: { gt: this.clock.now() } }, orderBy: { created_at: 'desc' } });
    if (!ch || ch.code_hash !== sha(code)) {
      this.bump(`otp:${mobile}`);
      if (ch) await this.prisma.otp_challenge.update({ where: { id: ch.id }, data: { attempts: { increment: 1 } } });
      throw new UnauthorizedException({ error: 'bad_otp', message: 'Wrong or expired code' });
    }
    await this.prisma.otp_challenge.update({ where: { id: ch.id }, data: { consumed: true } });
    const user = await this.prisma.user.findFirstOrThrow({ where: { mobile, active: true } });
    return this.createSession(user.id, ip, device);
  }

  async createSession(userId: string, ip?: string, device?: string) {
    const token = randomBytes(32).toString('base64url');
    const ttl = Number(process.env.SESSION_TTL_MINUTES ?? 480);
    await this.prisma.session.create({ data: { id: sha(token), user_id: userId, expires_at: new Date(Date.now() + ttl * 60000), ip, device } });
    await this.prisma.user.update({ where: { id: userId }, data: { last_login_at: new Date() } });
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await this.prisma.$transaction((tx) => this.audit.record(tx, 'user', userId, 'login', undefined, { ip, device }));
    return { token, user: { id: u.id, name: u.name, locale: u.locale, realm: u.realm } };
  }

  /** Change own password; every other session of the user is signed out. */
  async changePassword(userId: string, current: string, next: string, keepToken?: string) {
    if (next.length < 12) fail('weak_password', 'Use at least 12 characters', 'new_password');
    if (next === current) fail('same_password', 'Choose a password different from the current one', 'new_password');
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!u.password_hash || !(await argon2.verify(u.password_hash, current))) throw new UnauthorizedException({ error: 'bad_credentials', message: 'Current password is wrong' });
    await this.prisma.user.update({ where: { id: userId }, data: { password_hash: await AuthService.hash(next) } });
    await this.prisma.session.deleteMany({ where: { user_id: userId, ...(keepToken ? { NOT: { id: sha(keepToken) } } : {}) } });
    this.clearCache();
    await this.prisma.$transaction((tx) => this.audit.record(tx, 'user', userId, 'password_changed'));
  }

  /** Sign a user out everywhere (deactivation, admin reset). */
  async revokeAll(userId: string) {
    await this.prisma.session.deleteMany({ where: { user_id: userId } });
    this.clearCache();
  }

  async logout(token: string) {
    await this.prisma.session.deleteMany({ where: { id: sha(token) } });
  }

  private cache = new Map<string, { actor: Actor; at: number }>();

  async actorFromToken(token: string): Promise<Actor | null> {
    const hit = this.cache.get(token);
    if (hit && Date.now() - hit.at < 30000) return hit.actor;
    const s = await this.prisma.session.findUnique({ where: { id: sha(token) } });
    if (!s || s.expires_at < new Date()) return null;
    const actor = await this.loadActor(s.user_id);
    if (actor) this.cache.set(token, { actor, at: Date.now() });
    return actor;
  }

  async loadActor(userId: string): Promise<Actor | null> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, include: { role_assignments: true } });
    if (!u || !u.active) return null;
    const codes = [...new Set(u.role_assignments.map((r) => r.role_code))];
    const roles = await this.prisma.role.findMany({ where: { company_id: u.company_id, code: { in: codes } }, include: { permissions: true } });
    const permissions = new Map<string, string>();
    const rank = { own: 0, warehouse: 1, plant: 2, company: 3 } as Record<string, number>;
    for (const r of roles)
      for (const p of r.permissions) {
        const k = `${p.resource}:${p.action}`;
        const cur = permissions.get(k);
        if (!cur || rank[p.scope] > rank[cur]) permissions.set(k, p.scope);
      }
    return {
      userId: u.id,
      companyId: u.company_id,
      name: u.name,
      realm: u.realm as Actor['realm'],
      partyId: u.party_id,
      roles: u.role_assignments.map((r) => ({ role: r.role_code, plantId: r.plant_id, warehouseId: r.warehouse_id })),
      permissions,
    };
  }

  clearCache() {
    this.cache.clear();
  }
}
