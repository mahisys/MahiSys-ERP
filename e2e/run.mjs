// End-to-end browser checks (SPEC §17.1) against a running API (4000) and web (3000)
// on demo data (`pnpm --filter @mahisys/api demo`). Uses the preinstalled Playwright.
// Run: node e2e/run.mjs   (WEB_URL / API_URL override the defaults)
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const API = process.env.API_URL ?? 'http://localhost:4000';
const results = [];
const check = async (name, fn) => {
  const t0 = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t0 }); }
  catch (e) { results.push({ name, ok: false, ms: Date.now() - t0, error: String(e.message ?? e).split('\n')[0] }); }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

async function login(page, email) {
  await page.goto(`${WEB}/login`);
  await page.locator('input').first().fill(email);
  await page.locator('input[type=password]').fill('mahisys123');
  await page.keyboard.press('Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
}

const browser = await chromium.launch();

await check('owner signs in and sees the dashboard with live figures', async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await login(page, 'rahul@precision.example');
  await page.getByText('Order book').first().waitFor({ timeout: 15000 });
  await page.getByText(/NEEDS ATTENTION/i).first().waitFor();
  const body = await page.textContent('body');
  expect(/₹/.test(body), 'no rupee figures on dashboard');
  await page.close();
});

await check('ask box answers "Where is SO-2284?"', async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await login(page, 'rahul@precision.example');
  const ask = page.getByPlaceholder(/Ask anything/i);
  await ask.fill('Where is SO-2284?');
  await ask.press('Enter');
  await page.getByText(/SO-2284:/).first().waitFor({ timeout: 10000 });
  await page.close();
});

await check('every module page renders without an error at desktop and phone width', async () => {
  const routes = ['/', '/sales', '/engineering', '/planning', '/purchase', '/stores', '/production', '/jobwork', '/quality', '/maintenance', '/dispatch', '/einvoice', '/costing', '/accounts', '/workflows', '/reports', '/notes', '/notes/credit/new', '/notes/debit/new', '/masters', '/purchase/orders/new', '/purchase/bills/new', '/purchase/payments/new', '/stores/grns/new', '/accounts/compliance', '/admin/users', '/admin/settings', '/form-builder'];
  for (const vp of [{ width: 1600, height: 1000 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport: vp });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await login(page, 'rahul@precision.example');
    for (const r of routes) {
      await page.goto(`${WEB}${r}`);
      await page.waitForLoadState('networkidle');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow <= 1, `${r} scrolls horizontally at ${vp.width}px (${overflow}px)`);
    }
    expect(errors.length === 0, `page errors: ${errors.join(' | ')}`);
    await page.close();
  }
});

await check('accounts: trial balance and balance sheet show as balanced', async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await login(page, 'swati@precision.example');
  await page.goto(`${WEB}/accounts`);
  await page.getByText(/balanced/i).first().waitFor({ timeout: 15000 });
  await page.close();
});

await check('operator PWA: offline entry is queued and syncs without duplicates when back online', async () => {
  // Prepare a released job card through the API.
  const tok = (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'vikas@precision.example', password: 'mahisys123' }) })).json()).token;
  const H = { 'content-type': 'application/json', Authorization: `Bearer ${tok}` };
  const items = await (await fetch(`${API}/masters/item?q=FB-80`, { headers: H })).json();
  const me = await (await fetch(`${API}/auth/me`, { headers: H })).json();
  const wo = await (await fetch(`${API}/production/work-orders`, { method: 'POST', headers: H, body: JSON.stringify({ plant_id: me.plants[0].id, item_id: items.data[0].id, qty: 25 }) })).json();
  await fetch(`${API}/production/work-orders/${wo.id}/release`, { method: 'POST', headers: H });
  const woFull = await (await fetch(`${API}/production/work-orders/${wo.id}`, { headers: H })).json();
  const card = woFull.job_cards[0];

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await login(page, 'ramesh@precision.example');
  await page.goto(`${WEB}/operator`);
  await page.locator('input').first().fill(card.qr_token);
  await page.keyboard.press('Enter');
  await page.getByText(card.doc_no).first().waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: /start|सुरू|शुरू/i }).first().click();
  await page.waitForTimeout(800);
  await ctx.setOffline(true);
  for (const k of ['2', '5']) await page.getByRole('button', { name: k, exact: true }).first().click();
  await page.getByRole('button', { name: /complete|पूर्ण/i }).first().click();
  await page.waitForTimeout(800);
  const queued = await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('mahisys-offline');
    r.onsuccess = () => { const db = r.result; const names = [...db.objectStoreNames]; if (!names.length) return res(0); const tx = db.transaction(names[0], 'readonly'); const c = tx.objectStore(names[0]).count(); c.onsuccess = () => res(c.result); c.onerror = () => res(-1); };
    r.onerror = () => res(-1);
  }));
  expect(queued >= 1, `nothing queued offline (count=${queued})`);
  await ctx.setOffline(false);
  await page.waitForTimeout(500);
  const syncBtn = page.getByRole('button', { name: /sync|send now|आता पाठवा|अभी भेजें/i }).first();
  if (await syncBtn.count()) await syncBtn.click();
  await page.waitForTimeout(2500);
  const after = await (await fetch(`${API}/production/work-orders/${wo.id}`, { headers: H })).json();
  const good = Number(after.job_cards[0].good_qty);
  expect(good === 25, `expected 25 good after sync, got ${good}`);
  // Replaying the sync must not double count.
  if (await syncBtn.count()) await syncBtn.click().catch(() => {});
  await page.waitForTimeout(1000);
  const again = await (await fetch(`${API}/production/work-orders/${wo.id}`, { headers: H })).json();
  expect(Number(again.job_cards[0].good_qty) === 25, 'sync replay double-counted');
  await ctx.close();
});

await browser.close();
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${r.ms} ms)${r.error ? `\n      ${r.error}` : ''}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
