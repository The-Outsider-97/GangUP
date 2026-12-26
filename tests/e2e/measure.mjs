/** Delay and frame rate with 50 v 50 soldiers: one host, two emulated phones, all on this computer (so without Wi-Fi). Prints one line of JSON per case.
 *    node tests/e2e/measure.mjs [2d|3d ...]        needs Playwright, see phones.mjs. CAMERA=fixed sets the phones' camera. Set HEADED=1 to use the computer's own graphics card. */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright');
const root = fileURLToPath(new URL('../../', import.meta.url)), python = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3'), seconds = Number(process.env.SECONDS ?? 12);
const server = spawn(python, ['tests/e2e/serve.py'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
const { port } = JSON.parse(await new Promise((ok) => server.stdout.once('data', (d) => ok(String(d)))));
const browser = await chromium.launch(process.env.HEADED ? { headless: false } : { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const pct = (v, p) => { const s = [...v].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))] * 10) / 10 : null; };
/** Fifty soldiers a side in the middle, kept alive, so that the picture stays full. */
const fill = () => { const m = __gangup.game.m; for (const t of [0, 1]) { for (let i = 0; m.soldiers(t).length < 50; i++) m.createSoldier(t, 0, 0, 0); m.soldiers(t).forEach((a, i) => { a.x = a.px = (t ? 62 : 28) + (i % 10) * 1.1; a.y = a.py = 26 + Math.floor(i / 10) * 1.6; a.theta = t ? Math.PI : 0; }); } setInterval(() => { for (const a of m.live) { a.hp = a.hpMax; if (a.kind === 'soldier') a.reserve = 18; } }, 100); };
const watch = () => { const g = __gangup.game, w = (window.__w = { frames: [], cost: [], ticks: g.m.tick, t: performance.now(), pending: [], shown: [] }); let last = performance.now(); g.onFrame = () => { const n = performance.now(); w.frames.push(n - last); last = n; if (g.is3D) w.cost.push(g.view3d.cost); for (const p of w.pending.splice(0)) w.shown.push([p, performance.timeOrigin + n]); }; if (g.players[0]) g.players[0].onControl = (n) => w.pending.push(n); };
const report = () => { const w = __w, g = __gangup.game; return { frames: w.frames.slice(5), cost: w.cost.slice(5), rate: (g.m.tick - w.ticks) / ((performance.now() - w.t) / 1000), soldiers: [g.m.soldiers(0).length, g.m.soldiers(1).length], shown: w.shown, three: g.is3D }; };

async function page(size, touch = false) { return (await browser.newContext({ viewport: size, hasTouch: touch, isMobile: touch, deviceScaleFactor: touch ? 2 : 1 })).newPage(); }
for (const view of process.argv.length > 2 ? process.argv.slice(2) : ['2d', '3d']) {
  { // as it is without phones: a spectator who follows both teams
    const host = await page({ width: 1280, height: 720 });
    await host.goto(`http://127.0.0.1:${port}/`);
    await host.selectOption('#m-mode', 'spectate'); await host.selectOption('#m-view', view); await host.selectOption('#m-map', 'plains');
    await host.click('#m-start'); await host.waitForTimeout(2500);
    await host.evaluate(fill); await host.waitForTimeout(1500); await host.evaluate(watch); await host.waitForTimeout(seconds * 1000);
    const r = await host.evaluate(report);
    console.log(JSON.stringify({ case: `${view}, watching NPC v SLAI, no phones`, soldiers: r.soldiers, three: r.three, ticksPerSecond: Math.round(r.rate), frameMedian: pct(r.frames, 0.5), frame95: pct(r.frames, 0.95), processor3D: pct(r.cost, 0.5) }));
    await host.context().close();
  }
  for (const shows of ['all', 'shared']) {
    const host = await page({ width: 1280, height: 720 });
    await host.goto(`http://127.0.0.1:${port}/`);
    await host.selectOption('#m-map', 'plains');
    await host.click('#m-phones');
    await host.waitForFunction(() => document.getElementById('l-code').textContent.length === 4 && document.getElementById('l-url').textContent.startsWith('http'));
    await host.waitForTimeout(300);
    const phones = [];
    for (const name of ['A', 'B']) {
      const p = await page({ width: 740, height: 360 }, true);
      await p.goto(`${await host.textContent('#l-url')}/`);
      await p.fill('#f-code', await host.textContent('#l-code')); await p.fill('#f-name', name); await p.tap('button[type=submit]');
      if (name === 'A') await p.getByRole('button', { name: /Player v Player/ }).tap();
      phones.push(p);
      await p.getByRole('button', { name: 'Ready' }).waitFor();
    }
    await host.selectOption('#l-view', shows); await host.locator('#l-look').selectOption(view);
    await host.waitForTimeout(300);
    for (const p of phones) await p.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Ready').click());
    await host.waitForFunction(() => !document.getElementById('l-start').disabled);
    await host.click('#l-start');
    for (const p of phones) await p.waitForFunction(() => window.__gangupPhone?.time.newest);
    if (process.env.CAMERA) for (const p of phones) await p.evaluate((c) => __gangupPhone.viewer.choose(c), process.env.CAMERA); // global, follow, fixed or first; follow is the default
    await host.waitForTimeout(2000);
    await host.evaluate(fill); await host.waitForTimeout(1500);
    await phones[0].evaluate(() => { const l = __gangupPhone.link, old = l.onHeld; window.__sent = {}; l.onHeld = (n, t) => { old(n, t); __sent[n] = performance.timeOrigin + t; }; __gangupPhone.stats.back.length = 0; __gangupPhone.stats.pictures = __gangupPhone.stats.states = 0; });
    await host.evaluate(watch);
    const s = await phones[0].locator('#stick').boundingBox(), cdp = await phones[0].context().newCDPSession(phones[0]), x = s.x + s.width / 2, y = s.y + s.height / 2, end = Date.now() + seconds * 1000;
    const bytes = await phones[0].evaluate(() => JSON.stringify(__gangupPhone.time.newest).length);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    for (let i = 0; Date.now() < end; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (i % 2 ? 40 : -40), y: y - 30 - (i % 5) * 5, id: 1 }] }); await phones[0].waitForTimeout(70 + (i * 37) % 60); }
    const r = await host.evaluate(report), sent = await phones[0].evaluate(() => ({ sent: __sent, stats: __gangupPhone.stats }));
    const there = r.shown.filter(([n]) => sent.sent[n]).map(([n, t]) => t - sent.sent[n]), back = sent.stats.back;
    console.log(JSON.stringify({ case: `${view}, two phones, ${shows}`, soldiers: r.soldiers, three: r.three, ticksPerSecond: Math.round(r.rate), frameMedian: pct(r.frames, 0.5), frame95: pct(r.frames, 0.95), processor3D: pct(r.cost, 0.5), touchToHostMedian: pct(there, 0.5), touchToHost95: pct(there, 0.95), touchToPhoneMedian: pct(back, 0.5), touchToPhone95: pct(back, 0.95), samples: there.length, picturesPerSecond: Math.round(sent.stats.states / seconds), stateBytes: bytes }));
    // the phone's own work in each of its cameras (older versions of the game have only one)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    if (!process.env.CAMERA && await phones[0].evaluate(() => !!__gangupPhone.viewer)) for (const camera of ['global', 'follow', 'fixed', 'first']) {
      const v = await phones[0].evaluate(async (c) => {
        const g = __gangupPhone, w = g.viewer, rest = (ms) => new Promise((ok) => setTimeout(ok, ms));
        w.choose(c);
        for (let i = 0; i < 300 && c === 'first' && !w.in3d; i++) { await rest(100); if (w.without) return { without: w.without }; }
        if (w.first) w.first.onSlow = () => {};
        await rest(2500);
        const draw = w.draw.bind(w), work = [], frames = []; let last = performance.now();
        w.draw = (...a) => { const t = performance.now(); frames.push(t - last); last = t; draw(...a); work.push(performance.now() - t); };
        await rest(5000); w.draw = draw;
        return { frames, work, units: g.time.newest.u.length + g.time.newest.e.length };
      }, camera);
      console.log(JSON.stringify(v.without ? { case: `phone, ${camera}`, without: v.without } : { case: `phone, ${camera}, ${view} host, ${shows}`, units: v.units, processorMedian: pct(v.work, 0.5), processor95: pct(v.work, 0.95), frameMedian: pct(v.frames, 0.5), frame95: pct(v.frames, 0.95) }));
    }
    for (const p of [host, ...phones]) await p.context().close();
    await new Promise((ok) => setTimeout(ok, 900));
  }
}
await browser.close();
server.kill();
