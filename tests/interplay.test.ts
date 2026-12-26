/** Rules that meet each other: shield bonuses, spread, sprint, reversing, the crate, waves and the limit of soldiers, light and sight. Each value has one place; these tests hold the places together. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { FETCH } from '../src/ai/scripted.js';
import { buildObservation } from '../src/ai/observation.js';
import { buildHudModel } from '../src/client/hudModel.js';
import { LAMP } from '../src/client/view3d/lightfield.js';
import type { Actor } from '../src/engine/types.js';
import { applyContact, auraOf, shieldConsumption } from '../src/engine/combat.js';
import { AURA, CONTACT, DOCTRINE, MAIN, MAX_SOLDIERS, MOVING_SPEED_THRESHOLD, SOLDIER, SPREAD_DEG, SPRINT, STREAK, SUPPLY, WAVE, deg, sec } from '../src/engine/constants.js';
import { expireStreaks, processWave, registerStreakKill, streakKills, waveSum } from '../src/engine/economy.js';
import { Match } from '../src/engine/match.js';
import { createSquad } from '../src/engine/squads.js';
import { canSee } from '../src/engine/visibility.js';
import { clearSoldiers, put } from './helpers.js';
import fs from 'node:fs';

const mk = (seed = 1, human: 0 | null = 0): Match => new Match({ seed, humanTeam: human });
const crowd = (m: Match, n: number, team: 0 | 1 = 0): void => { while (m.soldiers(team).length < n) { const i = m.soldiers(team).length; m.createSoldier(team, (team ? 84 : 4) + (i % 9) * 1.2, 7 + Math.floor(i / 9) * 2, 0); } };

test('shield bonuses multiply: the Main\'s presence with Press, and the crate fills up to the shield there is, streak included', () => {
  const m = mk(), main = m.mainOf(0), [s] = m.soldiers(0);
  put(main, 40, 30);
  for (const [d, k] of [[5.5, AURA[0].shield], [6.5, AURA[1].shield], [9, 1]] as const) {
    put(s, 40 + d, 30);
    createSquad(m, 0, 1, []); s.squadSlot = 0;
    assert.ok(Math.abs(shieldConsumption(m, s) - 1 / k) < 1e-12);
    createSquad(m, 0, 1, [s.id]); m.teams[0].squads[0].doctrine = 'Press';
    assert.ok(Math.abs(shieldConsumption(m, s) - DOCTRINE.Press.shieldTaken / k) < 1e-12);
  }
  // near the Main the crate adds to the Main's own shield, never to a soldier's, and its share counts from the present maximum
  main.shieldMax = MAIN.shield + STREAK.shieldBonus; main.shield = 0; main.hp = 50; main.lastCombatTick = 1e9;
  m.teams[0].streak = { active: true, kills: [], activatedAt: 0, activeUntil: 1e6, cooldownUntil: 1e6, activations: 1 };
  let percent = 0;
  m.listeners.push((e) => { if (e.type === 'pickupTaken') percent = e.percent; });
  m.pickup = { x: 50, y: 30, spawnedAt: 0 }; put(main, 50, 30); put(s, 53, 30); s.shield = 2; s.lastCombatTick = 1e9;
  m.step();
  assert.ok(percent > 0 && Math.abs(main.shield - (30 * percent) / 100) < 1e-9);
  assert.equal(s.shield, 2);
  // the streak ends: what is above the ordinary maximum goes, health stays
  main.shield = 30; const hp = main.hp;
  m.teams[0].streak.activeUntil = m.tick; expireStreaks(m);
  assert.deepEqual([main.shield, main.shieldMax, main.hp], [MAIN.shield, MAIN.shield, hp]);
});

test('touching an enemy: the shield bonuses count there as for any blow, bare bodies pay the same as ever, and older replays keep the flat price', () => {
  /** what a touch from behind costs the shield of a soldier `d` metres from its Main, or of the Main itself */
  const price = (rules: 3 | 4, set: (m: Match, s: Actor) => Actor): number => {
    const m = new Match({ seed: 1, humanTeam: 0, rules }), [s] = m.soldiers(0), foe = m.mainOf(1);
    put(m.mainOf(0), 40, 50, 0); put(s, 60, 50, 0);
    const v = set(m, s), before = v.shield, hp = v.hp;
    put(foe, v.x - 0.8, v.y, Math.PI);
    applyContact(m, v, foe);
    assert.equal(v.hp, hp);
    v.theta = Math.PI; applyContact(m, v, foe);
    assert.equal(v.hp, hp - CONTACT.bodyDamage);
    return before - v.shield;
  };
  const far = (_: Match, s: Actor): Actor => s, near = (m: Match, s: Actor): Actor => { put(s, 45.5, 50, 0); return s; };
  const press = (m: Match, s: Actor): Actor => { createSquad(m, 0, 1, [s.id]); m.teams[0].squads[0].doctrine = 'Press'; return s; }, sprint = (m: Match): Actor => { const a = m.mainOf(0); a.running = true; return a; };
  for (const [set, k] of [[far, 1], [near, 1 / 1.2], [press, 1.25], [(m: Match, s: Actor) => press(m, near(m, s)), 1.25 / 1.2], [sprint, 1 / 0.9]] as const) {
    assert.ok(Math.abs(price(4, set) - k) < 1e-9, String(k));
    assert.equal(price(3, set), 1);
  }
});

test('the spare soldiers of a defensive Main stand inside the inner ring', () => {
  let inner = 0, all = 0;
  const m = mk(3);
  for (let i = 0; i < 3000 && !m.result.over; i++) { m.step(); if (i > 1300 && i % 60 === 0) for (const s of m.soldiers(0)) { all++; if (auraOf(m, s)?.radius === AURA[0].radius) inner++; } }
  assert.ok(all > 100 && inner / all > 0.8, `${inner} of ${all}`);
});

test('spread: moving counts by speed in either direction, turning and sprinting add nothing', () => {
  const widest = (set: (m: Match) => void): number => {
    const m = mk(3), a = m.mainOf(0);
    clearSoldiers(m);
    let max = 0;
    m.listeners.push((e) => { if (e.type === 'shot' && e.actor === a.id) max = Math.max(max, Math.abs(Math.atan2(Math.sin(Math.atan2(e.y1 - e.y0, e.x1 - e.x0) - a.theta), Math.cos(Math.atan2(e.y1 - e.y0, e.x1 - e.x0) - a.theta)))); });
    for (let i = 0; i < 700; i++) { put(a, 30, 57, a.theta); set(m); a.mag = 10; a.nextFireTick = 0; a.reloadEnd = -1; m.mainAction(0, 'fire'); m.step(); }
    return max;
  };
  const still = deg(SPREAD_DEG.mainStill), moving = deg(SPREAD_DEG.mainMoving), close = (v: number, w: number): boolean => v <= w + 1e-9 && v > w * 0.97;
  assert.ok(close(widest((m) => m.setControls(0, 0, 0)), still));
  assert.ok(close(widest((m) => m.setControls(0, 0, 1)), still), 'turning on the spot');
  assert.ok(close(widest((m) => m.setControls(0, 1, 0)), moving));
  assert.ok(close(widest((m) => m.setControls(0, -1, 0)), moving), 'backing up');
  assert.ok(close(widest((m) => m.setControls(0, 1, 0, true)), moving), 'sprinting');
});

test('sprint: never backwards, where its price does not count either; firing and the sword go on, whatever the stance', () => {
  for (const stance of ['defensive', 'offensive'] as const) {
    const m = mk(2), a = m.mainOf(0);
    clearSoldiers(m); put(a, 20, 57, 0);
    m.submit({ source: 'human', team: 0, cmd: { t: 'Stance', stance }, issuedAt: 0 });
    m.setControls(0, -1, 0, true); m.step();
    assert.deepEqual([a.running, shieldConsumption(m, a)], [false, 1]);
    for (let i = 0; i < 40; i++) m.step();
    assert.ok(Math.abs(a.speed + MAIN.forward * 0.7) < 1e-9);
    m.setControls(0, 1, 0, true);
    m.mainAction(0, 'fire'); m.step();
    assert.ok(a.running && a.stats.shots === 1 && Math.abs(shieldConsumption(m, a) - 1 / SPRINT.shield) < 1e-12);
    m.mainAction(0, 'switch'); m.step(); m.mainAction(0, 'swipe'); m.step();
    assert.ok(a.running && a.lastSwordAttempt === m.tick - 1);
    // from a sprint straight into reverse: it brakes, and the breath comes back meanwhile
    for (let i = 0; i < 60; i++) m.step();
    assert.ok(a.running && Math.abs(a.speed - MAIN.forward * MAIN.sprint) < 1e-9);
    const breath = a.breath;
    m.setControls(0, -1, 0, true); m.step();
    assert.ok(!a.running && a.speed > MAIN.forward && a.breath === breath + 1);
  }
});

test('waves and the crate share the limit: in the same tick the wave comes first, and both together never pass 50', () => {
  for (let seed = 1; seed <= 12; seed++) for (const n of [44, 47, 49, 50]) {
    const m = mk(seed), a = m.mainOf(0);
    crowd(m, n);
    a.hp = 90; m.pickup = { x: 50, y: 30, spawnedAt: 0 };
    m.tick = WAVE.interval; put(a, 50, 30);
    const order: string[] = [];
    m.listeners.push((e) => { if ((e.type === 'wave' && e.team === 0) || e.type === 'pickupTaken') order.push(e.type); });
    m.step();
    assert.deepEqual(order, ['wave', 'pickupTaken']);
    assert.ok(m.soldiers(0).length <= MAX_SOLDIERS && m.soldiers(0).length >= Math.min(MAX_SOLDIERS, n + 5));
    assert.equal(m.teams[0].waves[0].spawned, Math.min(5, MAX_SOLDIERS - n));
  }
  // below 10 % health no wave comes, but the crate still brings soldiers and so ends a Last Stand
  const m = mk(5), a = m.mainOf(0);
  clearSoldiers(m, 0);
  a.hp = 5; a.lastCombatTick = 1e9; m.step();
  assert.ok(m.teams[0].collapseStart >= 0);
  m.pickup = { x: 50, y: 30, spawnedAt: 0 }; put(a, 50, 30); m.step();
  assert.ok(m.soldiers(0).length >= SUPPLY.soldiers[0] && m.teams[0].collapseStart === -1);
});

test('what the screens announce is what the wave brings; a phone is told no more than its team can know', () => {
  for (const [hp, own, foe, n] of [[100, false, false, 4], [100, true, false, 4], [100, true, true, 10], [50, false, true, 4], [20, true, false, 48], [5, true, false, 4], [100, true, false, 50]] as const) {
    const m = mk(4), on = { active: true, kills: [], activatedAt: 0, activeUntil: 1e6, cooldownUntil: 1e6, activations: 1 };
    m.mainOf(0).hp = hp; crowd(m, n);
    if (own) m.teams[0].streak = { ...on };
    if (foe) m.teams[1].streak = { ...on };
    const w = waveSum(m, 0), h = buildHudModel(m, 0);
    assert.equal(h.nextWaveBase, w.base);
    const quiet = mk(4); quiet.mainOf(0).hp = hp; crowd(quiet, n); if (own) quiet.teams[0].streak = { ...on };
    assert.equal(h.nextWaveOwn, buildHudModel(quiet, 0).nextWaveOwn, 'the enemy\'s streak cannot be read from it');
    processWave(m);
    assert.equal(m.teams[0].waves[0].spawned, Math.min(w.adjusted, w.room));
    if (!foe) assert.equal(h.nextWaveOwn, m.teams[0].waves[0].spawned);
  }
});

test('the streak window ends at the same tick for the engine, the screen and the computer players', () => {
  const m = mk(), killer = m.mainOf(0);
  m.teams[0].streak.kills = [0, 1, 2];
  m.tick = STREAK.window;
  assert.deepEqual([streakKills(m, 0).length, buildHudModel(m, 0).streak.kills, buildObservation(m, 0, 'hard', 400).own.streak.killsInWindow], [3, 3, 3]);
  registerStreakKill(m, killer);
  assert.equal(m.teams[0].streak.active, true, 'the kill of the first tick still counted');
  const q = mk();
  q.teams[0].streak.kills = [0, 1, 2]; q.tick = STREAK.window + 1;
  assert.equal(buildHudModel(q, 0).streak.kills, 2);
  registerStreakKill(q, q.mainOf(0));
  assert.equal(q.teams[0].streak.active, false);
});

test('backing up: the lights change when the engine calls it moving, and what is lit behind is still not seen', () => {
  assert.equal(LAMP.reverse.speed, MOVING_SPEED_THRESHOLD);
  const m = mk(), a = m.mainOf(0), [foe] = m.soldiers(1);
  clearSoldiers(m); foe.alive = true;
  put(a, 30, 57, 0); put(foe, 27, 57);
  for (const speed of [3, 0, -2.8]) { a.speed = speed; assert.equal(canSee(m, a, foe), false); }
  put(foe, 33, 57);
  for (const speed of [3, 0, -2.8]) { a.speed = speed; assert.equal(canSee(m, a, foe), true); }
});

test('one place for each value: the soldier\'s refill, and the crate rule of the scripted player in TypeScript and in Python', () => {
  const m = mk(), [s] = m.soldiers(0);
  s.mag = 0; s.reserve = 0; s.ai.lastRefillTick = 0; put(s, 40, 57);
  const goes = (tick: number): string => { m.tick = tick; for (let i = 0; i < 3; i++) m.step(); return s.ai.task; };
  assert.notEqual(goes(SUPPLY.soldierRefillCooldown - 10), 'Retreating');
  assert.equal(goes(SUPPLY.soldierRefillCooldown), 'Retreating');
  const py = /FETCH_HEALTH, FETCH_SOLDIERS = ([\d.]+), (\d+)/.exec(fs.readFileSync(new URL('../slai/scripted.py', import.meta.url), 'utf8'));
  assert.deepEqual([Number(py?.[1]), Number(py?.[2])], [FETCH.health, FETCH.soldiers]);
  assert.equal(SUPPLY.soldierRefillCooldown, sec(20));
  assert.ok(SOLDIER.shield > 0);
});
