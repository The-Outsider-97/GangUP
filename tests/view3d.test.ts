import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { HumanController } from '../src/client/controller.js';
import { ImpactTracker } from '../src/client/effects.js';
import { MatchView, type Follow } from '../src/client/view.js';
import { AIM_HEIGHT, RightButton, aimOf } from '../src/client/view3d/aim.js';
import { CAMERA, FollowCamera } from '../src/client/view3d/camera.js';
import { containerSizes, fill } from '../src/client/view3d/covers.js';
import { FrameBuilder, CRATE_HEIGHT, fitScale, type Instance } from '../src/client/view3d/frame.js';
import { checkPack, STRIDE, type ModelPack } from '../src/client/view3d/models.js';
import { LAMP, lampFalloff, lampOutline } from '../src/client/view3d/lightfield.js';
import { Overlay } from '../src/client/view3d/overlay.js';
import { pick, toScreen } from '../src/client/view3d/pick.js';
import { UnitMotion } from '../src/client/view3d/pose.js';
import { headingOf, project, toGame, toWorld3 } from '../src/client/view3d/space.js';
import { MAP_IDS, makeArena } from '../src/engine/arena.js';
import { MAIN, SOLDIER, VISION } from '../src/engine/constants.js';
import { segmentBlocked } from '../src/engine/geom.js';
import { Match } from '../src/engine/match.js';

const dir = new URL('../assets/models/web/', import.meta.url);
const bin = fs.readFileSync(new URL('models.bin', dir));
const pack: ModelPack = checkPack(JSON.parse(fs.readFileSync(new URL('models.json', dir), 'utf8')), bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) as ArrayBuffer);

/** Every vertex of an instance in the 3D world (parts that are not drawn left out). */
function vertices(i: Instance, only: (part: string) => boolean = () => true): [number, number, number][] {
  const d = pack.models[i.model], v = new DataView(pack.data, d.vertexOffset, d.vertices * STRIDE), out: [number, number, number][] = [];
  for (let n = 0; n < d.vertices; n++) {
    const o = n * STRIDE, p = [0, 2, 4].map((k) => (v.getInt16(o + k, true) / 32767) * d.extent), node = v.getUint8(o + 6), m = i.matrices[node];
    if (m[15] === 0 || !only(node ? d.nodes[node - 1].name : '')) continue;
    out.push([0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]) as [number, number, number]);
  }
  return out;
}
const reachOf = (i: Instance, x: number, y: number): number => { const c = toWorld3(x, y); return Math.max(...vertices(i).map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]))); };
const cam = (m: Match): FollowCamera => { const c = new FollowCamera(), a = m.mainOf(0); c.update(0, a.x, a.y, a.theta); return c; };

test('no unit is larger than its collider, at any heading, with the rifle or with the swords folded', () => {
  const m = new Match({ seed: 1, humanTeam: 0 });
  for (const a of [m.mainOf(0), m.soldiers(0)[0]]) for (const mode of ['rifle', 'sword'] as const) for (const theta of [0, 1, 2.5, -2]) {
    a.mode = mode; a.theta = theta; a.lastSwordAttempt = -1e6;
    const name = a.kind === 'main' ? 'main' : 'minion', def = pack.models[name], s = new UnitMotion(0.2);
    s.step(a, 1); // the weapon is fully drawn
    const i = { model: name, matrices: s.matrices(def, a, m.tick, fitScale(def, a.radius), 0) } as Instance;
    assert.ok(reachOf(i, a.x, a.y) <= a.radius + 1e-3, `${name} ${mode}: ${reachOf(i, a.x, a.y)}`);
  }
});

test('in a real fight units of one team never overlap in the picture, even with every blade drawn', () => {
  const m = new Match({ seed: 5, humanTeam: null }), view = new MatchView(m, null, 'both'), b = new FrameBuilder(m, view, pack, containerSizes(pack.models)), c = cam(m);
  b.cull = false;
  let close = 0;
  for (let t = 0; t < 60 * 90 && !m.result.over; t++) {
    m.step();
    if (t % 450 !== 449) continue;
    for (const a of m.live) if (a.kind === 'soldier') a.mode = 'sword'; // the hard case: every blade drawn
    let f = b.build(1, c.at(1.6), m.mainOf(0), []);
    f = b.build(1, c.at(1.6), m.mainOf(0), []);
    const units = f.instances.filter((i) => i.team >= 0), alive = m.live.filter((a) => a.alive);
    assert.equal(units.length, alive.length);
    const reach = units.map((u, n) => (m.tick - alive[n].lastSwordAttempt < 60 ? 0 : reachOf(u, alive[n].x, alive[n].y)));
    alive.forEach((a, i) => alive.slice(0, i).forEach((o, j) => {
      if (a.team !== o.team || !reach[i] || !reach[j]) return;
      const d = Math.hypot(a.x - o.x, a.y - o.y);
      if (d < a.radius + o.radius + 0.5) close++;
      assert.ok(reach[i] + reach[j] <= d + 0.008, `${a.id} and ${o.id} are ${d.toFixed(3)} apart and reach ${(reach[i] + reach[j]).toFixed(3)}`);
    }));
  }
  assert.ok(close > 20, `only ${close} close pairs were met`);
});

test('the supply crate floats above every unit', () => {
  for (const [name, r] of [['minion', SOLDIER.radius], ['main', MAIN.radius]] as const) {
    const d = pack.models[name];
    assert.ok(d.bounds[1][2] * fitScale(d, r) < CRATE_HEIGHT - 0.06);
  }
});

test('a hidden enemy gives the 3D picture nothing', () => {
  const m = new Match({ seed: 2, humanTeam: 0 }), view = new MatchView(m, 0), b = new FrameBuilder(m, view, pack, containerSizes(pack.models));
  for (let t = 0; t < 60 * 60; t++) {
    m.step();
    if (t % 20) continue;
    b.cull = t % 40 === 0;
    const f = b.build(1 / 60, cam(m).at(1.6), m.mainOf(0), []);
    const known = m.live.filter((a) => a.alive && view.sees(a.id)).length;
    assert.deepEqual([f.marks.length, f.lamps.length, f.shades.length], [known, known, known]);
    const drawn = f.instances.filter((i) => i.team >= 0).length;
    assert.ok(b.cull ? drawn <= known : drawn === known);
  }
});

test('models face where the unit faces', () => {
  const m = new Match({ seed: 1, humanTeam: 0 }), a = m.mainOf(0), d = pack.models.main;
  for (const theta of [0, Math.PI / 2, -2]) {
    a.theta = theta;
    const g = new UnitMotion(0.2).matrices(d, a, 0, 1)[d.points.muzzle.node + 1], p = d.points.muzzle.at, c = toWorld3(a.x, a.y), h = headingOf(theta);
    const dx = g[0] * p[0] + g[4] * p[1] + g[8] * p[2] + g[12] - c[0], dy = g[1] * p[0] + g[5] * p[1] + g[9] * p[2] + g[13] - c[1];
    assert.ok((dx * h[0] + dy * h[1]) / Math.hypot(dx, dy) > 0.99);
  }
});

test('the camera tilts and zooms within its limits, and keeps the Main in the picture at every tilt', () => {
  for (const tilt of [-9, CAMERA.tilt.min, CAMERA.tilt.start, 9]) for (const zoom of [-99, 0, 99]) {
    const c = new FollowCamera();
    c.tilt = tilt; c.zoomBy(zoom);
    assert.ok(c.tilt >= CAMERA.tilt.min && c.tilt <= CAMERA.tilt.max && c.zoom >= CAMERA.zoom.min && c.zoom <= CAMERA.zoom.max);
    for (let i = 0; i < 300; i++) c.update(1 / 60, 40, 30, 1);
    const p = project(c.at(16 / 9).viewProjection, toWorld3(40, 30, 0.4));
    assert.ok(p[3] > 0 && Math.abs(p[0] / p[3]) < 0.9 && Math.abs(p[1] / p[3]) < 0.9, `tilt ${tilt} zoom ${zoom}: ${p[1] / p[3]}`);
  }
});

test('first person: the point the rifle aims at is in the middle, the own body is not drawn, covers stay solid', () => {
  const m = new Match({ seed: 1, humanTeam: 0 }), a = m.mainOf(0), c = cam(m), b = new FrameBuilder(m, new MatchView(m, 0), pack, containerSizes(pack.models));
  c.mode = 'first';
  const e = c.at(1.6), p = project(e.viewProjection, toWorld3(a.x + 18 * Math.cos(a.theta), a.y + 18 * Math.sin(a.theta), 0.6));
  assert.ok(Math.abs(p[0] / p[3]) < 1e-3 && p[3] > 0);
  const f = b.build(1 / 60, e, a, []), own = f.instances.filter((i) => i.front);
  assert.equal(own.length, 1);
  const body = pack.models.main.nodes.findIndex((n) => n.name === 'body') + 1;
  assert.equal(own[0].matrices[body][15], 0);
  assert.ok(vertices(own[0]).length > 100);
  assert.ok(f.instances.every((i) => i.opacity === 1));
});

test('steering with the mouse turns the Main by that angle, never faster than the keys, and is an ordinary replay input', () => {
  const m = new Match({ seed: 1, humanTeam: 0 }), ctl = new HumanController(m, 0), a = m.mainOf(0), start = a.theta;
  ctl.steer(0.5);
  for (let i = 0; i < 40; i++) { const before = a.theta; ctl.onTick(); m.step(); assert.ok(Math.abs(a.theta - before) <= MAIN.turnRate / 60 + 1e-9); }
  assert.ok(Math.abs(a.theta - start - 0.5) < 1e-6);
  assert.deepEqual(m.teams[0].controls, { throttle: 0, turn: 0 });
  assert.ok(m.replay.inputs.some((i) => i.kind === 'ctl'));
});

test('the turret tilts down to the unit in its line, and the held rifle points at it', () => {
  const m = new Match({ seed: 1, humanTeam: 0 }), a = m.mainOf(0), s = m.soldiers(0)[0], view = new MatchView(m, 0), b = new FrameBuilder(m, view, pack, containerSizes(pack.models)), c = new FollowCamera();
  c.mode = 'first';
  a.x = 40; a.y = 30; a.theta = 0;
  for (const d of [1.5, 4, 9]) {
    s.x = 40 + d; s.y = 30;
    c.update(0, a.x, a.y, a.theta);
    let f = b.build(1, c.at(1.6), a, []);
    f = b.build(1, c.at(1.6), a, []);
    assert.equal(f.aim?.at, 'ally');
    const p = f.aim?.point as [number, number, number];
    assert.ok(Math.abs(p[2] - AIM_HEIGHT.soldier) < 1e-3 && p[2] < pack.models.minion.bounds[1][2] * fitScale(pack.models.minion, SOLDIER.radius));
    const g = f.instances.find((i) => i.front)?.matrices[pack.models.main.nodes.findIndex((n) => n.name === 'gun') + 1] as Float32Array;
    const k = Math.hypot(g[4], g[5], g[6]), to = [p[0] - g[12], p[1] - g[13], p[2] - g[14]], l = Math.hypot(...to);
    assert.ok((-g[4] * to[0] - g[5] * to[1] - g[6] * to[2]) / (k * l) > 0.9999, `at ${d} m`); // the barrel is the model's -Y
    assert.ok(g[6] > 0, 'it points down');
  }
});

test('drawn between two ticks, a unit is where it moved through, and still does not aim at itself', () => {
  const m = new Match({ seed: 1, humanTeam: 0 }), a = m.mainOf(0), view = new MatchView(m, 0), b = new FrameBuilder(m, view, pack, containerSizes(pack.models));
  b.remember();
  a.x += 1; a.theta += 0.2;
  b.between(0.25);
  const s = b.shown(a);
  assert.ok(Math.abs(s.x - (a.x - 0.75)) < 1e-9 && Math.abs(s.theta - (a.theta - 0.15)) < 1e-9 && s.hp === a.hp);
  assert.ok(aimOf(m, view, s).distance > 1);
});

test('a hidden enemy in the line of the rifle does not move the mark', () => {
  const m = new Match({ seed: 1, humanTeam: 0 }), a = m.mainOf(0), e = m.mainOf(1), view = new MatchView(m, 0);
  Object.assign(a, { x: 40, y: 30, theta: 0 }); Object.assign(e, { x: 46, y: 30 });
  const vis = m.teams[0].teamVisible;
  vis.delete(e.id);
  assert.equal(aimOf(m, view, a).at, 'none');
  vis.add(e.id);
  assert.equal(aimOf(m, view, a).at, 'enemy');
});

test('the right button: a click orders, holding and moving tilts', () => {
  const r = new RightButton();
  r.down(); assert.equal(r.move(1, 1), null); assert.equal(r.up(), true);
  r.down(); r.move(0, 6);
  const a = r.move(12, 10), b = r.move(-12, -10);
  assert.ok(a && a.tilt > 0 && a.turn > 0 && b && b.tilt < 0 && b.turn < 0);
  assert.equal(r.up(), false);
  assert.equal(r.move(0, 50), null);
});

test('containers fill every cover of all six maps exactly, without a gap, an overlap or a stretched model', () => {
  const sizes = containerSizes(pack.models);
  for (const id of MAP_IDS) for (const r of makeArena(id).obstacles) {
    const parts = fill(r, sizes) ?? [];
    assert.ok(parts.length, `${id}: ${r.x1 - r.x0} x ${r.y1 - r.y0}`);
    const seen = new Set<string>();
    for (const p of parts) {
      const b = pack.models[`container_${p.w}x${p.l}`].bounds;
      assert.ok(Math.abs(b[1][0] - b[0][0] - p.w) < 0.05 && Math.abs(b[1][1] - b[0][1] - p.l) < 0.05);
      const w = p.across ? p.l : p.w, h = p.across ? p.w : p.l;
      for (let x = p.x - w / 2; x < p.x + w / 2 - 1e-9; x++) for (let y = p.y - h / 2; y < p.y + h / 2 - 1e-9; y++) {
        assert.ok(x >= r.x0 && y >= r.y0 && x + 1 <= r.x1 && y + 1 <= r.y1);
        const k = `${x},${y}`;
        assert.ok(!seen.has(k), 'two containers in one place');
        seen.add(k);
      }
    }
    assert.equal(seen.size, (r.x1 - r.x0) * (r.y1 - r.y0));
  }
});

test('lights: 24 m and 220 degrees, 15 % further for a Main, stopped by cover on every map, dim beyond the sight range', () => {
  assert.equal(LAMP.minion.range, VISION.range);
  assert.ok(Math.abs(LAMP.main.range - 27.6) < 1e-9 && LAMP.main.power > 2 * LAMP.minion.power);
  assert.equal(lampFalloff(27.6, LAMP.main.range), 0);
  assert.ok(lampFalloff(24, LAMP.main.range) < 0.03);
  for (const id of MAP_IDS) {
    const a = makeArena(id), o = a.obstacles;
    for (const [x, y, th] of [[10, 30, 0], [50, 30, 1], [36.5, 25, -2], [62, 34, 3]]) {
      const out = lampOutline(o, x, y, th, LAMP.main.range);
      for (const p of out) {
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < 0.2) continue;
        assert.ok(d <= LAMP.main.range + 1e-9);
        assert.ok(Math.cos(Math.atan2(p.y - y, p.x - x) - th) >= Math.cos(VISION.fov / 2) - 1e-6);
        const k = (d - LAMP.intoCover - 0.01) / d;
        assert.ok(!segmentBlocked(o, x, y, x + (p.x - x) * k, y + (p.y - y) * k), `${id}: light passes a cover`);
      }
    }
  }
});

test('a click on the 3D picture gives the same place, and the same order, as in 2D: at every tilt, zoom and in first person', () => {
  for (const id of MAP_IDS) {
    const a = makeArena(id), c = new FollowCamera();
    for (const [tilt, zoom, first] of [[0.35, 16, false], [0.87, 8.5, false], [1.39, 4, false], [0, 0, true]] as const) {
      c.mode = first ? 'first' : 'follow';
      if (!first) { c.tilt = tilt; c.zoom = zoom; }
      for (let i = 0; i < 200; i++) c.update(0.05, 11, 25, 0.4);
      const e = c.at(16 / 9);
      let n = 0;
      for (let x = 11; x < 22; x += 1.3) for (let y = 20; y < 38; y += 1.7) {
        const s = toScreen(e, 1600, 900, x, y, 0);
        if (!s || s.x < 0 || s.x > 1600 || s.y < 0 || s.y > 900) continue;
        const p = pick(e, (s.x / 1600) * 2 - 1, 1 - (s.y / 900) * 2, [], []);
        assert.ok(p && Math.hypot(p.x - x, p.y - y) < 0.05, `${x},${y} became ${JSON.stringify(p)}`);
        n++;
        // the body of a unit standing there, not only the ground below it
        const eye = toGame(e.eye[0], e.eye[1]);
        const top = toScreen(e, 1600, 900, x, y, 0.4) as { x: number; y: number }, q = pick(e, (top.x / 1600) * 2 - 1, 1 - (top.y / 900) * 2, [{ x, y, r: 0.35, height: 0.5 }], a.obstacles);
        if (!segmentBlocked(a.obstacles, eye.x, eye.y, x, y)) assert.deepEqual(q, { x, y });
      }
      assert.ok(n > 5);
    }
  }
  const order = (via3d: boolean): unknown => {
    const m = new Match({ seed: 4, humanTeam: 0 }), ctl = new HumanController(m, 0), c = cam(m);
    ctl.selectUnits(m.soldiers(0).map((s) => s.id), false);
    ctl.keyDown('Digit1', { shift: true, ctrl: false });
    m.step(); ctl.selectedSquad = 1;
    let to = { x: 14, y: 26 };
    if (via3d) { const e = c.at(1.6), s = toScreen(e, 1000, 625, to.x, to.y) as { x: number; y: number }; to = pick(e, (s.x / 1000) * 2 - 1, 1 - (s.y / 625) * 2, [], m.arena.obstacles) as { x: number; y: number }; }
    ctl.mouseDown(Math.round(to.x * 1e4) / 1e4, Math.round(to.y * 1e4) / 1e4, 2, { shift: false, ctrl: false });
    m.step();
    return m.teams[0].squads[0].move;
  };
  assert.deepEqual(order(true), order(false));
});

/** A drawing surface that writes down what is drawn on it. */
function paper(): { c: CanvasRenderingContext2D; words: string[]; points: [number, number][] } {
  const words: string[] = [], points: [number, number][] = [];
  const c = new Proxy({} as Record<string, unknown>, {
    get: (t, k) => k === 'fillText' || k === 'strokeText' ? (s: string, x: number, y: number) => { words.push(s); points.push([x, y]); }
      : ['arc', 'moveTo', 'lineTo'].includes(String(k)) ? (x: number, y: number) => { points.push([x, y]); } : k in t ? t[k as string] : () => undefined,
    set: (t, k, v) => { t[k as string] = v; return true; },
  });
  return { c: c as unknown as CanvasRenderingContext2D, words, points };
}

test('the overlay and the small map give no hidden enemy away: moving one changes not a single mark', () => {
  const run = (shift: number, follow: Follow): unknown => {
    const m = new Match({ seed: 3, humanTeam: null }), view = new MatchView(m, null, follow);
    for (let i = 0; i < 60 * 25; i++) m.step();
    const b = new FrameBuilder(m, view, pack, containerSizes(pack.models)), c = new FollowCamera(), me = m.mainOf(follow === 'p2' ? 1 : 0);
    let hidden = 0;
    for (const a of m.live) if (!view.sees(a.id)) { a.x += shift; a.hp = Math.max(1, a.hp - shift * 3); a.theta += shift; hidden++; }
    assert.ok(hidden > 0);
    c.update(0, me.x, me.y, me.theta);
    const e = c.at(1.6), f = b.build(0.016, e, me, []), p = paper();
    new Overlay(m, view).draw(p.c, 1200, 750, e, f, [], null, me.id, null, false, '');
    return { words: p.words, points: p.points, aim: f.aim, lamps: f.lamps, shades: f.shades, instances: f.instances.map((i) => [i.model, i.team, [...i.matrices[0]]]) };
  };
  for (const follow of ['p1', 'p2'] as const) assert.deepEqual(run(0, follow), run(0.7, follow));
});

test('a unit that falls out of sight leaves no wreck; one that falls in sight does', () => {
  const m = new Match({ seed: 2, humanTeam: 0 }), view = new MatchView(m, 0), b = new FrameBuilder(m, view, pack, containerSizes(pack.models)), me = m.mainOf(0), foe = m.soldiers(1)[0];
  const wrecks = (): number => b.build(0.05, cam(m).at(1.6), me, []).instances.filter((i) => i.team === 1).length;
  assert.equal(wrecks(), 0);
  b.fell(foe); foe.alive = false;
  assert.equal(wrecks(), 0);
  foe.alive = true; foe.x = me.x + 3; foe.y = me.y; m.teams[0].teamVisible.add(foe.id);
  assert.equal(wrecks(), 1);
  b.fell(foe); foe.alive = false;
  assert.equal(wrecks(), 1);
  b.clear();
  assert.equal(wrecks(), 0);
});

test('the match is the same with the 2D view, with the 3D view, and when switching in between', () => {
  const play = (how: '2d' | '3d' | 'both'): string => {
    const m = new Match({ seed: 9, humanTeam: 0, map: 'ruins' }), ctl = new HumanController(m, 0), view = new MatchView(m, 0), b = new FrameBuilder(m, view, pack, containerSizes(pack.models)), c = cam(m);
    m.listeners.push((e) => { if (e.type === 'shot') b.fired(e.actor); if (e.type === 'kill') { const a = m.actors.get(e.victim); if (a) b.fell(a); } });
    for (let t = 0; t < 60 * 45; t++) {
      if (t === 30) ctl.keyDown('KeyW', { shift: false, ctrl: false });
      if (t === 400) ctl.steer(0.4);
      if (t === 900) ctl.mouseDown(0, 0, 0, { shift: false, ctrl: false });
      ctl.onTick();
      if (how === '3d' || (how === 'both' && t % 600 < 300)) {
        b.remember(); b.between(0.5);
        const a = b.shown(m.mainOf(0));
        c.update(1 / 60, a.x, a.y, a.theta);
        if (t % 5 === 0) b.build(1 / 12, c.at(1.6), m.mainOf(0), []);
      }
      m.step();
    }
    return JSON.stringify([m.tick, m.replay, [...m.actors.values()]]);
  };
  const flat = play('2d');
  assert.equal(play('3d'), flat);
  assert.equal(play('both'), flat);
});

test('the simple models keep to their budgets', () => {
  assert.ok(pack.models.minion_far.indices / 3 <= 3000 && pack.models.main_far.indices / 3 <= 5000);
  for (const u of ['minion', 'main']) assert.deepEqual(pack.models[`${u}_far`].nodes, pack.models[u].nodes);
});

test('a damaged or old model file is refused with a reason', () => {
  const { data, ...json } = pack;
  assert.throws(() => checkPack(json, data.slice(0, 100)), /bytes/);
  assert.throws(() => checkPack({ ...json, format: 'x' }, data), /format/);
  const models = { ...json.models }; delete (models as Record<string, unknown>).main;
  assert.throws(() => checkPack({ ...json, models }, data), /main is missing/);
});

test('the camera turns all the way around the Main, keeps it in one place of the picture, and returns only for a player who drives on', () => {
  const c = new FollowCamera(), spot = (): number[] => { const p = project(c.at(1.6).viewProjection, toWorld3(40, 30, 0.4)); return [p[0] / p[3], p[1] / p[3]]; };
  const run = (n: number, moving = false): void => { for (let i = 0; i < n; i++) c.update(1 / 60, 40, moving ? 30 + (i % 2) * 0.02 : 30, 0); };
  run(60);
  const home = spot(), behind = c.at(1.6).eye;
  assert.ok(behind[0] < -10); // behind a Main that looks along +x
  for (let i = 0; i < 8; i++) {
    c.turnBy(Math.PI / 4); run(60);
    const p = spot();
    assert.ok(Math.hypot(p[0] - home[0], p[1] - home[1]) < 0.01);
    if (i === 3) assert.ok(c.at(1.6).eye[0] > -10, 'in front of it');
  }
  assert.ok(Math.hypot(...c.at(1.6).eye.map((v, i) => v - behind[i])) < 0.05, 'a full turn');
  c.turnBy(2); run(300);
  assert.ok(Math.abs(c.around - 2) < 1e-6, 'it stays while the Main stands');
  c.returns = false; run(300, true);
  assert.ok(Math.abs(c.around - 2) < 1e-6, 'and for a spectator');
  c.returns = true; c.holding = true; run(300, true);
  assert.ok(Math.abs(c.around - 2) < 1e-6, 'and while the button is held');
  c.holding = false; run(300, true);
  assert.ok(Math.abs(c.around) < 0.01);
  c.mode = 'first'; c.turnBy(9);
  assert.ok(Math.abs(c.around - Math.PI / 3) < 1e-6, 'in first person 60 degrees and no more');
});

test('recoil is slight, goes the right way and settles', () => {
  for (const mode of ['follow', 'first'] as const) for (const kind of ['recoil', 'hit'] as const) {
    const c = new FollowCamera(); c.mode = mode;
    c.update(1 / 60, 40, 30, 0);
    const from = c.at(1.6).eye;
    c.jolt(kind, -1, 0, 1); // pushed back
    let most = 0;
    for (let i = 0; i < 60; i++) { c.update(1 / 120, 40, 30, 0); most = Math.min(most, c.at(1.6).eye[0] - from[0]); }
    assert.ok(most < -0.015 && most > -0.16, `${mode} ${kind}: ${most}`);
    assert.ok(Math.abs(c.at(1.6).eye[0] - from[0]) < 0.003);
    for (let i = 0; i < 40; i++) { c.jolt(kind, -1, 0, 1); c.update(1 / 60, 40, 30, 0); assert.ok(from[0] - c.at(1.6).eye[0] <= CAMERA.jolt.most + 1e-9); }
  }
});

test('a unit that is hit rocks away from the hit, never into a neighbour; a hidden one does not', () => {
  const m = new Match({ seed: 1, humanTeam: 0 }), [a, n] = m.soldiers(0), view = new MatchView(m, 0), b = new FrameBuilder(m, view, pack, containerSizes(pack.models));
  b.cull = false;
  Object.assign(a, { x: 40, y: 30, theta: 1 }); Object.assign(n, { x: 40, y: 25 });
  const top = (dt: number): number[] => { const f = b.build(dt, cam(m).at(1.6), m.mainOf(0), []), i = f.instances.find((v) => Math.hypot(v.matrices[0][12] - toWorld3(a.x, a.y)[0], v.matrices[0][13] - toWorld3(a.x, a.y)[1]) < 1e-3 && v.team === 0) as Instance; const u = i.matrices[0], k = Math.hypot(u[8], u[9], u[10]); return [u[8] / k, u[9] / k, reachOf(i, a.x, a.y)]; };
  top(0.01);
  b.jolt({ kind: 'hit', id: a.id, dx: 1, dy: 0, strength: 1 });
  const free = top(0.04);
  assert.ok(free[0] > 0.03 && free[0] < 0.12 && Math.abs(free[1]) < 1e-6, String(free));
  for (let i = 0; i < 60; i++) top(0.02);
  b.jolt({ kind: 'hit', id: a.id, dx: 0, dy: 1, strength: 1 }); // down on the map is -y in 3D
  assert.ok(top(0.04)[1] < -0.03);
  n.x = a.x + a.radius + n.radius + 0.01; n.y = a.y;
  b.jolt({ kind: 'hit', id: a.id, dx: 1, dy: 0, strength: 1 });
  for (let i = 0; i < 10; i++) assert.ok(top(0.01)[2] <= a.radius + 0.006);
  const foe = m.soldiers(1)[0];
  m.teams[0].teamVisible.delete(foe.id);
  b.jolt({ kind: 'hit', id: foe.id, dx: 1, dy: 0, strength: 1 });
  m.teams[0].teamVisible.add(foe.id);
  const g = b.build(0.02, cam(m).at(1.6), m.mainOf(0), []).instances.find((i) => i.team === 1) as Instance;
  assert.ok(Math.abs(g.matrices[0][8]) < 1e-9 && Math.abs(g.matrices[0][9]) < 1e-9);
});

test('a visible shot jolts the shooter and the one it hits, through the 2D renderer\'s own rules', () => {
  const got: string[] = [], t = new ImpactTracker(() => 0);
  t.onJolt = (j) => got.push(`${j.kind} ${j.id} ${j.dx} ${j.dy}`);
  t.recoil(1, 5, 0); t.hit(2, 3, 0, 0.5); t.lunge(3, 0, 2);
  assert.deepEqual(got, ['recoil 1 -1 0', 'hit 2 1 0', 'lunge 3 0 1']);
});
