/** The whole way in real browsers: one host page and touch phones, from the code to the rematch, in all three modes. Needs Playwright with Chromium (not part of the game's own
 *  packages): `npm i --no-save playwright && npx playwright install chromium`, then `npm run test:e2e`. Pictures go to the folder named by E2E_SHOTS. */
import assert from 'node:assert/strict';
import { browser, button, codeOf, errors, finish, game, inMatch, join, listen, middle, news, openHost, openPhone, port, ready, shot, start, step, touch, until } from './lib.mjs';

await finish(async () => {
  // ================================================================ PvP
  let host = await openHost({ '#m-map': 'plains' });
  const code = await codeOf(host), ada = await openPhone(host, 'Ada'), bo = await openPhone(host, 'Bo', { width: 568, height: 320 });
  await join(ada, code === 'ZZZ2' ? 'ZZZ3' : 'ZZZ2');
  await ada.getByText('That code is not right').waitFor();
  await join(ada, code.toLowerCase());
  await button(ada, 'Ready').waitFor({ state: 'detached' });
  assert.equal(await ada.getByRole('button', { name: 'Ready' }).count(), 0, 'no Ready before a mode is chosen');
  await ada.getByRole('button', { name: /Player v Player/ }).tap();
  await ada.getByText('waiting for the second phone').waitFor();
  await join(bo, code);
  await bo.getByText('You are Red').waitFor();
  const cy = await openPhone(host, 'Cy');
  await join(cy, code);
  await cy.getByText('This match is full.').waitFor();
  await cy.context().close();
  step('joining: wrong code, lower case, first phone chooses the mode, second is Red, a third finds it full');

  await host.selectOption('#l-view', 'shared');
  for (const p of [ada, bo]) await p.getByText('only what both teams see').waitFor();
  for (const id of ['#m-diff', '#m-url', '#m-fog', '#m-mode', '#m-follow', '#m-view']) assert.equal(await host.isVisible(id), false, `${id} does not apply to PvP`);
  for (const id of ['#m-map', '#m-seed', '#m-light', '#m-quality']) assert.equal(await host.isVisible(id), true, id);
  for (const p of [ada, bo]) assert.equal(await p.locator('input[type=range], select, audio, video, [data-audio]').count(), 0, 'no audio or control settings on a phone');
  await shot(host, '1-lobby'); await shot(ada, '1-lobby-phone');
  await ready(ada, bo);
  await host.selectOption('#l-view', 'all');
  await button(ada, 'Ready').waitFor();
  await host.selectOption('#l-view', 'shared');
  await button(bo, 'Ready').waitFor();
  await ready(ada, bo);
  await start(host, ada, bo);
  step('the lobby shows both players the view before Ready, a change asks again, and only what applies can be set');

  assert.deepEqual(await game(host, (g) => [g.view.neutral, g.m.config.humanTeams, g.directors.length, g.is3D || g.view3d === null]), ['shared', [0, 1], 0, true]);
  await until(host, (g) => g.is3D, '3D is the default');
  for (const id of ['#v-person', '#v-main', '#follow']) assert.equal(await host.isVisible(id), false, `${id} on the shared screen`);
  await host.keyboard.press('p');
  await host.keyboard.down('w'); await host.waitForTimeout(200); await host.keyboard.up('w');
  assert.deepEqual(await game(host, (g) => [g.view3d.first, g.m.teams[0].controls.throttle, g.ctl]), [false, 0, null], 'the host\'s keys do not play');
  // the window loses the focus: the match goes on
  await host.evaluate(() => window.dispatchEvent(new Event('blur')));
  const t0 = await game(host, (g) => g.m.tick);
  await until(host, (g, t) => g.m.tick > t + 20 && !g.paused, 'the match goes on without the focus', t0);
  step('the host screen: 3D, nobody to follow, no first person, its keys and focus do not matter');

  // ---------------------------------------------------------------- every finger at once
  const s = await middle(ada, '#stick'), f = await middle(ada, '#b-fire'), x0 = await game(host, (g) => g.m.mainOf(0).x);
  await touch(ada, 'touchStart', [{ ...s, id: 1 }]);
  await touch(ada, 'touchMove', [{ x: s.x, y: s.y - 65, id: 1 }]);
  await touch(ada, 'touchStart', [{ x: s.x, y: s.y - 65, id: 1 }, { ...f, id: 2 }]);
  await touch(ada, 'touchMove', [{ x: s.x + 22, y: s.y - 62, id: 1 }, { ...f, id: 2 }]);
  await until(host, (g) => { const a = g.m.mainOf(0); return g.m.teams[0].controls.throttle > 0.9 && a.theta > 0.25 && a.theta < 0.45 && a.stats.shots >= 2; }, 'driving, turning and firing together');
  await touch(ada, 'touchMove', [{ x: s.x, y: s.y - 110, id: 1 }, { ...f, id: 2 }]);
  await until(host, (g) => g.m.teams[0].sprint, 'pushed beyond its edge the stick sprints');
  await ada.waitForFunction(() => /^SPRINT [0-4]\.\d s$/.test(document.getElementById('h-sprint').textContent));
  await touch(ada, 'touchEnd', [{ x: s.x, y: s.y - 110, id: 1 }]);
  await touch(ada, 'touchEnd', []);
  await until(host, (g) => g.m.teams[0].controls.throttle === 0 && !g.m.teams[0].sprint && Math.abs(g.m.mainOf(0).speed) < 0.01, 'letting go stops');
  assert.notEqual(await game(host, (g) => g.m.mainOf(0).x), x0);
  await ada.locator('#b-switch').tap();
  await until(host, (g) => g.m.mainOf(0).mode === 'sword', 'the sword');
  await ada.locator('#b-thrust').waitFor();
  await ada.locator('#b-thrust').tap();
  await until(host, (g) => g.m.mainOf(0).lastSwordAttempt > 0, 'a thrust');
  await ada.locator('#b-switch').tap(); await until(host, (g) => g.m.mainOf(0).mode === 'rifle', 'back to the rifle');
  await ada.locator('#b-reload').tap(); await until(host, (g) => g.m.mainOf(0).reloadEnd > 0 || g.m.mainOf(0).mag === 10, 'reloading');
  await ada.locator('#b-stance').tap(); await until(host, (g) => g.m.teams[0].stance === 'offensive', 'the stance');
  step('several fingers at once drive, turn and fire; sprint, sword, thrust, reload and stance work by touch');

  // ---------------------------------------------------------------- squads
  const at = (p, w) => p.evaluate((q) => __gangupPhone.map.toScreen(q[0], q[1]), w), tapAt = async (p, w) => { const q = await at(p, w); await p.touchscreen.tap(q.x, q.y); };
  await ada.locator('#b-select').tap();
  const box = await ada.evaluate(() => { const u = __gangupPhone.time.newest.u.filter((v) => !v[1]).map((v) => __gangupPhone.map.toScreen(v[2], v[3])); return [Math.min(...u.map((q) => q.x)) - 14, Math.min(...u.map((q) => q.y)) - 14, Math.max(...u.map((q) => q.x)) + 14, Math.max(...u.map((q) => q.y)) + 14]; });
  await touch(ada, 'touchStart', [{ x: box[0], y: Math.max(box[1], 98), id: 1 }]);
  for (let i = 1; i <= 5; i++) await touch(ada, 'touchMove', [{ x: box[0] + ((box[2] - box[0]) * i) / 5, y: Math.max(box[1], 98) + ((box[3] - Math.max(box[1], 98)) * i) / 5, id: 1 }]);
  await shot(ada, '2-box');
  await touch(ada, 'touchEnd', []);
  await until(host, (g) => g.players[0].ctl.selection.size >= 2, 'a box selects soldiers');
  await ada.locator('[data-squad="3"]').tap();
  await until(host, (g) => g.m.teams[0].squads[2].members.length >= 2 && g.players[0].ctl.selectedSquad === 3, 'a tap on a number makes that squad');
  const goal = await ada.evaluate(() => { const m = __gangupPhone.time.newest.u.find((u) => u[1]); return [m[2] + 1, m[3] + 5]; });
  await tapAt(ada, goal);
  await until(host, (g, w) => { const q = g.m.teams[0].squads[2].move; return q.kind === 'Move' && Math.hypot(q.x - w[0], q.y - w[1]) < 1; }, 'a tap on the ground moves the squad', goal);
  const menu = async (name) => { if (!(await ada.isVisible('#orders'))) await ada.locator('#b-orders').tap(); await ada.locator('#orders').getByRole('button', { name, exact: true }).tap(); };
  await menu('Harass'); await until(host, (g) => g.m.teams[0].squads[2].doctrine === 'Harass', 'doctrine');
  await menu('Spread'); await until(host, (g) => g.m.teams[0].squads[2].formation === 'Spread', 'formation');
  await shot(ada, '3-orders');
  await menu('Hold'); await until(host, (g) => g.m.teams[0].squads[2].move.kind === 'Hold', 'hold');
  await menu('Rally'); await tapAt(ada, goal); await until(host, (g, w) => g.m.teams[0].squads[2].rally && Math.hypot(g.m.teams[0].squads[2].rally.x - w[0], g.m.teams[0].squads[2].rally.y - w[1]) < 1, 'rally point', goal);
  await menu('Follow'); await ada.getByText('Tap the ally to follow').waitFor();
  await tapAt(ada, await ada.evaluate(() => __gangupPhone.time.newest.u.find((u) => u[1]).slice(2, 4)));
  await until(host, (g) => g.m.teams[0].squads[2].move.kind === 'Follow', 'follow');
  await menu('Leader'); await ada.getByText('Tap a member to lead').waitFor();
  const lead = await ada.evaluate(() => { const st = __gangupPhone.time.newest, q = st.q[2]; return st.u.find((u) => u[8] === 3 && u[0] !== q.l).slice(2, 4); }), was = await game(host, (g) => g.m.teams[0].squads[2].leader);
  await tapAt(ada, lead); await until(host, (g, w) => g.m.teams[0].squads[2].leader !== w, 'leader', was);
  // zoom out with two fingers, look around, and back
  const zoom = await ada.evaluate(() => __gangupPhone.map.scale);
  await touch(ada, 'touchStart', [{ x: 300, y: 200, id: 1 }, { x: 460, y: 200, id: 2 }]);
  for (let i = 1; i <= 8; i++) await touch(ada, 'touchMove', [{ x: 300 + i * 8, y: 200 + i * 4, id: 1 }, { x: 460 - i * 4, y: 200 + i * 4, id: 2 }]);
  await touch(ada, 'touchEnd', []);
  assert.ok(await ada.evaluate((z) => __gangupPhone.map.scale < z * 0.8 && __gangupPhone.map.away, zoom));
  await ada.locator('#b-main').tap();
  assert.equal(await ada.evaluate(() => __gangupPhone.map.away), false);
  step('squads: box, number, move, doctrine, formation, hold, rally, follow, leader; pinch, look around, back to the Main');

  // ---------------------------------------------------------------- the two meet
  await game(host, (g) => { const m = g.m, put = (a, x, y, t) => { a.x = a.px = x; a.y = a.py = y; a.theta = t; }; put(m.mainOf(0), 40, 36, 0); put(m.mainOf(1), 60, 36, Math.PI); m.soldiers(0).forEach((a, i) => put(a, 37, 32 + i * 2, 0)); m.soldiers(1).forEach((a, i) => put(a, i ? 63 : 58, 30 + i * 3, Math.PI)); });
  await ada.waitForFunction(() => __gangupPhone.time.at(performance.now()).seen.some((u) => u[1])); // drawn, not only received
  await ada.waitForTimeout(700); // the map has turned with the Main
  const target = await ada.evaluate(() => __gangupPhone.time.newest.e.find((u) => u[1]).slice(2, 4));
  await tapAt(ada, target);
  await until(host, (g) => g.m.teams[0].squads[2].target.id === g.m.teams[1].mainId, 'a tap on an enemy in sight makes it the target');
  await shot(host, '4-shared-3d'); await shot(ada, '4-fight-ada'); await shot(bo, '4-fight-bo');
  await host.keyboard.press('t'); await host.waitForTimeout(300); await shot(host, '4-shared-2d'); await host.keyboard.press('t');
  const text = await host.evaluate(() => document.getElementById('app').innerText);
  assert.ok(/Ada v Bo/.test(text) && !/HP|Soldiers|soldiers|STREAK|Streak|wave|Squad/i.test(text.replace(/Shared sight.*/g, '')), `the shared screen's text: ${text}`);
  await game(host, (g) => { const m = g.m; m.live.forEach((a, i) => { a.hp = a.hpMax; a.x = a.px = a.team ? 90 : 10; a.y = a.py = 8 + (i % 30) * 1.5; }); }); // apart again, or the soldiers end the match
  step('an enemy in sight can be made the target; the shared screen shows names and time, and no health, numbers or orders');

  // ---------------------------------------------------------------- pause, hidden host, lost connection, reload
  await host.keyboard.press('Space');
  for (const p of [ada, bo]) await p.getByText('The host paused the match.').waitFor();
  const frozen = await game(host, (g) => g.m.tick);
  await host.waitForTimeout(400);
  assert.equal(await game(host, (g) => g.m.tick), frozen);
  await host.locator('#p-seats details').first().locator('summary').click();
  await host.locator('#p-seats [data-team="0"] [data-control=side]').selectOption('right');
  await host.locator('#p-seats [data-team="0"] [data-control=size]').selectOption('l');
  await ada.waitForFunction(() => document.body.classList.contains('lefty') && document.documentElement.style.getPropertyValue('--k') === '1.2');
  assert.equal(await bo.evaluate(() => document.body.classList.contains('lefty')), false);
  await host.click('#p-resume');
  await until(host, (g, t) => g.m.tick > t, 'the match goes on', frozen);
  step('the host pauses, sets one player\'s controls and goes on');

  await host.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await ada.getByText('The big screen is not visible').waitFor();
  await host.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
  await host.click('#p-resume');
  await ada.getByText('The big screen is not visible').waitFor({ state: 'hidden' });
  step('a hidden host window pauses and says why');

  const st = await middle(bo, '#stick');
  await touch(bo, 'touchStart', [{ ...st, id: 1 }]); await touch(bo, 'touchMove', [{ x: st.x, y: st.y - 60, id: 1 }]);
  await until(host, (g) => g.m.teams[1].controls.throttle > 0, 'Bo drives');
  await bo.context().setOffline(true);
  await bo.evaluate(() => { const w = __gangupPhone.link.ws; w.send = () => {}; w.onmessage = null; }); // the emulated network does not cut an open WebSocket: from here on nothing comes through
  const cut = Date.now();
  await until(host, (g) => g.m.teams[1].controls.throttle === 0, 'the stick is released');
  const released = Date.now() - cut;
  await ada.getByText('Bo lost the connection').waitFor({ timeout: 8000 });
  assert.match(await host.textContent('#p-why'), /Bo lost the connection/);
  assert.equal(await host.isDisabled('#p-resume'), true);
  assert.equal(await host.isVisible('#p-free'), false, 'not before a minute');
  await shot(host, '5-missing');
  await touch(bo, 'touchEnd', []);
  await bo.context().setOffline(false);
  await bo.reload();
  await inMatch(bo);
  assert.equal(await bo.evaluate(() => __gangupPhone.room.team), 1);
  await ada.getByText('The match goes on in').waitFor();
  await until(host, (g) => !g.paused, 'it goes on by itself');
  step(`a lost connection lets go of the controls (${released} ms with everything around it), pauses, names who is missing; a reload returns to the same seat`);

  // ---------------------------------------------------------------- what was sent, and the end
  const map = await game(host, (g) => g.m.arena.id);
  for (const p of [ada, bo]) for (const t of p.received) assert.ok(!t.includes(map) || t.includes('"info"'), 'the layout is not named');
  assert.ok(news(ada, 's').every((m) => Object.keys(m).join() === 't,k,c,m,u,e,l,q,s,p,w,g,h'));
  await bo.locator('#b-menu').tap(); await button(bo, 'Surrender').tap(); await bo.getByText('Give up the match?').waitFor(); await button(bo, 'Surrender').tap();
  await ada.getByText('Victory').waitFor(); await bo.getByText('Defeat').waitFor();
  await host.waitForSelector('#result:not(.hidden)');
  assert.equal(await host.textContent('#r-title'), 'Ada wins');
  const replay = await game(host, (g) => JSON.parse(JSON.stringify(g.m.replay)));
  assert.equal(replay.version, 2);
  assert.deepEqual([...new Set(replay.inputs.map((i) => i.team))].sort(), [0, 1]);
  await shot(host, '6-result'); await shot(ada, '6-result-phone');
  // straight into the next match: by the host at once, then because both players ask for it; no lobby, no code
  const seated = () => Promise.all([ada, bo].map((p) => p.evaluate(() => [__gangupPhone.room.team, __gangupPhone.room.match, document.body.classList.contains('playing')])));
  const fresh = (n) => host.waitForFunction((k) => { const g = window.__gangup.game; return g.opts.phones.match === k && !g.m.result.over && g.m.tick > 5; }, n);
  const nth = (await seated())[0][1], both = await game(host, (g) => [g.is3D, g.view.neutral]), giveUp = async () => { await bo.locator('#b-menu').tap(); await button(bo, 'Surrender').tap(); await button(bo, 'Surrender').tap(); await host.waitForSelector('#result:not(.hidden)'); };
  await host.click('#r-again'); await fresh(nth + 1);
  assert.deepEqual(await seated(), [[0, nth + 1, true], [1, nth + 1, true]]); assert.deepEqual([await host.isVisible('#lobby'), await host.isVisible('#result')], [false, false]);
  for (const p of [ada, bo]) assert.equal(await p.isVisible('#cover'), false, 'the result is gone');
  await until(host, (g, w) => g.is3D === w[0] && g.view.neutral === w[1], 'the same view', both);
  await giveUp();
  await button(ada, 'Leave').tap(); await ada.getByText('you need the code again').waitFor(); await button(ada, 'No, stay').tap();
  await button(ada, 'Play again').tap(); await ada.getByText('Waiting for Bo').waitFor(); await bo.getByText('Ada wants to play again').waitFor(); await host.getByText('Ada wants to play again').waitFor();
  await shot(host, '6-again'); await shot(bo, '6-again-phone');
  await button(bo, 'Play again').tap(); await fresh(nth + 2);
  assert.deepEqual(await seated(), [[0, nth + 2, true], [1, nth + 2, true]]);
  await giveUp();
  step('playing again: the host starts it, or both players ask for it; same seats, no lobby, no code; leaving asks first');
  await host.click('#r-lobby');
  for (const p of [ada, bo]) await button(p, 'Ready').waitFor();
  await host.click('#l-swap');
  await ada.getByText('You are Red').waitFor();
  await host.selectOption('#l-view', 'all');
  await ready(ada, bo);
  await start(host, ada, bo);
  assert.deepEqual(await game(host, (g) => [g.view.neutral, g.view.name(0), g.view.name(1), g.m.tick < 900]), ['all', 'Bo', 'Ada', true]);
  await until(host, (g) => g.is3D, '3D');
  await host.waitForTimeout(500); await shot(host, '7-everything');
  assert.match(await host.innerText('#t-duel'), /Bo[\s\S]*Ada/);
  await ada.evaluate(() => (document.fullscreenElement ? document.exitFullscreen() : null));
  await ada.setViewportSize({ width: 360, height: 740 }); await ada.getByText('Turn your phone').waitFor(); await shot(ada, '7-portrait'); await ada.setViewportSize({ width: 740, height: 360 });
  step('surrender, result, a replay with both players, a rematch with swapped sides and the other view; portrait asks to turn the phone');

  // ---------------------------------------------------------------- a player who does not come back
  const oldCode = await codeOf(host);
  await ada.context().close();
  await bo.getByText('Ada lost the connection').waitFor();
  await host.waitForTimeout(2300);
  await game(host, (g) => { g.opts.phones.link.away = () => 61; });
  await host.click('#p-free');
  await host.waitForFunction((old) => /^Code [A-Z2-9]{4}$/.test(document.getElementById('p-title').textContent) && !document.getElementById('p-title').textContent.endsWith(old), oldCode);
  await shot(host, '7-free-seat');
  const dee = await openPhone(host, 'Dee'), tick = await game(host, (g) => g.m.tick);
  await join(dee, (await host.textContent('#p-title')).slice(5));
  await inMatch(dee);
  await until(host, (g, t) => g.m.tick > t + 10 && g.view.name(1) === 'Dee', 'the match goes on with the new player', tick);
  await touch(dee, 'touchStart', [{ ...(await middle(dee, '#b-fire')), id: 1 }]);
  await until(host, (g) => g.m.mainOf(1).stats.shots > 0, 'who plays Red now');
  await touch(dee, 'touchEnd', []);
  step('a seat given to a new phone: a new code, the same match, the same side');

  await host.keyboard.press('Escape'); await host.click('#p-end');
  await dee.getByText('The host ended the match.').waitFor();
  await host.click('#l-close');
  for (const p of [dee, bo]) await p.getByText('The host has closed GangUP').waitFor();
  assert.equal(await host.isVisible('#menu'), true);
  assert.equal(await host.isVisible('#m-form #m-mode'), true, 'the menu has its options back');
  step('the host ends the match and closes: the phones say so');

  // ================================================================ PvN and PvS
  for (const [mode, name, view] of [['pvn', 'Player v NPC', '2d'], ['pvs', 'Player v SLAI', '3d']]) {
    await host.waitForTimeout(900);
    await host.selectOption('#m-view', view);
    await host.click('#m-phones');
    await host.waitForFunction((old) => { const c = document.getElementById('l-code').textContent; return c.length === 4 && c !== old && document.getElementById('l-url').textContent.startsWith('http'); }, await codeOf(host));
    const cleo = await openPhone(host, 'Cleo');
    await join(cleo, await codeOf(host));
    await cleo.getByRole('button', { name: new RegExp(name) }).tap();
    await host.waitForFunction((n) => document.getElementById('l-mode').textContent === n, name);
    assert.deepEqual([await host.isVisible('#m-diff'), await host.isVisible('#m-view'), await host.isVisible('#l-view'), await host.isVisible('#m-url')], [true, true, false, mode === 'pvs']);
    await ready(cleo);
    await start(host, cleo);
    assert.deepEqual(await game(host, (g) => [g.view.player, g.view.neutral, g.directors.length, g.directors[0].team, g.directors[0].cfg.mode]), [0, null, 1, 1, mode === 'pvn' ? 'baseline' : 'slai']);
    if (view === '3d') await until(host, (g) => g.is3D, '3D');
    const c = await middle(cleo, '#stick'), before = await game(host, (g) => [g.m.mainOf(0).x, g.m.mainOf(0).y]);
    await touch(cleo, 'touchStart', [{ ...c, id: 1 }]); await touch(cleo, 'touchMove', [{ x: c.x - 60, y: c.y, id: 1 }]); await cleo.waitForTimeout(400);
    await touch(cleo, 'touchMove', [{ x: c.x, y: c.y - 62, id: 1 }]);
    await until(host, (g, b) => Math.hypot(g.m.mainOf(0).x - b[0], g.m.mainOf(0).y - b[1]) > 1.5, 'Green drives', before);
    await touch(cleo, 'touchEnd', []);
    await until(host, (g) => g.m.tick > 400 && g.directors[0].stats.decisions > 2, 'Red decides');
    if (mode === 'pvs') assert.ok(await game(host, (g) => g.directors[0].stats.ok > 0), 'SLAI answers');
    await shot(host, `8-${mode}`); await shot(cleo, `8-${mode}-phone`);
    await cleo.locator('#b-menu').tap(); await button(cleo, 'Surrender').tap(); await button(cleo, 'Surrender').tap();
    await cleo.getByText('Defeat').waitFor();
    await host.waitForSelector('#result:not(.hidden)');
    assert.equal(await host.textContent('#r-title'), 'Defeat');
    if (mode === 'pvn') await button(cleo, 'Play again').tap(); else await host.click('#r-again');
    await host.waitForFunction(() => !window.__gangup.game.m.result.over);
    await until(host, (g) => g.m.tick > 30 && !g.m.result.over, 'the rematch runs');
    // the host page goes away in the middle of the match
    if (mode === 'pvs') { await host.close(); await cleo.getByText('The host has closed GangUP').waitFor(); }
    else { await host.keyboard.press('Space'); await host.click('#p-quit'); await cleo.getByText('The host has closed GangUP').waitFor(); }
    await cleo.context().close();
    step(`${name}: joined, played, lost, played again, and the host went away`);
  }

  // ================================================================ the modes without phones are as they were
  host = await (await browser.newContext({ viewport: { width: 1100, height: 640 } })).newPage();
  listen(host, 'alone');
  await host.goto(`http://127.0.0.1:${port}/`);
  for (const mode of ['slai', 'baseline', 'spectate', 'selfplay']) {
    await host.selectOption('#m-mode', mode);
    await host.click('#m-start');
    await host.keyboard.down('w'); await host.keyboard.down('Shift');
    await until(host, (g) => g.m.tick > 60, mode);
    const watching = mode === 'spectate' || mode === 'selfplay';
    assert.deepEqual(await game(host, (g) => [g.ctl === null, g.players.length, g.view.neutral, g.m.replay.version, g.ctl ? g.m.teams[0].sprint : null]), [watching, 0, null, 1, watching ? null : true], mode);
    await host.keyboard.up('w'); await host.keyboard.up('Shift');
    assert.equal(await host.isVisible('#follow'), watching);
    await host.evaluate(() => window.dispatchEvent(new Event('blur')));
    await until(host, (g) => g.paused, 'without phones a lost focus still pauses');
    assert.equal(await host.isVisible('#p-end'), false);
    await host.click('#p-quit');
  }
  step('the four modes on the computer still start, play and pause as before');
});
