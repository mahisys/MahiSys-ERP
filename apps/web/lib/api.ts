/**
 * Thin client for the NestJS API. Auth: the login response token is kept in localStorage
 * and sent as a Bearer header (the API also sets an httpOnly `sid` cookie, which we send
 * with credentials: 'include'). Errors come back as {error, message, field?} in plain
 * language and are surfaced as ApiError.message.
 */
/** Same origin by default: /api/* is forwarded to the API by app/api/[...path]/route.ts. */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? '/api').replace(/\/$/, '');

const TOKEN_KEY = 'mahisys.token';
const USER_KEY = 'mahisys.user';

export interface SessionUser {
  id: string;
  name: string;
  locale?: string;
  realm?: string;
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string, public readonly field?: string, public readonly network = false) {
    super(message);
    this.name = 'ApiError';
  }
}

const storage = (): Storage | null => (typeof window === 'undefined' ? null : window.localStorage);

export function getToken(): string | null {
  try {
    return storage()?.getItem(TOKEN_KEY) ?? null;
  } catch {
    return null;
  }
}

export function getSessionUser(): SessionUser | null {
  try {
    const s = storage()?.getItem(USER_KEY);
    return s ? (JSON.parse(s) as SessionUser) : null;
  } catch {
    return null;
  }
}

export function setSession(token: string | null, user?: SessionUser | null) {
  const s = storage();
  if (!s) return;
  if (token) s.setItem(TOKEN_KEY, token);
  else s.removeItem(TOKEN_KEY);
  if (user) s.setItem(USER_KEY, JSON.stringify(user));
  else if (!token) s.removeItem(USER_KEY);
}

export type QueryValue = string | number | boolean | null | undefined;
export type Query = Record<string, QueryValue>;

export function qs(q?: Query): string {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

function headers(json: boolean): HeadersInit {
  const h: Record<string, string> = {};
  const t = getToken();
  if (t) h.Authorization = `Bearer ${t}`;
  if (json) h['Content-Type'] = 'application/json';
  return h;
}

/** Called on 401 so the app can send the user to the login page. */
let onUnauthorised: (() => void) | null = null;
export const setUnauthorisedHandler = (fn: (() => void) | null) => {
  onUnauthorised = fn;
};

async function raw(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API_URL}${path}`, { credentials: 'include', ...init });
  } catch {
    throw new ApiError('Cannot reach the server. Check the network and try again.', 0, 'network', undefined, true);
  }
}

async function toError(res: Response): Promise<ApiError> {
  let body: { error?: string; message?: string | string[]; field?: string } = {};
  try {
    body = await res.json();
  } catch {
    /* non-JSON error */
  }
  const msg = Array.isArray(body.message) ? body.message.join(', ') : body.message;
  return new ApiError(msg || `Request failed (${res.status})`, res.status, body.error, body.field);
}

/** Endpoints whose 401 is a credential check failing, so it must not sign the user out. */
const CREDENTIAL_PATHS = ['/auth/login', '/auth/password', '/auth/totp', '/auth/otp'];

export async function api<T>(path: string, opts: { method?: string; body?: unknown; query?: Query } = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET');
  const res = await raw(`${path}${qs(opts.query)}`, {
    method,
    headers: headers(opts.body !== undefined),
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  // On these paths a 401 means "wrong password / code", not "session expired".
  if (res.status === 401 && !CREDENTIAL_PATHS.some((p) => path.startsWith(p))) {
    setSession(null);
    onUnauthorised?.();
  }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const post = <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body });

/** Rows per CSV export: the API allows up to 100,000 for `format=csv` (JSON pages cap at 500). */
export const CSV_MAX_ROWS = 100_000;

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** POST a body and save the CSV the endpoint returns (report builder export). */
export async function postCsv(path: string, body: unknown, filename: string) {
  const res = await raw(`${path}${qs({ format: 'csv' })}`, { method: 'POST', headers: headers(true), body: JSON.stringify(body) });
  if (!res.ok) throw await toError(res);
  saveBlob(await res.blob(), filename);
}

/** Download `format=csv` of a list endpoint as a file (Excel opens CSV directly). */
/** GET a binary document (e.g. an invoice PDF) with the session token; errors come back as ApiError. */
export async function apiBlob(path: string, query?: Query): Promise<Blob> {
  const res = await raw(`${path}${qs(query)}`, { headers: headers(false) });
  if (!res.ok) throw await toError(res);
  return res.blob();
}

export async function downloadCsv(path: string, query: Query, filename: string) {
  const res = await raw(`${path}${qs({ ...query, page: 1, pageSize: CSV_MAX_ROWS, format: 'csv' })}`, { headers: headers(false) });
  if (!res.ok) throw await toError(res);
  saveBlob(await res.blob(), filename);
}

export interface Paged<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SignedIn { token: string; user: SessionUser }
/** Admins with two-factor authentication get a challenge instead of a token. */
export interface TotpChallenge { totp_required: true; challenge: string }
export type LoginResult = SignedIn | TotpChallenge;

export const isTotpChallenge = (r: LoginResult | null | undefined): r is TotpChallenge => !!r && (r as TotpChallenge).totp_required === true && typeof (r as TotpChallenge).challenge === 'string';

export async function login(loginId: string, password: string): Promise<LoginResult> {
  const r = await api<LoginResult>('/auth/login', { method: 'POST', body: { login: loginId, password } });
  if (!isTotpChallenge(r)) setSession(r.token, r.user);
  return r;
}

/** Second step of sign-in: the 6-digit authenticator code or a recovery code. */
export async function verifyTotp(challenge: string, code: string) {
  const r = await api<SignedIn>('/auth/totp/verify', { method: 'POST', body: { challenge, code } });
  setSession(r.token, r.user);
  return r;
}

/** OTP login for shop-floor roles: request a code, then verify it. */
export function requestOtp(mobile: string) {
  return api<{ sent: boolean }>('/auth/otp/request', { method: 'POST', body: { mobile } });
}

export async function verifyOtp(mobile: string, code: string) {
  const r = await api<{ token: string; user: SessionUser }>('/auth/otp/verify', { method: 'POST', body: { mobile, code } });
  setSession(r.token, r.user);
  return r;
}

/** Upload a browser File as base64 to POST /files, optionally attached to a document. */
export async function uploadFile(file: File, entityType?: string, entityId?: string, mime?: string) {
  const data = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
  return api<{ id: string; name: string }>('/files', { method: 'POST', body: { name: file.name, mime: mime ?? (file.type || 'application/octet-stream'), data_base64: data, entity_type: entityType, entity_id: entityId } });
}

/** Open a stored file through its short-lived signed link. */
export async function openFile(id: string) {
  const r = await api<{ url: string }>(`/files/${id}/url`);
  window.open(`${API_URL}${r.url}`, '_blank', 'noopener');
}

export async function logout() {
  try {
    await api('/auth/logout', { method: 'POST', body: {} });
  } finally {
    setSession(null);
  }
}
