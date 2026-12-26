/** Spectator views and shot lighting: what each view may show, that nothing hidden leaks, and that neither changes the simulation or what the AI sees. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AIDirector, type DecisionRecord } from '../src/ai/director.js';
import { buildObservation } from '../src/ai/observation.js';
import { GameAudio } from '../src/client/audio/gameAudio.js';
import { controllerLine } from '../src/client/hud.js';
import { LIGHT, ShotLights, litOutline } from '../src/client/lighting.js';
import { Renderer } from '../src/client/renderer.js';
import { FOLLOWS, MatchView, parseFollow } from '../src/client/view.js';
import { RIFLE } from '../src/engine/constants.js';
import { pointInRect } from '../src/engine/geom.js';
import type { Match } from '../src/engine/match.js';
import { baselineDirectors, clearSoldiers, fingerprint, fresh, put, stepN } from './helpers.js';

function mockCanvas() {
  const calls: { fn: string; args: unknown[] }[] = [];
  const ctx: any = new Proxy({}, {
    get(t: any, p: string) { return p in t ? t[p] : (...args: unknown[]) => { calls.push({ fn: p, args }); }; },
    set(t: any, p: string, v: unknown) { t[p] = v; return true; },
  });
  const canvas: any = { width: 1200, height: 720, getContext: () => ctx, getBoundingClientRect: () => ({ width: 1200, height: 720, left: 0, top: 0 }) };
  return { canvas, texts: () => calls.filter((c) => c.fn === 'fillText').map((c) => String(c.args[0])), clear: () => { calls.length = 0; } };
}
/** Two Mains out of each other's sight, a soldier each. */
function apart(seed = 5): Match {
  const m = fresh(seed, null);
  stepN(m, 12);
  return m;
}

test('view: P1 and P2 know exactly what their team sees, Both knows the union and nothing more', () => {
  const m = fresh(31, null);
  const d = baselineDirectors(m);
  for (let i = 0; i < 30; i++) {
    stepN(m, 60, d);
    if (m.result.over) break;
    const v = { p1: new MatchView(m, null, 'p1'), p2: new MatchView(m, null, 'p2'), both: new MatchView(m, null, 'both') };
    for (const a of m.actors.values()) {
      const one = a.team === 0 || m.teams[0].teamVisible.has(a.id), two = a.team === 1 || m.teams[1].teamVisible.has(a.id);
      assert.equal(v.p1.sees(a.id), one);
      assert.equal(v.p2.sees(a.id), two);
      assert.equal(v.both.sees(a.id), one || two);
    }
  }
});

test('view: a player always has their own team\'s view and cannot change it', () => {
  const m = apart();
  const v = new MatchView(m, 0, 'both');
  v.set('p2');
  v.set('both');
  assert.equal(v.follow, 'p1');
  assert.deepEqual([v.mainLabel(0), v.mainLabel(1), v.spectating], ['YOU', 'ENEMY MAIN', false]);
  assert.equal(parseFollow('nonsense'), 'both');
});

test('renderer: following a team hides the other one, both shows both, with neutral labels and never "YOU"', () => {
  const m = apart();
  const { canvas, texts, clear } = mockCanvas();
  const view = new MatchView(m, null, 'p1');
  const r = new Renderer(canvas, m, view);
  const shown = (f: 'p1' | 'p2' | 'both') => { view.set(f); clear(); r.draw(null); return texts().filter((t) => /MAIN|YOU/.test(t)).sort(); };
  assert.deepEqual(shown('p2'), ['P2 MAIN']);
  assert.deepEqual(shown('p1'), ['P1 MAIN']);
  assert.deepEqual(shown('both'), ['P1 MAIN', 'P2 MAIN']);
});

test('renderer: a last-known marker belongs to the followed team, and switching the view takes the old view\'s effects along', () => {
  const m = fresh(82, null);
  put(m.mainOf(0), 20, 20, 0);
  put(m.mainOf(1), 34, 20);
  clearSoldiers(m);
  stepN(m, 14);
  put(m.mainOf(1), 40, 30);
  stepN(m, 14);
  const { canvas, texts, clear } = mockCanvas();
  const view = new MatchView(m, null, 'p1');
  const r = new Renderer(canvas, m, view);
  const marks = () => { clear(); r.draw(null); return texts().includes('?'); };
  assert.ok(m.teams[0].lastKnown.size > 0);
  assert.equal(marks(), true, 'P1 lost sight of the enemy Main');
  view.set('both');
  assert.equal(marks(), false, 'with both followed the Main itself is on the screen');
  view.set('p1');
  const me = m.mainOf(0);
  m.emit('shot', { actor: me.id, x0: me.x, y0: me.y, x1: me.x + 10, y1: me.y, result: 'cover' });
  assert.ok(r.lights.active > 0);
  view.set('p2');
  assert.equal(r.lights.active, 0);
});

test('lighting: a shot from someone the viewer cannot see never shows its origin or its path, only the hit on a followed unit', () => {
  const m = apart();
  const me = m.mainOf(0), foe = m.mainOf(1);
  const { canvas } = mockCanvas();
  const r = new Renderer(canvas, m, new MatchView(m, 0));
  const hidden = { actor: foe.id, x0: me.x + 15, y0: me.y, x1: me.x, y1: me.y, victim: me.id, dmg: 10 };
  assert.ok(!m.teams[0].teamVisible.has(foe.id));
  m.emit('shot', { ...hidden, result: 'body' });
  for (let t = m.tick; t < m.tick + 40; t++) for (const g of r.lights.glows(t)) assert.ok(Math.hypot(g.x - me.x, g.y - me.y) < 0.01, 'light only where the followed Main was hit');
  r.lights.clear();
  for (const result of ['cover', 'miss'] as const) m.emit('shot', { ...hidden, victim: undefined, x1: me.x - 3, result });
  assert.equal(r.lights.active, 0, 'a miss or a hit on cover by a hidden shooter shows nothing');
});

test('lighting: a visible shot that hits a unit the viewer cannot see does not stop, flash or colour at that unit', () => {
  const m = apart();
  const me = m.mainOf(0), foe = m.mainOf(1);
  const { canvas } = mockCanvas();
  const r = new Renderer(canvas, m, new MatchView(m, 0));
  const x0 = 60, y0 = 57; // open floor to the east
  const at = (result: string, victim?: number, x1 = x0 + RIFLE.range) => {
    r.lights.clear();
    m.emit('shot', { actor: me.id, x0, y0, x1, y1: y0, result, victim, dmg: 5 });
    return Array.from({ length: 30 }, (_, i) => r.lights.glows(m.tick + i));
  };
  assert.deepEqual(at('shield', foe.id, x0 + 6), at('miss'), 'exactly the light of a shot that hit nobody');
});

test('lighting: cover blocks the light and only its face is lit', () => {
  const m = fresh(1, null);
  const wall = m.arena.obstacles[3]; // the mid-field wall
  const x = wall.x0 - 1, y = (wall.y0 + wall.y1) / 2;
  const outline = litOutline(m.arena.obstacles, x, y, LIGHT.radius)!;
  assert.ok(outline);
  for (const p of outline) {
    assert.ok(p.x <= wall.x0 + LIGHT.intoCover + 1e-6, 'nothing behind the face');
    if (pointInRect(p.x, p.y, wall)) assert.ok(p.x - wall.x0 <= LIGHT.intoCover + 1e-6);
  }
  assert.equal(litOutline(m.arena.obstacles, 60, 30, 1), null, 'open floor: a plain circle');
});

test('lighting: capped, pooled, fades to nothing, and the reduced and off settings do less', () => {
  const s = { x0: 0, y0: 0, x1: 18, y1: 0, tint: 0 as const, strength: 1, travel: true, impact: true };
  const l = new ShotLights();
  for (let i = 0; i < 500; i++) l.add(s, i % 3);
  assert.equal(l.active, LIGHT.max.full);
  assert.ok(l.glows(3).every((g) => g.a > 0 && g.a <= LIGHT.peak * 1.25));
  assert.equal(l.glows(200).length, 0);
  assert.equal(l.active, 0);
  l.level = 'reduced';
  l.clear();
  for (let i = 0; i < 500; i++) l.add(s, 0);
  assert.equal(l.active, LIGHT.max.reduced);
  assert.ok(l.glows(2).every((g) => g.x === 0), 'reduced: no travelling light');
  l.level = 'off';
  l.clear();
  l.add(s, 0);
  assert.equal(l.active, 0);
  // it moves from the muzzle to the impact
  l.level = 'full';
  l.add(s, 10);
  const xs = [11, 12, 13, 14].map((t) => Math.max(...l.glows(t).map((g) => g.x)));
  assert.ok(xs.every((x, i) => i === 0 || x > xs[i - 1]), String(xs));
});

test('neither the view, switching it, nor the lighting changes the simulation, the replay or what the AI is told', () => {
  const run = (watch: boolean) => {
    const m = fresh(777, null);
    const seen: string[] = [];
    const ds = baselineDirectors(m);
    for (const d of ds) d.onDecision = (r: DecisionRecord) => seen.push(JSON.stringify([r.team, r.tick, r.observation, r.actions]));
    let r: Renderer | null = null;
    const view = new MatchView(m, null, 'p1');
    if (watch) {
      r = new Renderer(mockCanvas().canvas, m, view);
      const quiet: any = { play() {}, setLoop() {}, setMusic() {}, duck() {} };
      const ga = new GameAudio(m, view, quiet);
      m.listeners.push(() => ga.update());
    }
    for (let i = 0; i < 1500 && !m.result.over; i++) {
      stepN(m, 1, ds);
      if (!watch) continue;
      if (i % 7 === 0) view.set(FOLLOWS[(i / 7) % 3]);
      if (i % 400 === 0) r!.setLighting((['full', 'reduced', 'off'] as const)[(i / 400) % 3]);
      if (i % 2 === 0) r!.draw(null);
    }
    return [fingerprint(m), JSON.stringify(m.replay), seen.join('\n')];
  };
  assert.deepEqual(run(true), run(false));
});

test('sound: following both has no "me", following a team plays only what it can perceive', () => {
  const m = apart();
  const heard: string[] = [];
  const audio: any = { play: (id: string) => heard.push(id), setLoop: (id: string, on: boolean) => { if (on) heard.push(id); }, setMusic() {}, duck() {} };
  const view = new MatchView(m, null, 'p1');
  const ga = new GameAudio(m, view, audio);
  const foe = m.mainOf(1), own = m.mainOf(0);
  const fire = (id: number) => { heard.length = 0; const a = m.actors.get(id)!; m.emit('shot', { actor: id, x0: a.x, y0: a.y, x1: a.x, y1: a.y + 5, result: 'miss' }); return [...heard]; };
  assert.deepEqual(fire(foe.id), [], 'a hidden enemy is not heard');
  assert.deepEqual(fire(own.id), ['shoot_main']);
  view.set('both');
  assert.deepEqual([fire(foe.id), fire(own.id)], [['shoot_ally'], ['shoot_ally']]);
  heard.length = 0;
  own.hp = 5;
  ga.update();
  assert.ok(!heard.includes('heartbeat_fast') && !heard.includes('hp_critical'));
  view.set('p1');
  heard.length = 0;
  ga.update();
  assert.ok(heard.includes('heartbeat_fast') && !heard.includes('hp_low'), 'its state now, not a change that happened long ago');
});

test('SLAI v SLAI: the two sides ask half an interval apart, keep their own statistics, and each is told only what its team sees', async () => {
  const bodies: any[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_u: string, init: any) => {
    const { observation: o } = JSON.parse(init.body);
    bodies.push(o);
    if (o.team === 1) throw new Error('down');
    return new Response(JSON.stringify({ schema: 'gangup.act.v1', generation: o.generation, actions: [], meta: { policy: 'x' } }), { status: 200 });
  }) as typeof fetch;
  try {
    const m = fresh(12, null);
    const mk = (team: 0 | 1, stagger: number) => { const d = new AIDirector(team, { difficulty: 'hard', mode: 'slai', baseUrl: 'http://x', deadlineMs: 400, stagger }); d.attach(m); return d; };
    const ds = [mk(0, 0), mk(1, 0.5)];
    for (let i = 0; i < 240; i++) { for (const d of ds) if (d.due(m)) await d.decideNow(m); m.step(); }
    const ticks = (t: number) => bodies.filter((o) => o.team === t).map((o) => o.tick);
    assert.ok(ticks(0).every((t) => t % 30 === 0) && ticks(1).every((t) => t % 30 === 15), `${ticks(0)} / ${ticks(1)}`);
    assert.equal(ds[0].stats.fallbackDecisions, 0);
    assert.equal(ds[1].stats.fallbackDecisions, ds[1].stats.decisions);
    assert.ok(ds[0].stats.ok > 0 && ds[1].stats.ok === 0);
    assert.match(controllerLine(ds[1]), /offline.*fallback 100 %/);
    for (const o of bodies) {
      const visible = new Set(o.enemies.visible.map((e: any) => e.id));
      assert.ok(o.own.soldiers.every((s: any) => m.actors.get(s.id)!.team === o.team));
      assert.ok([...visible].every((id) => m.actors.get(id as number)!.team !== o.team));
    }
    assert.equal(new Set(bodies.map((o) => o.episode)).size, 1, 'one match, told apart by team');
    const fresh0 = buildObservation(m, 0, 'hard', 400);
    assert.equal(fresh0.enemies.visible.length, m.teams[0].teamVisible.size);
  } finally { globalThis.fetch = real; }
});
