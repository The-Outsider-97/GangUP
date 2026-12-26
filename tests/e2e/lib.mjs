/** What the browser tests share: the server, the host page, touch phones. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright');
export const root = fileURLToPath(new URL('../../', import.meta.url)), shots = process.env.E2E_SHOTS ?? '';
if (shots) mkdirSync(shots, { recursive: true });
const python = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
export const server = spawn(python, ['tests/e2e/serve.py'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
export const { port } = JSON.parse(await new Promise((ok, bad) => { server.stdout.once('data', (d) => ok(String(d))); server.once('exit', () => bad(new Error('the server did not start'))); }));
export const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
export const errors = [], step = (t) => console.log('ok  ' + t);
export const listen = (p, who) => { p.on('pageerror', (e) => errors.push(`${who}: ${e.stack ?? e}`)); p.on('console', (m) => { if (m.type() === 'error' && !/ERR_CONNECTION|WebSocket connection|Failed to load resource/.test(m.text())) errors.push(`${who}: ${m.text()}`); }); };
export const shot = (p, name) => (shots ? p.screenshot({ path: `${shots}/${name}.png` }) : null);

export async function openHost(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 640 } }), page = await context.newPage();
  listen(page, 'host');
  await page.goto(`http://127.0.0.1:${port}/`);
  for (const [id, v] of Object.entries(options)) await page.selectOption(id, v);
  await page.click('#m-phones');
  await page.waitForFunction(() => /^[A-Z2-9]{4}$/.test(document.getElementById('l-code').textContent) && document.getElementById('l-url').textContent.startsWith('http'));
  return page;
}
export const codeOf = (host) => host.textContent('#l-code');
export async function openPhone(host, name, size = { width: 740, height: 360 }, before = null) {
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }), page = await context.newPage();
  listen(page, name);
  if (before) await page.addInitScript(before);
  page.received = [];
  page.on('websocket', (w) => w.on('framereceived', (f) => page.received.push(String(f.payload))));
  await page.goto(`${await host.textContent('#l-url')}/`);
  page.cdp = await context.newCDPSession(page);
  page.who = name;
  return page;
}
export async function join(phone, code) {
  await phone.fill('#f-code', code);
  await phone.fill('#f-name', phone.who);
  await phone.tap('button[type=submit]');
}
export const button = (p, name) => p.getByRole('button', { name, exact: true });
export const middle = async (p, id) => { const r = await p.locator(id).boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
export const touch = (p, type, points) => p.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
export const inMatch = (p) => p.waitForFunction(() => document.body.classList.contains('playing') && __gangupPhone.time.newest, null, { timeout: 20000 });
export const game = (host, f, a) => host.evaluate(`(${f})(window.__gangup.game, ${JSON.stringify(a ?? null)})`);
export const until = async (host, f, what, a) => { for (let i = 0; i < 150; i++) { if (await game(host, f, a)) return; await host.waitForTimeout(100); } assert.fail(what); };
export const ready = async (...ps) => { for (const p of ps) await button(p, 'Ready').tap(); };
export const start = async (host, ...ps) => { await host.waitForFunction(() => !document.getElementById('l-start').disabled); await host.click('#l-start'); for (const p of ps) await inMatch(p); };
export const news = (p, kind) => p.received.filter((t) => t.startsWith(`{"t":"${kind}"`)).map((t) => JSON.parse(t));

/** Print where every page stands, close everything, and fail when something went wrong. */
export async function finish(run) {
  try { await run(); assert.deepEqual(errors, []); console.log('\nall passed'); } catch (e) {
    for (const c of browser.contexts()) for (const p of c.pages()) console.error('page:', (await p.evaluate(() => document.body.innerText).catch(() => '?')).slice(0, 300).replace(/\n+/g, ' | '));
    console.error(e);
    if (errors.length) console.error('page errors:', errors);
    process.exitCode = 1;
  } finally { await browser.close(); server.kill(); }
}
