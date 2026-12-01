/**
 * Same-origin pass-through to the API: the browser talks only to the web service, which forwards
 * /api/* to API_INTERNAL_URL (on Cloud Run: the internal-only API service). Status, headers
 * (including Set-Cookie and Content-Disposition) and binary bodies (PDFs, CSV) pass through unchanged.
 */
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const HOP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'accept-encoding']);
const DROP_RES = new Set(['content-encoding', 'transfer-encoding', 'connection', 'keep-alive', 'content-length']);

function target(req: NextRequest, path: string[]) {
  const base = (process.env.API_INTERNAL_URL ?? 'http://localhost:4000').replace(/\/$/, '');
  return `${base}/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;
}

async function forward(req: NextRequest, { params }: { params: { path: string[] } }) {
  const headers = new Headers();
  req.headers.forEach((v, k) => {
    if (!HOP.has(k.toLowerCase())) headers.set(k, v);
  });
  const ip = req.headers.get('x-forwarded-for') ?? req.ip ?? '';
  if (ip) headers.set('x-forwarded-for', ip);
  headers.set('x-forwarded-host', req.headers.get('host') ?? '');
  let upstream: Response;
  try {
    upstream = await fetch(target(req, params.path), {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer(),
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch {
    return Response.json({ error: 'api_unreachable', message: 'The server is not reachable right now. Try again in a moment.' }, { status: 502 });
  }
  const out = new Headers();
  upstream.headers.forEach((v, k) => {
    if (!DROP_RES.has(k.toLowerCase()) && k.toLowerCase() !== 'set-cookie') out.set(k, v);
  });
  for (const c of upstream.headers.getSetCookie?.() ?? []) out.append('set-cookie', c);
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
