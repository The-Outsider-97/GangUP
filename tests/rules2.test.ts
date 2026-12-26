/** The rules added to the GDD (versions 2 and 3): the richer supply, the Main's presence, sprinting and its price, computer players and the crate, and the lights of a unit that backs up. Replays from before keep the old rules (tests/phones.test.ts plays one). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { buildObservation } from '../src/ai/observation.js';
import { FETCH, scriptedPolicy } from '../src/ai/scripted.js';
import { HumanController } from '../src/client/controller.js';
import { buildHudModel } from '../src/client/hudModel.js';
import { MatchView } from '../src/client/view.js';
import { containerSizes } from '../src/client/view3d/covers.js';
import { FrameBuilder } from '../src/client/view3d/frame.js';
import { FollowCamera } from '../src/client/view3d/camera.js';
import { LAMP } from '../src/client/view3d/lightfield.js';
import { checkPack } from '../src/client/view3d/models.js';
import { applyHit, auraOf } from '../src/engine/combat.js';
import { MAIN, MAX_SOLDIERS, RIFLE, RULES, SOLDIER, SPREAD_DEG, deg } from '../src/engine/constants.js';
import { Match } from '../src/engine/match.js';
import { playReplay, readReplay, replayMatch } from '../src/engine/replay.js';
import type { Actor, GameEvent, Team } from '../src/engine/types.js';
import { clearSoldiers, fingerprint, put, stepN } from './helpers.js';

const mk = (seed: number, rules?: 1 | 2 | 3): Match => new Match({ seed, humanTeam: 0, ...(rules ? { rules } : {}) });

/** The Main of `team` drives onto a crate; what it got. */
function collect(seed: number, set: (a: Actor, m: Match) => void = () => {}, team: Team = 0, rules?: 1 | 2): { m: Match; a: Actor; e?: GameEvent; before: number } {
  const m = mk(seed, rules), a = m.mainOf(team);
  let e: GameEvent | undefined;
  m.listeners.push((x) => { if (x.type === 'pickupTaken') e = x; });
  a.mag = 3; a.reserve = 4; a.hp = 40; a.shield = 5; a.lastCombatTick = 1e9; // no regeneration in between
  set(a, m);
  m.pickup = { x: 50, y: 30, spawnedAt: 0 };
  put(a, 50, 30);
  const before = m.soldiers(team).length;
  m.step();
  return { m, a, e: e as GameEvent | undefined, before };
}

test('the supply gives ammunition, 1 to 3 soldiers and 20 to 35 % of full health and shield; every amount occurs, and the seed decides', () => {
  const soldiers = new Map<number, number>(), percents = new Set<number>();
  for (let seed = 0; seed < 300; seed++) {
    const { m, a, e, before } = collect(seed, undefined, (seed % 2) as Team);
    assert.ok(e && m.pickup === null);
    if (!e) return;
    assert.ok(e.percent >= 20 && e.percent <= 35 && Number.isInteger(e.percent));
    assert.equal(e.gain, 20);
    assert.equal(a.mag + a.reserve, 27);
    assert.ok(Math.abs(a.hp - (40 + e.percent)) < 1e-9);
    assert.ok(Math.abs(a.shield - (5 + (MAIN.shield * e.percent) / 100)) < 1e-9);
    assert.equal(m.soldiers(a.team).length - before, e.soldiers);
    soldiers.set(e.soldiers, (soldiers.get(e.soldiers) ?? 0) + 1);
    percents.add(e.percent);
  }
  assert.deepEqual([...soldiers.keys()].sort(), [1, 2, 3]);
  assert.ok([...soldiers.values()].every((n) => n > 70), JSON.stringify([...soldiers]));
  assert.ok(percents.has(20) && percents.has(35) && percents.size === 16);
  assert.deepEqual(collect(7).e, collect(7).e);
});

test('the supply never goes over a limit, comes in the own zone, and is left alone when it would give nothing', () => {
  const full = collect(3, (a) => { a.hp = 95; a.shield = 24; a.mag = 10; a.reserve = 35; });
  assert.deepEqual([full.a.hp, full.a.shield, full.a.mag + full.a.reserve, full.e?.gain], [MAIN.hp, MAIN.shield, RIFLE.main.carry, 5]);
  const crowd = (m: Match, n: number): void => { while (m.soldiers(0).length < n) m.createSoldier(0, 4 + (m.soldiers(0).length % 9), 7 + m.soldiers(0).length * 0.9, 0); };
  assert.equal(collect(3, (_, m) => crowd(m, MAX_SOLDIERS - 1)).m.soldiers(0).length, MAX_SOLDIERS);
  const nothing = (a: Actor, m: Match): void => { crowd(m, MAX_SOLDIERS); a.hp = 100; a.shield = 25; a.mag = 10; a.reserve = 40; };
  assert.equal(collect(3, nothing).e, undefined);
  assert.ok(collect(3, (a, m) => { nothing(a, m); a.hp = 99; }).e, 'but for one point of health it is taken');
  const { m } = collect(3), z = m.arena.zones[0];
  assert.ok(m.soldiers(0).slice(4).every((s) => s.x >= z.x0 && s.x <= z.x1 && s.y >= z.y0 && s.y <= z.y1));
  const old = collect(3, undefined, 0, 1);
  assert.deepEqual([old.a.hp, old.a.shield, old.e?.gain, old.e?.soldiers, old.m.soldiers(0).length], [40, 5, 20, undefined, 4], 'the old rules: ammunition only');
});

test('the Main\'s presence: 6 m, 7 m, own soldiers only, only while it lives', () => {
  const m = mk(1), main = m.mainOf(0), [s] = m.soldiers(0), [foe] = m.soldiers(1);
  put(main, 40, 30);
  const at = (d: number, who = s): (number | null)[] => { put(who, 40 + d, 30); const r = auraOf(m, who); return [r?.shield ?? null, r?.spread ?? null]; };
  assert.deepEqual([at(1), at(6), at(6.01), at(7), at(7.01)], [[1.2, 0.5], [1.2, 0.5], [1.1, 0.8], [1.1, 0.8], [null, null]]);
  assert.deepEqual(at(1, foe), [null, null]);
  assert.equal(auraOf(m, main), null, 'not for the Main itself');
  main.alive = false;
  assert.deepEqual(at(1), [null, null]);
  for (const rules of [2, 3] as const) { const q = mk(1, rules), [t] = q.soldiers(0); put(t, q.mainOf(0).x + 5.5, q.mainOf(0).y); assert.equal(auraOf(q, t)?.shield, 1.1, 'until version 3 the inner ring ended at 5 m'); }
  const old = mk(1, 1), o = old.soldiers(0)[0];
  put(o, old.mainOf(0).x + 1, old.mainOf(0).y);
  assert.equal(auraOf(old, o), null);
});

test('the Main\'s presence: a shield takes 20 or 10 % more before it is gone, and the spread is halved or a fifth smaller', () => {
  const m = mk(1), main = m.mainOf(0), [s] = m.soldiers(0), foe = m.mainOf(1);
  /** damage from behind that just empties the shield */
  const takes = (d: number): number => {
    put(main, 40, 30); put(s, 40 + d, 30, 0);
    let sum = 0;
    s.shield = SOLDIER.shield; s.hp = 30;
    while (s.shield > 1e-9) { applyHit(m, foe, s, 0.001, s.x - 5, s.y, 'rifle'); sum += 0.001; }
    return sum;
  };
  const alone = takes(12);
  assert.ok(Math.abs(takes(3) / alone - 1.2) < 0.001 && Math.abs(takes(6.5) / alone - 1.1) < 0.001);
  const widest = (d: number): number => {
    const q = mk(5), a = q.soldiers(0)[0];
    clearSoldiers(q);
    a.alive = true; a.hp = 30; q.live.push(a);
    let max = 0;
    q.listeners.push((e) => { if (e.type === 'shot') max = Math.max(max, Math.abs(Math.atan2(e.y1 - e.y0, e.x1 - e.x0))); });
    for (let i = 0; i < 400; i++) { put(q.mainOf(0), 60, 57 - d); put(a, 60, 57, 0); a.speed = 0; a.throttle = a.turn = 0; a.ai.nextThink = 1e9; a.mag = 6; a.nextFireTick = 0; a.reloadEnd = -1; a.wantFire = true; q.step(); }
    return max;
  };
  const free = widest(12), still = deg(SPREAD_DEG.soldierStill);
  assert.ok(free > still * 0.95 && free <= deg(SPREAD_DEG.soldierMoving) + 1e-9);
  assert.ok(Math.abs(widest(3) / free - 0.5) < 0.03 && Math.abs(widest(6.5) / free - 0.8) < 0.03);
});

test('sprint: Shift is half as fast again, forward only, brakes instead of stopping dead, and a replay repeats it', () => {
  const no = { shift: true, ctrl: false }, m = mk(2), c = new HumanController(m, 0), a = m.mainOf(0), seen: number[] = [];
  put(a, 8, 57, 0);
  const go = (n: number): number => { for (let i = 0; i < n; i++) { c.onTick(); m.step(); seen.push(a.speed); } return a.speed; };
  c.keyDown('ShiftLeft', no);
  assert.equal(go(5), 0, 'Shift alone drives nowhere');
  c.keyDown('KeyW', no);
  assert.ok(Math.abs(go(60) - MAIN.forward * MAIN.sprint) < 1e-9);
  c.keyUp('ShiftLeft');
  assert.ok(go(1) > MAIN.forward);
  assert.ok(Math.abs(go(30) - MAIN.forward) < 1e-9);
  c.keyDown('ShiftRight', no); go(30); c.releaseAll();
  assert.ok(Math.abs(go(60)) < 1e-9);
  c.keyDown('KeyS', no); c.keyDown('ShiftLeft', no);
  assert.ok(Math.abs(go(60) + MAIN.forward * 0.7) < 1e-9, 'no faster backwards');
  c.releaseAll();
  c.stick(1, 0, 1, true); go(50);
  assert.ok(Math.abs(a.speed - 6) < 1e-9);
  c.stick(1, 0, 1, false); go(20);
  for (let i = 1; i < seen.length; i++) assert.ok(Math.abs(seen[i] - seen[i - 1]) <= MAIN.accel / 60 + 1e-9);
  // put() is not in a replay, so a clean match for that
  const q = mk(2), d = new HumanController(q, 0);
  d.keyDown('KeyW', no); d.keyDown('ShiftLeft', no); d.keyDown('KeyD', no);
  stepN(q, 50); d.keyUp('ShiftLeft'); stepN(q, 50);
  assert.equal(q.replay.config.rules, RULES);
  assert.equal(fingerprint(playReplay(JSON.stringify(q.replay), { maxTicks: 100 })), fingerprint(q));
});

test('sprint: five seconds, fifteen of rest; half of it needs half the rest; and none before that', () => {
  const m = mk(4), a = m.mainOf(0);
  clearSoldiers(m);
  /** ticks of sprint within the next `n`, driving on the spot */
  const run = (n: number, wish = true): number => { let k = 0; for (let i = 0; i < n; i++) { put(a, 30, 57, 0); m.setControls(0, 1, 0, wish); m.step(); if (a.running) k++; } return k; };
  assert.equal(run(1000), 300, 'five seconds, however long Shift is held');
  assert.equal(run(199), 0, 'and nothing in the rest');
  assert.equal(run(1), 0);
  run(900, false);
  assert.equal(run(301), 300, 'after fifteen seconds all of it');
  assert.equal(run(898, false), 0);
  assert.equal(run(1), 0, 'one tick early');
  assert.equal(run(150), 150);
  assert.equal(run(450, false), 0);
  assert.equal(run(320), 300, 'half a sprint is back after half the rest');
  // backwards or standing it is not used up
  const q = mk(4), b = q.mainOf(0);
  for (let i = 0; i < 100; i++) { q.setControls(0, i % 2 ? -1 : 0, 0, true); q.step(); }
  assert.equal(b.running, false);
  const h = buildHudModel(q, 0).main.sprint;
  assert.deepEqual(h, { running: false, left: 5, rest: 0 });
  // the rules before had no limit, and replays of then keep it
  const old = mk(4, 2), c = old.mainOf(0);
  let k = 0;
  for (let i = 0; i < 900; i++) { put(c, 30, 57, 0); old.setControls(0, 1, 0, true); old.step(); if (c.running) k++; }
  assert.equal(k, 900);
  assert.equal(replayMatch(readReplay(JSON.stringify(old.replay))).rules, 2);
});

test('sprint: meanwhile the Main\'s shield is 10 % weaker, and only then', () => {
  const m = mk(4), a = m.mainOf(0), foe = m.mainOf(1);
  const takes = (): number => { let sum = 0; a.shield = 25; a.hp = 100; a.theta = 0; while (a.shield > 1e-9) { applyHit(m, foe, a, 0.005, a.x - 5, a.y, 'rifle'); sum += 0.005; } return sum; };
  const still = takes();
  m.setControls(0, 1, 0, true); m.step();
  assert.ok(a.running && Math.abs(takes() / still - 0.9) < 0.001);
  m.setControls(0, 1, 0, false); m.step();
  assert.ok(!a.running && Math.abs(takes() / still - 1) < 0.001);
});

test('the scripted player fetches the crate when hurt or short of soldiers, not when well, in a fight or under the old rules', () => {
  const goal = (set: (m: Match) => void, rules?: 1 | 2 | 3): string | undefined => {
    const m = new Match({ seed: 6, humanTeam: null, ...(rules ? { rules } : {}) });
    m.pickup = { x: 50, y: 30, spawnedAt: 0 };
    while (m.soldiers(0).length < 40) m.createSoldier(0, 5 + (m.soldiers(0).length % 8), 8 + m.soldiers(0).length, 0);
    m.mainOf(0).x = 14;
    set(m);
    return scriptedPolicy(buildObservation(m, 0, 'hard', 400)).find((x) => x.command === 'MainGoal')?.goal;
  };
  const hurt = (m: Match): void => { m.mainOf(0).hp = 100 * FETCH.health - 5; }, few = (m: Match): void => { m.soldiers(0).slice(FETCH.soldiers - 1).forEach((s) => { s.alive = false; }); m.live = m.live.filter((s) => s.alive); };
  assert.notEqual(goal(() => {}), 'Resupply');
  if (FETCH.health > 0) assert.equal(goal(hurt), 'Resupply');
  if (FETCH.soldiers > 5) assert.equal(goal(few), 'Resupply');
  assert.notEqual(goal((m) => { hurt(m); m.pickup = null; }), 'Resupply');
  assert.notEqual(goal((m) => { hurt(m); const e = m.mainOf(1); put(e, 22, 30); m.teams[0].teamVisible.add(e.id); }), 'Resupply');
  for (const rules of [1, 2] as const) assert.notEqual(goal(hurt, rules), 'Resupply');
});

test('backing up: a tenth less light ahead, a fifth more at the back, and sight stays as it is', () => {
  const dir = new URL('../assets/models/web/', import.meta.url), bin = fs.readFileSync(new URL('models.bin', dir));
  const pack = checkPack(JSON.parse(fs.readFileSync(new URL('models.json', dir), 'utf8')), bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) as ArrayBuffer);
  const m = mk(1), view = new MatchView(m, 0), b = new FrameBuilder(m, view, pack, containerSizes(pack.models)), a = m.mainOf(0), cam = new FollowCamera();
  cam.update(0, a.x, a.y, a.theta);
  const lamp = (speed: number, dt = 5): { power: number; back: number; range: number; outline: unknown } => { a.speed = speed; const l = b.build(dt, cam.at(1.6), a, []).lamps.find((x) => x.main)!; return l; };
  const drive = lamp(3), stand = lamp(0), back = lamp(-2);
  assert.deepEqual([drive.power, drive.back, stand.power, stand.back], [LAMP.main.power, 1, LAMP.main.power, 1]);
  assert.ok(Math.abs(back.power / drive.power - 0.9) < 1e-9 && Math.abs(back.back - 1.2) < 1e-9);
  assert.deepEqual([back.range, back.outline], [drive.range, drive.outline]);
  lamp(3);
  const soon = lamp(-2, 1 / 60);
  assert.ok(soon.back > 1 && soon.back < 1.1, 'it changes over, it does not flicker');
});
