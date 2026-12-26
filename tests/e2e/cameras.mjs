/** Cameras, following a soldier, the stick in every view, first person and tilting, in real browsers with emulated touch phones: PvN, PvS and PvP, and the computer's own screen. See lib.mjs for
 *  what it needs. The test computer's software graphics are slow, so the speed check is held back where first person itself is tested, and tested by itself at the end. */
import assert from 'node:assert/strict';
import { browser, button, codeOf, finish, game, join, listen, middle, openHost, openPhone, port, ready, shot, start, step, touch, until } from './lib.mjs';

const near = (a, b, e) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < e;
const main = (host, team = 0) => game(host, (g, t) => { const a = g.m.mainOf(t); return { theta: a.theta, speed: a.speed, x: a.x, y: a.y, shots: a.stats.shots, throttle: g.m.teams[t].controls.throttle }; }, team);
const see = (p, f, a) => p.evaluate(`(${f})(__gangupPhone, ${JSON.stringify(a ?? null)})`);
const wait = async (p, f, what, a) => { for (let i = 0; i < 300; i++) { if (await see(p, f, a)) return; await p.waitForTimeout(100); } assert.fail(what); }; // the page's own rules forbid waitForFunction with text
const patient = () => { DeviceOrientationEvent.requestPermission = async () => 'granted'; setInterval(() => { const f = window.__gangupPhone?.viewer.first; if (f && !window.__pace) f.onSlow = () => {}; }, 5); }; // keeps first person however slow it is
const choose = async (p, view) => { if (!(await p.isVisible('#views'))) await p.locator('#b-view').tap(); await p.locator(`#views [data-camera=${view}]`).tap(); if (await p.isVisible('#views')) await p.locator('#views').getByRole('button', { name: 'Close' }).tap(); };
/** Put both teams apart and out of harm, on open ground. */
const calm = (host) => game(host, (g) => { for (const a of g.m.live) { a.hp = a.hpMax; } const put = (a, x, y, t) => { a.x = a.px = x; a.y = a.py = y; a.theta = t; a.speed = 0; }; put(g.m.mainOf(0), 24, 50, 0); put(g.m.mainOf(1), 76, 10, Math.PI); if (!window.__calm) window.__calm = setInterval(() => { for (const a of g.m.live) if (!a.doomed) a.hp = a.hpMax; }, 50); });

/** One phone through all of it. */
async function play(host, p, team, mode) {
  const s = await middle(p, '#stick'), at = (deg, r = 66) => ({ x: s.x + Math.sin((deg * Math.PI) / 180) * r, y: s.y - Math.cos((deg * Math.PI) / 180) * r, id: 1 });
  assert.equal(await see(p, (g) => g.viewer.view), 'follow', 'the camera at first');
  const sent = p.sent.length;

  // ---------------------------------------------------------------- the stick, held while every camera is chosen
  await calm(host);
  const before = await main(host, team), off = Math.PI / 2;
  await touch(p, 'touchStart', [{ ...s, id: 1 }]);
  await touch(p, 'touchMove', [at(90)]);
  await until(host, (g, a) => { const m = g.m.mainOf(a[0]); return Math.abs(Math.atan2(Math.sin(m.theta - a[1]), Math.cos(m.theta - a[1]))) < 0.02 && m.speed > 3.5; }, 'right: turned once, and driving', [team, before.theta + off]);
  for (const view of ['global', 'fixed', 'first', 'follow', 'global', 'follow']) {
    await see(p, (g, v) => g.viewer.choose(v), view); // the finger stays on the stick
    if (view === 'first') await wait(p, (g) => g.viewer.in3d && g.viewer.first.camera.at(2).first, 'first person');
    await game(host, (g, t) => { const m = g.m.mainOf(t); m.x = m.px = t ? 76 : 24; m.y = m.py = t ? 10 : 50; }, team);
    await p.waitForTimeout(350);
    const now = await main(host, team);
    assert.ok(near(now.theta, before.theta + off, 0.02) && now.throttle > 0.9, `${view} changed the way: ${JSON.stringify(now)}`);
    assert.ok(near(await see(p, (g) => g.map.going), before.theta + off, 0.03), 'the arrow');
    await shot(p, `${mode}-${team}-stick-${view}`);
  }
  // firing meanwhile, with another finger
  const f = await middle(p, '#b-fire');
  await touch(p, 'touchStart', [at(90), { ...f, id: 2 }]);
  await until(host, (g, a) => g.m.mainOf(a[0]).stats.shots >= a[1] + 2 && g.m.mainOf(a[0]).speed > 3, 'driving and firing', [team, before.shots]);
  await touch(p, 'touchEnd', [at(90)]);
  await touch(p, 'touchEnd', []);
  await until(host, (g, t) => Math.abs(g.m.mainOf(t).speed) < 0.01, 'let go', team);
  // a new push begins from the way it faces now; in every view up is forward and down backs up without turning
  for (const view of ['global', 'fixed', 'follow', 'first']) {
    await see(p, (g, v) => g.viewer.choose(v), view);
    await calm(host);
    await game(host, (g, a) => { g.m.mainOf(a[0]).theta = a[1]; }, [team, view === 'fixed' ? 2 : -0.7]);
    await p.waitForTimeout(250);
    const t0 = (await main(host, team)).theta;
    await touch(p, 'touchStart', [{ ...s, id: 1 }]); await touch(p, 'touchMove', [at(172)]);
    await until(host, (g, a) => { const m = g.m.mainOf(a[0]); return m.speed < -2.5 && Math.abs(m.theta - a[1]) < 1e-6; }, `${view}: backing up`, [team, t0]);
    await touch(p, 'touchMove', [at(0)]);
    await until(host, (g, a) => { const m = g.m.mainOf(a[0]); return m.speed > 3.5 && Math.abs(m.theta - a[1]) < 0.02; }, `${view}: forward`, [team, t0]);
    await touch(p, 'touchMove', [at(-45, 100)]);
    await until(host, (g, a) => { const m = g.m.mainOf(a[0]); return Math.abs(Math.atan2(Math.sin(m.theta - a[1]), Math.cos(m.theta - a[1]))) < 0.02 && g.m.teams[a[0]].sprint; }, `${view}: half left, sprinting`, [team, t0 - Math.PI / 4]);
    await touch(p, 'touchEnd', []);
    await until(host, (g, t) => Math.abs(g.m.mainOf(t).speed) < 0.01, 'let go', team);
  }
  step(`${mode}, team ${team}: the stick means the same in all four views, also when they change under it; backing up, sprint, firing`);

  // ---------------------------------------------------------------- following a soldier
  await see(p, (g) => g.viewer.choose('fixed'));
  await calm(host);
  await p.locator('#b-select').tap();
  await p.waitForTimeout(900);
  const pickAt = await see(p, (g) => { const u = g.time.newest.u.filter((v) => !v[1]).map((v) => [v[0], g.viewer.toScreen(v[2], v[3])]).filter(([, q]) => q.x > 170 && q.x < 520 && q.y > 100 && q.y < 330)[0]; return u ?? null; });
  if (pickAt) { await p.touchscreen.tap(pickAt[1].x, pickAt[1].y); await p.locator('#b-watch').tap(); } else { await p.locator('#b-cancel').tap(); await p.locator('#b-view').tap(); await p.locator('#views').getByRole('button', { name: 'Follow a soldier' }).tap(); }
  await p.locator('#tail').waitFor();
  const orders = await game(host, (g, t) => JSON.stringify(g.m.teams[t].squads.map((q) => [q.move, q.members])), team);
  const mid = (g) => { const h = g.viewer.tail.soldier, u = g.time.at(performance.now()).own.find((v) => v[0] === h), q = u && g.viewer.toScreen(u[2], u[3]); return !!q && Math.abs(q.x - innerWidth / 2) < 12; };
  await wait(p, mid, 'the soldier in the middle');
  const one = await see(p, (g) => g.viewer.tail.soldier);
  await p.locator('#t-next').tap(); assert.notEqual(await see(p, (g) => g.viewer.tail.soldier), one);
  await p.locator('#t-prev').tap(); assert.equal(await see(p, (g) => g.viewer.tail.soldier), one);
  const t1 = (await main(host, team)).theta;
  await touch(p, 'touchStart', [{ ...s, id: 1 }]); await touch(p, 'touchMove', [at(-90)]);
  await until(host, (g, a) => { const m = g.m.mainOf(a[0]); return Math.abs(Math.atan2(Math.sin(m.theta - a[1]), Math.cos(m.theta - a[1]))) < 0.02 && m.speed > 3; }, 'the stick still drives the Main, from its own heading', [team, t1 - Math.PI / 2]);
  await touch(p, 'touchEnd', []);
  assert.equal(await game(host, (g, t) => JSON.stringify(g.m.teams[t].squads.map((q) => [q.move, q.members])), team), orders, 'no order was given');
  assert.ok(await p.isVisible('#h-hp'), 'the Main\'s health stays on the screen');
  for (const view of ['follow', 'first', 'fixed']) {
    await see(p, (g, v) => g.viewer.choose(v), view);
    if (view === 'first') await wait(p, (g) => g.viewer.in3d && g.viewer.first.camera.at(2).first, 'through the soldier\'s eyes');
    await p.waitForTimeout(700); await shot(p, `${mode}-${team}-soldier-${view}`);
    assert.equal(await see(p, (g) => g.viewer.tail.soldier), one);
  }
  await game(host, (g, a) => { const p = g.players.find((q) => q.team === a[0]), s = g.m.actors.get(p.feed.unit(a[1])); s.doomed = true; s.hp = 0; }, [team, one]);
  await p.getByText('The soldier you followed has fallen').waitFor();
  await wait(p, (g) => { const u = g.time.at(performance.now()).own.find((v) => v[1]), q = g.viewer.toScreen(u[2], u[3]); return g.viewer.tail.soldier === null && g.viewer.view === 'fixed' && Math.abs(q.x - innerWidth / 2) < 3; }, 'back at the Main in the same view');
  await see(p, (g) => g.viewer.follow()); await p.locator('#t-home').tap(); assert.equal(await see(p, (g) => g.viewer.tail.soldier), null);
  step(`${mode}, team ${team}: a soldier chosen by touch, next, previous, every view, the Main driven meanwhile, its death, back`);

  // ---------------------------------------------------------------- first person: two fingers, and tilting
  await see(p, (g) => g.viewer.choose('first'));
  await wait(p, (g) => g.viewer.in3d && g.viewer.first.camera.at(2).first, 'first person again');
  const yaw = () => see(p, (g) => { const e = g.viewer.first.camera.at(2), u = g.time.at(performance.now()).own.find((v) => v[1]); return Math.atan2(Math.sin(Math.atan2(e.eye[1] - e.target[1], e.target[0] - e.eye[0]) - u[4]), Math.cos(Math.atan2(e.eye[1] - e.target[1], e.target[0] - e.eye[0]) - u[4])); });
  const heading = (await main(host, team)).theta;
  await touch(p, 'touchStart', [{ x: 330, y: 200, id: 1 }, { x: 420, y: 200, id: 2 }]);
  for (let i = 1; i <= 6; i++) await touch(p, 'touchMove', [{ x: 330 - i * 12, y: 200, id: 1 }, { x: 420 - i * 12, y: 200, id: 2 }]);
  await touch(p, 'touchEnd', []);
  await p.waitForTimeout(200);
  assert.ok((await yaw()) > 0.2, 'two fingers look aside');
  await p.locator('#b-centre').tap(); await p.waitForTimeout(200);
  assert.ok(Math.abs(await yaw()) < 0.01, 'and back');
  await p.locator('#b-view').tap();
  await p.getByRole('button', { name: 'Look by tilting: off' }).tap();
  const hold = (alpha) => p.evaluate((a) => { window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: a, beta: 0, gamma: -50, absolute: false })); }, alpha);
  await hold(100); await wait(p, (g) => g.viewer.sensor.state === 'on', 'the sensor speaks');
  await p.locator('#views').getByRole('button', { name: 'Close' }).tap();
  for (let i = 0; i < 8; i++) { await hold(100 - i * 3); await p.waitForTimeout(60); }
  await p.waitForTimeout(600);
  const right = await yaw();
  assert.ok(right > 0.2, `turned to the right, it looks right: ${right}`);
  await shot(p, `${mode}-${team}-tilt`);
  await p.locator('#b-centre').tap(); await p.waitForTimeout(200);
  assert.ok(Math.abs(await yaw()) < 0.02, 'centred where it is held now');
  assert.equal((await main(host, team)).theta, heading, 'the Main has not turned');
  await see(p, (g) => g.viewer.setTilt({ on: false }));
  assert.equal(await see(p, (g) => g.viewer.sensor.state), 'off');

  // ---------------------------------------------------------------- nothing of it was told to anybody
  const said = new Set(p.sent.slice(sent).map((t) => JSON.parse(t)).map((m) => (m.t === 'a' ? `a:${m.k}` : m.t)));
  assert.deepEqual([...said].filter((k) => !['c', 'k', 'h', 'a:none', 'a:pick', 'a:cancel'].includes(k)), [], 'what the phone said');
  assert.ok(p.sent.slice(sent).every((t) => !/camera|global|fixed|first|soldier|tilt/.test(t)));
  await see(p, (g) => g.viewer.choose('fixed'));
  step(`${mode}, team ${team}: first person, two fingers, simulated tilting, centre; the host heard of none of it`);
}

/** Whatever camera a phone uses, each message holds the enemies its team sees at that tick and no other. */
const watchMessages = (host) => game(host, (g) => { const w = (window.__leaks = { bad: [], n: 0, hidden: 0 }); for (const p of g.players) { const show = p.show.bind(p), line = p.line, latest = line.latest; line.latest = (json) => { const s = JSON.parse(json), seen = g.m.teams[p.team].teamVisible, foes = g.m.live.filter((a) => a.alive && a.team !== p.team); w.n++; w.hidden += foes.length - s.e.length; const want = foes.filter((a) => seen.has(a.id)).map((a) => `${a.x.toFixed(1)},${a.y.toFixed(1)}`).sort().join(' '), got = s.e.map((e) => `${e[2].toFixed(1)},${e[3].toFixed(1)}`).sort().join(' '); if (s.e.length !== foes.filter((a) => seen.has(a.id)).length || (want !== got && s.e.some((e) => !foes.some((a) => seen.has(a.id) && Math.hypot(a.x - e[2], a.y - e[3]) < 0.02)))) w.bad.push([want, got]); latest(json); }; void show; } });
const open = async (host, name, size, before = patient) => { const p = await openPhone(host, name, size, before); return p; };
const hear = (p) => { p.sent = []; p.on('websocket', (w) => w.on('framesent', (f) => p.sent.push(String(f.payload)))); };

await finish(async () => {
  for (const [mode, name] of [['pvn', 'Player v NPC'], ['pvs', 'Player v SLAI'], ['pvp', 'Player v Player']]) {
    const host = await openHost({ '#m-map': 'plains' }), code = await codeOf(host), ada = await open(host, 'Ada');
    hear(ada);
    await join(ada, code); await ada.getByRole('button', { name: new RegExp(name) }).tap();
    const phones = [ada];
    if (mode === 'pvp') { const bo = await open(host, 'Bo', { width: 667, height: 375 }); hear(bo); await join(bo, code); await bo.getByText('You are Red').waitFor(); phones.push(bo); }
    if (mode === 'pvp') await host.selectOption('#l-look', '2d');
    await host.waitForTimeout(200);
    await ready(...phones); await start(host, ...phones);
    await watchMessages(host);
    if (mode === 'pvp') assert.deepEqual([await host.isVisible('[data-camera=global]'), await host.isVisible('#v-soldier'), await game(host, (g) => { g.choose('first'); g.followSoldier(); return [g.renderer.camera.mode, g.is3D, g.subject.soldier]; })], [false, false, ['global', false, null]], 'the neutral screen keeps its own camera');
    for (const [i, p] of phones.entries()) await play(host, p, i, mode);
    const leaks = await game(host, () => ({ bad: window.__leaks.bad.length, n: window.__leaks.n, hidden: window.__leaks.hidden }));
    assert.ok(leaks.bad === 0 && leaks.n > 300 && leaks.hidden > 300, JSON.stringify(leaks));
    step(`${mode}: ${leaks.n} messages to the phones held only units in sight (${leaks.hidden} times a hidden one was left out)`);
    // the choice is remembered on this phone
    await ada.reload(); await ada.waitForFunction(() => window.__gangupPhone?.time.newest); assert.equal(await see(ada, (g) => g.viewer.view), 'fixed');
    for (const p of phones) await p.context().close();
    await host.context().close(); await new Promise((ok) => setTimeout(ok, 900));
  }

  // ================================================================ a phone that cannot tilt, one that may not, one that is too slow
  const host = await openHost({ '#m-map': 'plains' }), code = await codeOf(host);
  const plain = await open(host, 'Ada', undefined, () => { Object.defineProperty(window, 'isSecureContext', { get: () => false }); setInterval(() => { const f = window.__gangupPhone?.viewer.first; if (f) f.onSlow = () => {}; }, 5); });
  const asks = await open(host, 'Bo', undefined, () => { window.__asked = 0; DeviceOrientationEvent.requestPermission = async () => { window.__asked++; return 'denied'; }; });
  await join(plain, code); await plain.getByRole('button', { name: /Player v Player/ }).tap(); await join(asks, code); await asks.getByText('You are Red').waitFor();
  await host.selectOption('#l-look', '2d'); await host.waitForTimeout(200); await ready(plain, asks); await start(host, plain, asks); await calm(host);
  await choose(plain, 'first'); await wait(plain, (g) => g.viewer.in3d, 'first person over http');
  await plain.locator('#b-view').tap(); await plain.getByText('Tilting needs a secure address').waitFor();
  assert.equal(await plain.getByText('Look by tilting').count(), 0, 'not offered over http');
  await plain.locator('#views').getByRole('button', { name: 'Close' }).tap();
  await asks.evaluate(() => { window.__hold = setInterval(() => { const f = window.__gangupPhone.viewer.first; if (f) f.onSlow = () => {}; }, 5); });
  await choose(asks, 'first'); await wait(asks, (g) => g.viewer.in3d, 'first person');
  assert.equal(await asks.evaluate(() => window.__asked), 0, 'nobody is asked before a tap');
  await asks.locator('#b-view').tap(); await asks.getByRole('button', { name: 'Look by tilting: off' }).tap();
  await asks.getByText('The motion sensor was not allowed').waitFor();
  assert.equal(await asks.evaluate(() => window.__asked), 1);
  await asks.getByRole('button', { name: 'Look by tilting' }).waitFor();
  step('over http tilting is not offered and says why; permission is asked for after a tap only, and a no is explained');
  await asks.evaluate(() => { clearInterval(window.__hold); window.__pace = 1; __gangupPhone.viewer.choose('follow'); __gangupPhone.viewer.first.dispose(); __gangupPhone.viewer.first = null; __gangupPhone.viewer.choose('first'); });
  await wait(asks, (g) => g.viewer.without !== '' && g.viewer.view === 'follow', 'too slow: given up');
  await asks.getByText(/this phone draws only \d+ pictures a second/).first().waitFor();
  if (!(await asks.isVisible('#views'))) await asks.locator('#b-view').tap();
  assert.equal(await asks.locator('#views [data-camera=first]').count(), 0); await asks.locator('#views').getByText(/draws only \d+ pictures/).waitFor();
  step(`a phone that is too slow loses first person and is told why: "${await see(asks, (g) => g.viewer.without)}"`);
  await host.context().close(); await new Promise((ok) => setTimeout(ok, 900));

  // ================================================================ the computer
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 700 } })).newPage(), show = (v) => page.click(`[data-camera=${v}]`);
  listen(page, 'computer');
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.selectOption('#m-mode', 'baseline'); await page.selectOption('#m-map', 'plains'); await page.click('#m-start');
  assert.deepEqual(await game(page, (g) => [g.camera, g.renderer.camera.mode, g.is3D]), ['follow', 'follow', false]);
  await page.keyboard.down('w');
  for (const v of ['global', 'fixed', 'follow']) { await show(v); await page.waitForTimeout(700); assert.equal(await game(page, (g) => g.renderer.camera.mode), v); await shot(page, `pc-2d-${v}`); }
  // a click with Ctrl and a box find the same soldiers in a turned picture
  await game(page, (g) => { g.m.mainOf(0).theta = 0.8; }); await page.keyboard.up('w'); await page.waitForTimeout(700);
  const box = await page.locator('#stage').boundingBox(), spot = await game(page, (g) => { const a = g.m.soldiers(0)[0]; return [a.id, g.renderer.camera.toScreen(a.x, a.y)]; });
  await page.keyboard.down('Control'); await page.mouse.click(box.x + spot[1].x, box.y + spot[1].y); await page.keyboard.up('Control');
  assert.deepEqual(await game(page, (g) => [...g.ctl.selection]), [spot[0]]);
  await page.keyboard.press('n'); assert.equal(await game(page, (g) => g.subject.soldier.id), spot[0], 'the selected one');
  await page.keyboard.press('n'); assert.notEqual(await game(page, (g) => g.subject.soldier.id), spot[0]); await page.keyboard.press('Shift+N'); assert.equal(await game(page, (g) => g.subject.soldier.id), spot[0]);
  await page.waitForTimeout(700); await shot(page, 'pc-2d-soldier');
  await show('first'); await until(page, (g) => g.is3D && !g.view3d.camera.gliding, 'first person switches 3D on');
  await page.waitForTimeout(500); await shot(page, 'pc-3d-soldier-first');
  for (const v of ['follow', 'fixed', 'global']) { await show(v); await until(page, (g) => !g.view3d.camera.gliding, v); await page.waitForTimeout(300); await shot(page, `pc-3d-soldier-${v}`); }
  // turning by hand in every 3D camera: the right button held, no order given, the Main not turned
  await page.keyboard.press('j');
  for (const [v, most] of [['fixed', Infinity], ['global', Math.PI / 3], ['first', Math.PI / 3], ['follow', Infinity]]) {
    await game(page, (g, k) => g.choose(k), v); await until(page, (g) => !g.view3d.camera.gliding, v); // not by a click: first person has captured the mouse
    const x = box.x + 500, y = box.y + 200;
    if (v === 'first') { await page.evaluate(() => { const c = document.getElementById('stage'); Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => c }); }); }
    await page.mouse.move(x, y); await page.waitForTimeout(400);
    const before = await game(page, (g) => [g.m.mainOf(0).theta, g.m.replay.inputs.length]);
    if (v !== 'first') { await page.mouse.down({ button: 'right' }); await page.mouse.move(x + 400, y, { steps: 10 }); await page.mouse.up({ button: 'right' }); }
    else await page.evaluate(() => { // the emulated mouse has a place, a captured one only movements
      const c = document.getElementById('stage'), send = (type, movementX = 0) => c.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 2, movementX }));
      send('mousedown'); for (let i = 0; i < 10; i++) send('mousemove', 40); send('mouseup');
    });
    const turned = await game(page, (g) => g.view3d.camera.sideTo);
    assert.ok(most === Infinity ? turned > 1.7 : Math.abs(turned - most) < 1e-6, `${v} turned by ${turned}`);
    assert.deepEqual(await game(page, (g) => [g.m.mainOf(0).theta, g.m.replay.inputs.length]), before, `${v}: only the camera`);
    await page.waitForTimeout(400); await shot(page, `pc-3d-pan-${v}`);
    if (v === 'first') await page.evaluate(() => { delete document.pointerLockElement; });
  }
  step('the computer: the right button turns every 3D camera, 60 degrees to a side over the arena and in first person');
  await page.keyboard.press('n');
  await show('fixed');
  await game(page, (g) => { g.subject.soldier.hp = 0; }); await page.getByText('The soldier you followed has fallen').waitFor();
  assert.deepEqual(await game(page, (g) => [g.subject.soldier, g.camera]), [null, 'fixed']);
  await page.keyboard.press('b'); assert.equal(await game(page, (g) => g.camera), 'first'); await page.keyboard.press('p'); assert.equal(await game(page, (g) => g.camera), 'follow');
  await page.keyboard.press('n'); await page.keyboard.press('j'); assert.equal(await game(page, (g) => g.subject.soldier), null);
  await show('fixed'); await page.keyboard.press('Escape'); await page.click('#p-quit'); await page.click('#m-start'); assert.equal(await game(page, (g) => g.camera), 'fixed', 'remembered');
  step('the computer: four cameras in 2D and 3D, by button and key, a soldier followed, its death, remembered');
});
