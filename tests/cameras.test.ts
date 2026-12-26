/** The cameras a player chooses, on the computer and on the phone: what each shows, changing over while playing, following a soldier and its death, and that none of them shows or sends more. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { CAMERA_VIEWS, GLIDE, Tail, edgePoint, parseCamera, shortWay, type CameraView } from '../src/client/cameras.js';
import { HumanController } from '../src/client/controller.js';
import { FlatCamera } from '../src/client/flatCamera.js';
import { FirstPerson, Pace } from '../src/client/phone/first.js';
import { Tilt, TILT, TiltSensor, attitude, parseTilt } from '../src/client/phone/tilt.js';
import { Renderer } from '../src/client/renderer.js';
import { Subject } from '../src/client/subject.js';
import { MatchView } from '../src/client/view.js';
import { CAMERA, FollowCamera } from '../src/client/view3d/camera.js';
import { containerSizes } from '../src/client/view3d/covers.js';
import { FrameBuilder, type FrameData } from '../src/client/view3d/frame.js';
import { checkPack } from '../src/client/view3d/models.js';
import { project, toWorld3 } from '../src/client/view3d/space.js';
import { MAP_IDS } from '../src/engine/arena.js';
import { Match } from '../src/engine/match.js';
import { baselineDirectors, fingerprint, stepN } from './helpers.js';
import { PhoneBot, bout } from './phoneBot.js';

const near = (a: number, b: number, e = 1e-6): boolean => Math.abs(a - b) <= e, dir = new URL('../assets/models/web/', import.meta.url), bin = fs.readFileSync(new URL('models.bin', dir));
const pack = checkPack(JSON.parse(fs.readFileSync(new URL('models.json', dir), 'utf8')), bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) as ArrayBuffer);
const lens = (): FlatCamera => { const c = new FlatCamera({ arena: [100, 60], metres: 30, lead: 0.14, pad: 4, most: 44 }); c.area(800, 360, 60); return c; };
const settle = (c: FlatCamera, u: { x: number; y: number; theta: number }): void => { for (let i = 0; i < 200; i++) c.update(1 / 60, u); };

test('flat pictures: the whole arena, a unit that looks up, and a unit in a map that does not turn; a finger lands where it points', () => {
  for (const theta of [0, 1, -2.5, Math.PI]) {
    const u = { x: 30, y: 40, theta }, c = lens(), ahead = { x: u.x + Math.cos(theta) * 3, y: u.y + Math.sin(theta) * 3 };
    settle(c, u);
    for (const [x, y] of [[0, 0], [100, 0], [0, 60], [100, 60]]) { const p = c.toScreen(x, y); assert.ok(p.x >= 0 && p.x <= 800 && p.y >= 60 && p.y <= 360); }
    c.set('fixed'); settle(c, u);
    let p = c.toScreen(u.x, u.y), q = c.toScreen(ahead.x, ahead.y);
    assert.ok(near(p.x, 400) && near(p.y, 210) && near(shortWay(Math.atan2(q.y - p.y, q.x - p.x) - theta), 0));
    c.set('follow'); settle(c, u);
    p = c.toScreen(u.x, u.y); q = c.toScreen(ahead.x, ahead.y);
    assert.ok(near(p.x, 400, 1e-3) && p.y > 230 && p.y < 300 && near(q.x, p.x, 1e-3) && q.y < p.y - 10, 'it looks up');
    for (const v of ['global', 'fixed', 'follow'] as const) { c.set(v); c.update(0.2, u); const w = c.toWorld(123, 234), s = c.toScreen(w.x, w.y); assert.ok(near(s.x, 123) && near(s.y, 234), `also while it travels: ${v}`); }
  }
});

test('flat pictures: changing the camera or the unit glides without a jump, by the short way round; two fingers look away and one button brings back', () => {
  const c = lens(), u = { x: 30, y: 40, theta: 3 };
  settle(c, u);
  const run = (n: number): number => { let most = 0, last = c.toScreen(u.x, u.y); for (let i = 0; i < n; i++) { c.update(1 / 60, u); const p = c.toScreen(u.x, u.y); most = Math.max(most, Math.hypot(p.x - last.x, p.y - last.y)); last = p; } return most; };
  for (const v of ['follow', 'global', 'fixed', 'follow', 'fixed', 'global', 'follow'] as const) { c.set(v); assert.ok(c.gliding); const a0 = c.angle; assert.ok(run(Math.ceil(GLIDE * 60) + 2) < 60, v); assert.ok(!c.gliding && Math.abs(shortWay(c.angle - a0)) <= Math.PI); }
  Object.assign(u, { x: 80, y: 10, theta: -1 }); c.glide();
  c.update(1 / 60, u);
  assert.ok(Math.hypot(c.lens.cx - 30, c.lens.cy - 40) < 10, 'not there at once');
  c.set('fixed'); settle(c, u);
  c.look(50, 20, 1, 300, 200);
  assert.ok(c.away && near(c.toScreen(u.x, u.y).x, 450, 0.5));
  c.look(0, 0, 0.5, 300, 200); c.back(); settle(c, u);
  assert.ok(!c.away && near(c.toScreen(u.x, u.y).x, 400));
  c.calm = true; c.set('global'); c.update(0, u);
  assert.ok(!c.gliding && near(c.lens.cx, 50), 'less motion: at once');
});

test('3D: every camera keeps its promise, and goes from any one to any other without a jump, never below the floor', () => {
  const c = new FollowCamera(), go = (n: number, theta = 1): void => { for (let i = 0; i < n; i++) { c.update(1 / 60, 40, 30, theta); c.at(1.7); } };
  const on = (x: number, y: number): [number, number, number] => { const p = project(c.at(1.7).viewProjection, toWorld3(x, y, 0.4)); return [p[0] / p[3], p[1] / p[3], p[3]]; };
  go(100);
  for (const v of ['global', 'fixed', 'first', 'follow', 'first', 'global', 'follow', 'fixed', 'global', 'first', 'fixed', 'follow'] as CameraView[]) {
    let last = c.at(1.7);
    c.go(v);
    for (let i = 0; i < 60; i++) {
      c.update(1 / 60, 40, 30, 1);
      const e = c.at(1.7), step = Math.hypot(...e.eye.map((k, j) => k - last.eye[j]));
      assert.ok(step < 7 && e.eye[2] > 0.3 && e.viewProjection.every(Number.isFinite), `${v} ${step}`);
      if (i < 20) assert.equal(e.first, false, 'seen from outside until it has arrived');
      last = e;
    }
    assert.equal(last.first, v === 'first');
    go(60);
    if (v === 'global') for (const [x, y] of [[0, 0], [100, 0], [0, 60], [100, 60]]) { const p = on(x, y); assert.ok(p[2] > 0 && Math.abs(p[0]) <= 1 && Math.abs(p[1]) <= 1); }
    const before = on(40, 24);
    go(100, 2.5);
    if (v === 'global' || v === 'fixed') { const p = on(40, 24); assert.ok(near(p[0], before[0], 1e-3) && near(p[1], before[1], 1e-3) && p[1] > on(40, 30)[1] && near(p[0], on(40, 30)[0], 0.02), 'it does not turn, and up is up on the map'); }
    if (v === 'follow') { const p = on(40 + Math.cos(2.5) * 4, 30 + Math.sin(2.5) * 4); assert.ok(Math.abs(p[0]) < 0.02 && p[1] > on(40, 30)[1]); }
    go(100);
  }
  // by hand: all round a unit, 60 degrees over the arena, and neither is undone by driving
  const yaw = (): number => { const e = c.at(1.7); return Math.atan2(-(e.target[1] - e.eye[1]), e.target[0] - e.eye[0]); }, off = (): number => shortWay(yaw() + Math.PI / 2);
  const drive = (n: number): void => { for (let i = 0; i < n; i++) { c.update(1 / 60, 40, 30 + (i % 2) * 0.05, 1); c.at(1.7); } };
  c.go('fixed'); go(60); c.turnBy(2.5); drive(200);
  assert.ok(near(off(), 2.5, 1e-3)); const p = on(40, 30); assert.ok(Math.abs(p[0]) < 0.05 && Math.abs(p[1]) < 0.3, 'the unit stays in the middle');
  c.centre(); drive(60); assert.ok(near(off(), 0, 1e-3));
  for (const side of [1, -1]) {
    c.go('fixed'); go(60); c.go('global'); go(60); c.turnBy(9 * side); drive(200);
    assert.ok(near(off(), (side * Math.PI) / 3, 1e-3), 'sixty degrees');
    for (const [x, y] of [[0, 0], [100, 0], [0, 60], [100, 60]]) { const q = on(x, y); assert.ok(q[2] > 0 && Math.abs(q[0]) <= 1 && Math.abs(q[1]) <= 1, 'still the whole arena'); }
  }
});

test('first person: a soldier\'s eyes are lower than a Main\'s; the mouse and the phone look aside, each within its limits, and back', () => {
  const c = new FollowCamera(), yaw = (): number => { const e = c.at(1.7); return Math.atan2(-(e.target[1] - e.eye[1]), e.target[0] - e.eye[0]); };
  c.mode = 'first'; c.update(0, 40, 30, 0);
  const high = c.at(1.7).eye[2]; c.size = 0.7;
  assert.ok(near(c.at(1.7).eye[2], high * 0.7));
  const run = (n: number, drives = false): void => { for (let i = 0; i < n; i++) c.update(1 / 60, 40, 30 + (drives ? (i % 2) * 0.05 : 0), 0); };
  c.turnBy(9); run(60); assert.ok(near(yaw(), Math.PI / 3, 1e-3), 'the mouse: 60 degrees'); c.turnBy(-9); run(60); assert.ok(near(yaw(), -Math.PI / 3, 1e-3));
  run(300, true); assert.ok(near(yaw(), 0, 1e-2), 'and it looks ahead again once the Main drives on'); c.centre(); run(60);
  c.glances = true; c.turnBy(1); assert.ok(near(yaw(), 1, 1e-6) && c.aside);
  c.turnBy(9); assert.ok(near(yaw(), CAMERA.glance.max, 1e-6));
  c.centre(); assert.ok(near(yaw(), 0, 1e-6) && !c.aside);
  c.tilted.yaw = -0.5; assert.ok(near(yaw(), -0.5, 1e-6));
});

test('the tail: own soldiers only, next and previous all the way round, and back to the Main when it falls', () => {
  const t = new Tail();
  assert.equal(t.follow([], 3), false); assert.equal(t.follow([1, 2], 3), false); assert.equal(t.soldier, null);
  assert.ok(t.follow([4, 7, 9], 7)); assert.ok(t.step([4, 7, 9], 1)); assert.equal(t.soldier, 9);
  t.step([4, 7, 9], 1); assert.equal(t.soldier, 4); t.step([4, 7, 9], -1); assert.equal(t.soldier, 9);
  assert.equal(t.lost([4, 7, 9]), false); assert.equal(t.lost([4, 7]), true); assert.equal(t.soldier, null); assert.equal(t.lost([4, 7]), false);
  assert.deepEqual([parseCamera('fixed'), parseCamera('x'), parseCamera(null, 'global')], ['fixed', 'follow', 'global']);
  const e = edgePoint(800, 400, 1, 0, { x: 40, top: 60, bottom: 20 });
  assert.deepEqual([e.x, e.y, e.angle], [760, 220, 0]);
});

function screen(): { c: HTMLCanvasElement; texts: string[] } {
  const texts: string[] = [], ctx: any = new Proxy({}, { get(t: any, p: string) { return p in t ? t[p] : p === 'fillText' ? (s: string) => texts.push(s) : () => {}; }, set(t: any, p: string, v: unknown) { t[p] = v; return true; } });
  return { texts, c: { width: 1200, height: 720, getContext: () => ctx, getBoundingClientRect: () => ({ width: 1200, height: 720, left: 0, top: 0 }) } as unknown as HTMLCanvasElement };
}

test('the computer: the camera follows an own soldier in every view, the player goes on driving the Main, and its death brings the camera back in the same view', () => {
  for (const v of CAMERA_VIEWS.filter((k) => k !== 'global')) {
    const m = new Match({ seed: 4, humanTeam: 0 }), view = new MatchView(m, 0), s = new Subject(m, view), r = new Renderer(screen().c, m, view, s), ctl = new HumanController(m, 0), main = m.mainOf(0);
    r.look(v);
    const [a, b] = m.soldiers(0), order = JSON.stringify([a.squadSlot, a.ai.task, m.teams[0].squads]);
    assert.equal(s.follow(m.soldiers(1)[0].id), false, 'never an enemy'); assert.equal(s.unit, main);
    assert.ok(s.follow(a.id)); assert.equal(s.unit, a);
    assert.equal(JSON.stringify([a.squadSlot, a.ai.task, m.teams[0].squads]), order); assert.equal(m.replay.inputs.length, 0, 'the match is not told');
    ctl.keyDown('KeyW', { shift: false, ctrl: false });
    const x = main.x; stepN(m, 40);
    assert.ok(main.x > x + 1, 'the keys drive the Main');
    for (let i = 0; i < 60; i++) r.draw(ctl, false, 1 / 60);
    const p = r.camera.toScreen(a.x, a.y);
    assert.ok(Math.hypot(p.x - 600, p.y - 360) < 160);
    s.step(1); assert.equal(s.unit, b); s.step(-1); assert.equal(s.unit, a);
    a.hp = 0; m.step();
    let told = 0; s.onChange = () => { told++; r.camera.glide(); };
    assert.equal(s.check(), true); assert.deepEqual([s.unit === main, told, r.camera.mode], [true, 1, v === 'first' ? 'follow' : v]);
    r.draw(ctl, false, 1 / 60); assert.ok(r.camera.gliding, 'smoothly');
    assert.equal(s.check(), false);
  }
  const m = new Match({ seed: 4, humanTeam: null });
  assert.equal(new Subject(m, new MatchView(m, null)).follow(), false, 'a spectator follows no soldier');
  const two = new Match({ seed: 4, humanTeam: null, humanTeams: [0, 1] }), shared = new MatchView(two, null, 'both', 'all'), r = new Renderer(screen().c, two, shared, new Subject(two, shared));
  r.look('follow'); assert.equal(r.camera.mode, 'global', 'the neutral screen has its own camera');
});

test('no camera shows a hidden enemy, on any map: neither the flat picture nor 3D, from the Main or from a soldier', () => {
  let hidden = 0;
  MAP_IDS.forEach((map, i) => {
    const m = new Match({ seed: 20 + i, humanTeam: null, map }), d = baselineDirectors(m), view = new MatchView(m, null, 'p1'), b = new FrameBuilder(m, view, pack, containerSizes(pack.models));
    b.cull = false;
    for (let k = 0; k < 20 && !m.result.over; k++) {
      stepN(m, 150, d);
      const own = m.live.filter((a) => a.team === 0), seen = m.live.filter((a) => a.team === 1 && m.teams[0].teamVisible.has(a.id)).length;
      hidden += m.live.length - own.length - seen;
      for (const v of CAMERA_VIEWS) for (const unit of [m.mainOf(0), m.soldiers(0)[0]]) {
        if (!unit?.alive) continue;
        const c = new FollowCamera(); c.mode = v; c.update(0, unit.x, unit.y, unit.theta);
        const f = b.build(0.02, c.at(1.7), unit, []);
        assert.equal(f.instances.filter((x) => x.team === 1).length, seen); assert.equal(f.lamps.filter((l) => l.team === 1).length, seen);
      }
    }
  });
  assert.ok(hidden > 300, String(hidden));
});

test('choosing cameras while playing changes nothing in the match', () => {
  const play = (cameras: boolean): string => {
    const m = new Match({ seed: 77, humanTeam: null }), d = baselineDirectors(m), view = new MatchView(m, null, 'p1'), s = new Subject(m, view), r = new Renderer(screen().c, m, view, s);
    for (let i = 0; i < 2400; i++) { for (const x of d) x.poll(m); m.step(); if (cameras && i % 10 === 0) { r.look(CAMERA_VIEWS[(i / 70) % 4 | 0]); s.check(); r.draw(null, false, 1 / 6); } }
    return fingerprint(m);
  };
  assert.equal(play(true), play(false));
});

// ------------------------------------------------------------------ the phone
test('the phone\'s first person is made of nothing but its messages: same units, same places, no other', () => {
  const m = new Match({ seed: 9, humanTeam: null, humanTeams: [0, 1] }), drawn: FrameData[] = [];
  const stage = { draw: (f: FrameData) => { drawn.push(f); }, setArena() {}, resize() {}, dispose() {}, lost: false, detail: 1 };
  let first: FirstPerson | null = null;
  const bots = [new PhoneBot(m, 0, 3, (msg) => {
    if (msg.t === 'begin') first = new FirstPerson(stage as any, pack, msg.side, msg.zone, msg.supply);
    else if (msg.t === 'walls') first!.addWalls(msg.v); else if (msg.t === 'events') first!.happen(msg.v, 0);
  }), new PhoneBot(m, 1, 4)];
  const ctx = screen().c.getContext('2d') as CanvasRenderingContext2D;
  let foes = 0;
  for (let i = 0; i < 3600 && !m.result.over; i++) {
    bout(m, bots);
    if (i % 20) continue;
    const s = bots[0].state!, who = i % 40 ? s.u.find((u) => u[1])![0] : s.u[s.u.length - 1][0];
    if (i === 0) first!.arrive({ x: 8, y: 30, theta: 0 });
    first!.draw(ctx, 740, 360, 2, 1 / 30, i, { tick: s.k, own: s.u, seen: s.e, state: s }, who, 90);
    const f = drawn[drawn.length - 1];
    assert.equal(f.lamps.length, s.u.length + s.e.length);
    assert.deepEqual(f.lamps.filter((l) => l.team === 1).map((l) => [l.x, l.y]).sort(), s.e.map((e) => [e[2], e[3]]).sort());
    assert.equal(f.instances.some((x) => x.model === 'crate_closed'), s.g === 1);
    foes += s.e.length;
  }
  assert.ok(foes > 20 && drawn.every((f) => f.instances.length > 0));
});

test('the phone\'s 3D picture has every camera: it goes from one to the other, a tap finds the place it is on, and two fingers turn it', () => {
  const m = new Match({ seed: 9, humanTeam: null, humanTeams: [0, 1] }), stage = { draw() {}, setArena() {}, resize() {}, dispose() {}, lost: false, detail: 1 };
  let p: FirstPerson | null = null;
  const bots = [new PhoneBot(m, 0, 3, (msg) => { if (msg.t === 'begin') p = new FirstPerson(stage as any, pack, msg.side, msg.zone, msg.supply); else if (msg.t === 'walls') p!.addWalls(msg.v); }), new PhoneBot(m, 1, 4)];
  const ctx = screen().c.getContext('2d') as CanvasRenderingContext2D;
  for (let i = 0; i < 60; i++) bout(m, bots);
  const s = bots[0].state!, me = s.u.find((u) => u[1])!, f = p! as FirstPerson;
  const draw = (n: number): void => { for (let i = 0; i < n; i++) f.draw(ctx, 740, 360, 2, 1 / 30, i, { tick: s.k, own: s.u, seen: s.e, state: s }, me[0], 90); };
  for (const v of CAMERA_VIEWS) {
    f.going = 1;
    f.arrive({ x: me[2], y: me[3], theta: me[4] }, v); draw(60);
    assert.equal(f.camera.mode, v); assert.equal(f.camera.gliding, false);
    if (v === 'first') continue;
    const at = f.toScreen(me[2], me[3], 0.4)!, back = f.toWorld(at.x, at.y)!;
    assert.ok(at.x > 0 && at.x < 740 && at.y > 0 && at.y < 360, `${v}: the Main is in the picture`);
    assert.ok(Math.hypot(back.x - me[2], back.y - me[3]) <= f.reach, `${v}: a tap finds it`);
    assert.equal(f.aside, false);
    const zoom = f.camera.zoom;
    f.look(-40, 0, 1.2); draw(5);
    assert.ok(f.aside && f.camera.around > 0.3, `${v}: turned by hand`);
    assert.ok(v === 'global' || f.camera.zoom < zoom, 'apart is closer');
    f.camera.centre(); assert.equal(f.aside, false);
  }
  f.arrive({ x: me[2], y: me[3], theta: me[4] }, 'global'); draw(60);
  for (const [x, y] of [[0, 0], [100, 0], [0, 60], [100, 60]]) { const q = f.toScreen(x, y, 0)!; assert.ok(q.x >= 0 && q.x <= 740 && q.y >= 0 && q.y <= 360, 'the whole arena'); }
});

test('the phone\'s first person looks ahead again by itself once the Main drives, not while it stands', () => {
  const c = new FollowCamera();
  c.glances = true; c.mode = 'first'; c.update(0, 40, 30, 0);
  c.turnBy(1);
  for (let i = 0; i < 90; i++) c.update(1 / 30, 40, 30, 0);
  assert.equal(c.aside, true);
  for (let i = 0; i < 90; i++) c.update(1 / 30, 40 + i * 0.1, 30, 0);
  assert.equal(c.aside, false);
});

test('first person is given up only by a phone that is slow for many pictures, not by one that stutters once', () => {
  const run = (ms: (i: number) => number, n = 300): number[] => { const p = new Pace(), out: number[] = []; for (let i = 0; i < n; i++) { const v = p.add(ms(i)); if (v !== null) out.push(v); } return out; };
  assert.ok(run(() => 16.7).every((v) => v <= Pace.most));
  assert.ok(run((i) => (i % 20 ? 17 : 300)).every((v) => v <= Pace.most), 'a stutter');
  assert.ok(run((i) => (i < 15 ? 900 : 17)).every((v) => v <= Pace.most), 'shaders at the start');
  assert.ok(run(() => 50)[0] > Pace.most);
  assert.ok(run(() => 400, 30).length > 0, 'a hopeless one is not made to wait for sixty pictures');
});

// ------------------------------------------------------------------ tilting
test('tilting: turning and tipping the phone gives the same look in both landscape directions, upright, slanted and nearly flat', () => {
  const deg = (v: number): number => (v * Math.PI) / 180;
  /** the browser's three angles for a phone whose screen is `turned`, looking to `yaw` (clockwise) and `pitch` (up) */
  const held = (yaw: number, pitch: number, turned: number): [number, number, number] => {
    const [Y, P, S] = [deg(yaw), deg(pitch), deg(turned)], f = [Math.sin(Y) * Math.cos(P), Math.cos(Y) * Math.cos(P), Math.sin(P)], u = [-Math.sin(Y) * Math.sin(P), -Math.cos(Y) * Math.sin(P), Math.cos(P)], r = [f[1] * u[2] - f[2] * u[1], f[2] * u[0] - f[0] * u[2], f[0] * u[1] - f[1] * u[0]];
    const x = r.map((v, i) => v * Math.cos(S) + u[i] * Math.sin(S)), y = r.map((v, i) => -v * Math.sin(S) + u[i] * Math.cos(S)), z = f.map((v) => -v); // columns: the phone's right, top, front
    const beta = Math.asin(Math.max(-1, Math.min(1, y[2]))), alpha = Math.atan2(-y[0], y[1]), gamma = Math.atan2(-x[2], z[2]);
    return [alpha, beta, gamma].map((v) => (v * 180) / Math.PI) as [number, number, number];
  };
  for (const turned of [90, 270, -90, 0]) for (const pitch of [-5, -30, -50, -70]) for (const yaw of [-60, 0, 25, 170]) {
    const a = attitude(...held(yaw, pitch, turned), turned);
    assert.ok(Math.abs(shortWay(a.yaw - deg(yaw))) < 1e-6 && Math.abs(a.pitch - deg(pitch)) < 1e-6, `${turned} ${pitch} ${yaw}`);
  }
});

test('tilting: a dead zone, limits, sensitivity, smoothing and centring; it looks and never steers', () => {
  const t = new Tilt(), at = (yaw: number, pitch = -0.6): void => t.feel({ yaw, pitch }), look = (n = 200): { yaw: number; down: number } => { let r = t.look(0); for (let i = 0; i < n; i++) r = t.look(1 / 60); return r; };
  at(1); assert.deepEqual(look(), { yaw: 0, down: 0 }, 'where it is held first is straight ahead');
  at(1 + TILT.dead * 0.9); assert.equal(look().yaw, 0);
  at(1.3); const small = look().yaw; assert.ok(near(small, (0.3 - TILT.dead) * TILT.sensitivity.start, 1e-6));
  t.settings = parseTilt({ sensitivity: 2 }); assert.ok(near(look().yaw, (0.3 - TILT.dead) * 2, 1e-6));
  at(1 + 3); assert.ok(near(look().yaw, TILT.yaw, 1e-6));
  at(1, -0.3); assert.ok(look().down < 0, 'tipped up looks up');
  at(1.3); t.settings = parseTilt({ smooth: 0.3 }); t.centre(); at(1.8); const one = t.look(1 / 60).yaw; assert.ok(one > 0 && one < 0.1);
  t.centre(); assert.ok(near(look().yaw, 0));
  assert.deepEqual(parseTilt({ on: 'yes', sensitivity: 99, smooth: -1 }), { on: false, sensitivity: TILT.sensitivity.max, smooth: 0 });
  assert.equal(parseTilt(undefined).on, false, 'off unless chosen');
});

test('the motion sensor: not over http, not without a sensor, only after a yes; and each no has its reason', async () => {
  const world = (o: { secure?: boolean; sensor?: boolean; answer?: string | Error }): { w: any; tell(): void } => {
    const heard: ((e: any) => void)[] = [];
    const kind: any = o.answer === undefined ? {} : { requestPermission: async () => { if (o.answer instanceof Error) throw o.answer; return o.answer; } };
    return { tell: () => heard.forEach((f) => f({ alpha: 10, beta: 20, gamma: 30 })), w: { isSecureContext: o.secure !== false, ...(o.sensor === false ? {} : { DeviceOrientationEvent: kind }), screen: { orientation: { angle: 90 } }, setTimeout: (f: () => void) => setTimeout(f, 20), clearTimeout, addEventListener: (_: string, f: any) => heard.push(f), removeEventListener: (_: string, f: any) => { const i = heard.indexOf(f); if (i >= 0) heard.splice(i, 1); } } };
  };
  const start = async (o: Parameters<typeof world>[0], speak = false): Promise<TiltSensor> => { const { w, tell } = world(o), s = new TiltSensor(new Tilt(), w as Window); await s.start(); if (speak) tell(); await new Promise((ok) => setTimeout(ok, 40)); return s; };
  assert.equal((await start({ secure: false })).state, 'insecure');
  assert.equal((await start({ sensor: false })).state, 'missing');
  assert.equal((await start({ answer: 'denied' })).state, 'refused');
  assert.equal((await start({ answer: new Error('no tap') })).state, 'refused');
  assert.equal((await start({})).state, 'silent');
  assert.equal((await start({ answer: 'granted' }, true)).state, 'on');
  const s = await start({}, true); assert.equal(s.state, 'on'); s.stop(); assert.equal(s.state, 'off');
});
