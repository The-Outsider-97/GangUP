/** 2D and 3D in a hosted match, in all three modes: the phone's own switch in every camera, and the host's screen. See lib.mjs for what it needs. */
import assert from 'node:assert/strict';
import { button, codeOf, finish, game, join, openHost, openPhone, ready, shot, start, step, touch, until } from './lib.mjs';

const see = (p, f, a) => p.evaluate(`(${f})(__gangupPhone, ${JSON.stringify(a ?? null)})`);
const wait = async (p, f, what, a) => { for (let i = 0; i < 300; i++) { if (await see(p, f, a)) return; await p.waitForTimeout(100); } assert.fail(what); };
const patient = () => { setInterval(() => { const f = window.__gangupPhone?.viewer.first; if (f && !window.__pace) f.onSlow = () => {}; }, 5); }; // software graphics are slow
const camera = async (p, v) => { if (!(await p.isVisible('#views'))) await p.locator('#b-view').tap(); await p.locator(`#views [data-camera=${v}]`).tap(); if (await p.isVisible('#views')) await p.locator('#views').getByRole('button', { name: 'Close' }).tap(); };
const there = (p, v) => wait(p, (g, w) => { const f = g.viewer.first; return g.viewer.in3d && f.camera.mode === w && !f.camera.gliding && !!f.eye; }, `3D: ${v}`, v);
const heal = (host) => game(host, (g) => { setInterval(() => { for (const a of g.m.live) a.hp = a.hpMax; }, 50); });

async function play(host, p, team, mode) {
  assert.equal(await p.textContent('#b-look'), '3D', 'the switch is on the screen');
  assert.equal(await see(p, (g) => g.viewer.in3d), false, 'the map at first');
  p.sent.length = 0;
  await p.locator('#b-look').tap();
  await there(p, 'follow');
  assert.deepEqual([await p.textContent('#b-look'), await p.isVisible('#view3d')], ['2D', true]);
  for (const v of ['global', 'fixed', 'first', 'follow']) {
    await camera(p, v); await there(p, v); await p.waitForTimeout(500); await shot(p, `${mode}-${team}-3d-${v}`);
  }
  // two fingers turn the picture, Centre brings it back
  await touch(p, 'touchStart', [{ x: 330, y: 190, id: 1 }, { x: 420, y: 190, id: 2 }]);
  for (let i = 1; i <= 6; i++) await touch(p, 'touchMove', [{ x: 330 - i * 8, y: 190, id: 1 }, { x: 420 - i * 8, y: 190, id: 2 }]);
  await touch(p, 'touchEnd', []);
  await wait(p, (g) => g.viewer.aside && g.viewer.first.camera.around > 0.2, 'turned'); await p.locator('#b-centre').tap(); assert.equal(await see(p, (g) => g.viewer.aside), false);
  // the stick, in every camera, 2D and 3D: right, then up without letting go is straight on; and a thumb that comes down beside the middle steers nowhere by itself
  const pad = await p.locator('#stick').boundingBox(), from = { x: pad.x + pad.width * 0.25, y: pad.y + pad.height * 0.6 }, faces = () => game(host, (g, t) => { const a = g.m.mainOf(t); return [a.theta, a.speed]; }, team);
  for (const d of ['3d', '2d']) for (const v of d === '3d' ? ['first', 'follow', 'fixed', 'global'] : ['follow', 'fixed', 'global']) {
    await see(p, (g, a) => { g.viewer.show(a[0]); g.viewer.choose(a[1]); }, [d, v]);
    await game(host, (g, t) => { const a = g.m.mainOf(t); a.x = a.px = 50; a.y = a.py = 38; a.theta = t ? 2 : 0; a.speed = 0; }, team); await p.waitForTimeout(300);
    const [t0] = await faces(), at = (x, y) => [{ x: from.x + x, y: from.y + y, id: 1 }];
    await touch(p, 'touchStart', at(0, 0)); await p.waitForTimeout(250);
    assert.ok(Math.abs((await faces())[0] - t0) < 1e-6 && Math.abs((await faces())[1]) < 1e-6, `${d} ${v}: only touched`);
    await touch(p, 'touchMove', at(22, 0)); await p.waitForTimeout(900);
    const [t1] = await faces(), turned = Math.atan2(Math.sin(t1 - t0), Math.cos(t1 - t0));
    assert.ok(Math.abs(turned - Math.PI / 2) < 0.05, `${d} ${v}: right ${turned}`);
    await touch(p, 'touchMove', at(0, -60)); await until(host, (g, t) => g.m.mainOf(t).speed > 3, 'straight on', team);
    assert.ok(Math.abs((await faces())[0] - t1) < 0.05, `${d} ${v}: up is straight on`);
    await touch(p, 'touchEnd', []); await until(host, (g, t) => Math.abs(g.m.mainOf(t).speed) < 0.01, 'let go', team);
  }
  await see(p, (g) => { g.viewer.show('3d'); g.viewer.choose('follow'); }); await there(p, 'follow');
  // a squad is sent to the place that was tapped
  await p.locator('[data-squad="1"]').tap(); await p.waitForTimeout(300);
  const to = await see(p, (g) => g.viewer.toWorld(innerWidth / 2 + 60, 170));
  if (to) { await p.touchscreen.tap(await p.evaluate(() => innerWidth / 2 + 60), 170); await p.waitForTimeout(300); assert.ok(p.sent.some((t) => /"k":"(ground|unit)"/.test(t)), 'an order from the 3D picture'); }
  // back to the map in the same camera, and out of first person to following
  await camera(p, 'fixed'); await p.locator('#b-look').tap();
  assert.deepEqual(await see(p, (g) => [g.viewer.in3d, g.viewer.view]), [false, 'fixed']); assert.equal(await p.isVisible('#view3d'), false);
  await camera(p, 'first'); await there(p, 'first'); assert.equal(await p.textContent('#b-look'), '2D');
  await p.locator('#b-look').tap(); assert.deepEqual(await see(p, (g) => [g.viewer.in3d, g.viewer.view]), [false, 'follow']);
  await p.locator('#b-look').tap(); await there(p, 'follow');
  assert.ok(p.sent.every((t) => !/camera|3d|2d|global|fixed|first/.test(t)), 'the host is not told');
  step(`${mode}, team ${team}: 2D and 3D on the phone in every camera, two fingers, orders`);
}

await finish(async () => {
  for (const [mode, name] of [['pvn', 'Player v NPC'], ['pvs', 'Player v SLAI'], ['pvp', 'Player v Player']]) {
    const host = await openHost({ '#m-map': 'plains' }), code = await codeOf(host), size = { width: 667, height: 375 }, phones = [await openPhone(host, 'Ada', undefined, patient)];
    if (mode === 'pvp') phones.push(await openPhone(host, 'Bo', size, patient));
    for (const p of phones) { p.sent = []; p.on('websocket', (w) => w.on('framesent', (f) => p.sent.push(String(f.payload)))); }
    await join(phones[0], code); await phones[0].getByRole('button', { name: new RegExp(name) }).tap();
    if (phones[1]) { await join(phones[1], code); await phones[1].getByText('You are Red').waitFor(); }
    await host.waitForTimeout(300);
    const choice = mode === 'pvp' ? '#l-look' : '#m-view';
    assert.ok(await host.isVisible(choice), 'the host chooses 2D or 3D in the lobby'); await shot(host, `${mode}-lobby`);
    await host.selectOption(choice, '3d'); await host.waitForTimeout(200);
    await ready(...phones); await start(host, ...phones); await heal(host);
    await until(host, (g) => g.is3D, 'the host begins in 3D'); await host.waitForTimeout(700); await shot(host, `${mode}-host-3d`);
    assert.ok(await host.isVisible('#v-mode')); await host.click('#v-mode'); assert.equal(await game(host, (g) => g.is3D), false);
    assert.match(await host.textContent('#v-mode'), /3D/);
    step(`${mode}: the host's screen offers 3D in the lobby and in the match`);
    for (const [i, p] of phones.entries()) await play(host, p, i, mode);
    const [ada] = phones;
    await ada.reload(); await ada.waitForFunction(() => window.__gangupPhone?.time.newest); await there(ada, 'follow'); // remembered
    if (mode === 'pvn') {
      await ada.evaluate(() => { window.__pace = 1; const v = __gangupPhone.viewer; v.show('2d', false); v.first.dispose(); v.first = null; v.show('3d', false); });
      await wait(ada, (g) => g.viewer.without !== '' && !g.viewer.in3d, 'too slow: given up');
      assert.equal(await ada.isVisible('#b-look'), false);
      await ada.locator('#b-view').tap(); await ada.locator('#views').getByText(/draws only \d+ pictures/).waitFor(); await shot(ada, 'slow');
      await button(ada, 'Use 3D anyway').tap(); await there(ada, 'follow'); await ada.waitForTimeout(9000);
      assert.equal(await see(ada, (g) => g.viewer.in3d), true, 'and it stays, since the player wants it');
      step('a phone that is too slow is told why, and may have 3D all the same');
    }
    for (const p of phones) await p.context().close();
    await host.context().close(); await new Promise((ok) => setTimeout(ok, 900));
  }
});
