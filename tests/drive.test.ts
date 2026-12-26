/** Direct movement with the phone's stick (src/client/drive.ts), from the message of the phone to the Main's track. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DRIVE, Drive, turnTo } from '../src/client/drive.js';
import { PhonePlayer } from '../src/client/phones/player.js';
import { DEFAULT_CONTROLS, type StateMessage } from '../src/client/phones/protocol.js';
import { DT, MAIN, MOVING_SPEED_THRESHOLD } from '../src/engine/constants.js';
import { Match } from '../src/engine/match.js';
import { playReplay } from '../src/engine/replay.js';
import type { Actor } from '../src/engine/types.js';
import { clearSoldiers, fingerprint, put } from './helpers.js';

const rad = (d: number): number => (d * Math.PI) / 180, close = (a: number, b: number, e = 0.02): boolean => Math.abs(turnTo(a, b)) < e;
class Phone {
  readonly m: Match; readonly a: Actor; readonly p: PhonePlayer; state!: StateMessage; now = 1000;
  private n = 0;
  constructor(heading = 0, seed = 3, x = 50, y = 38) {
    this.m = new Match({ seed, humanTeam: 0, map: 'plains' });
    clearSoldiers(this.m);
    this.a = this.m.mainOf(0);
    put(this.a, x, y, heading);
    this.p = new PhonePlayer(this.m, 0, { must() {}, latest: (j) => { this.state = JSON.parse(j) as StateMessage; } }, { ...DEFAULT_CONTROLS });
  }
  /** The stick at `deg` clockwise from up for `ticks`, told ten times a second as the phone does. */
  hold(push: number, deg: number | null, power = 1, ticks = 60, more: { sprint?: boolean; fire?: 0 | 1 | 2; each?: () => void; silent?: boolean } = {}): this {
    for (let i = 0; i < ticks; i++) {
      if (i % 6 === 0 && !more.silent) this.p.receive({ t: 'c', n: ++this.n, p: push, s: deg === null ? null : [Math.round(rad(deg) * 100) / 100, power], r: more.sprint ? 1 : 0, f: more.fire ?? 0 }, this.now, true);
      this.p.beforeTick(this.now);
      this.m.step();
      this.p.afterTick();
      this.now += 1000 / 60;
      more.each?.();
    }
    return this;
  }
}
const HEADINGS = [0, 90, 180, -90, 37, -143];

test('up, right, left and half-way: the Main turns once to that side of where it faced, and drives on straight, whatever its heading was', () => {
  for (const h of HEADINGS) for (const to of [0, 45, 90, -90, 135, -135]) {
    const f = new Phone(rad(h)), x = f.a.x, y = f.a.y;
    let turned = 0, last = f.a.theta, back = false;
    f.hold(1, to, 1, 100, { each: () => { turned += turnTo(last, f.a.theta); last = f.a.theta; back ||= f.a.speed < 0; } });
    assert.ok(close(f.a.theta, rad(h + to), 0.01), `${h} ${to}`);
    assert.ok(Math.abs(turned - rad(to)) < 0.01, 'once, and no further');
    assert.ok(!back && Math.abs(f.a.speed - MAIN.forward) < 1e-6);
    assert.ok(close(Math.atan2(f.a.y - y, f.a.x - x), rad(h + to), 0.35), 'it went that way');
  }
});

test('the turn and the speed are the engine\'s own: never faster than the keys, and slower where the host says so', () => {
  const f = new Phone(), max = MAIN.turnRate * DT + 1e-9;
  let last = 0, speed = 0, most = 0;
  f.hold(1, 135, 1, 90, { each: () => { const t = Math.abs(turnTo(last, f.a.theta)); assert.ok(t <= max && Math.abs(f.a.speed - speed) <= MAIN.accel * DT + 1e-9); most = Math.max(most, t); last = f.a.theta; speed = f.a.speed; } });
  assert.ok(most > max - 1e-6);
  const g = new Phone();
  g.p.controls = { ...DEFAULT_CONTROLS, turn: 0.5 };
  g.hold(1, 90, 1, 20);
  assert.ok(Math.abs(g.a.theta - rad(30)) < 1e-6);
});

test('how far the stick is pushed sets the speed; a little only turns; beyond the edge sprints; every new push begins from the new heading', () => {
  const f = new Phone(rad(20));
  assert.ok(Math.abs(f.hold(1, 0, 0.5, 60).a.speed - 2) < 1e-6);
  const g = new Phone(rad(20));
  g.hold(1, 90, 0, 60);
  assert.ok(close(g.a.theta, rad(110)) && Math.abs(g.a.speed) < 1e-9 && Math.hypot(g.a.x - 50, g.a.y - 38) < 1e-9, 'it turned on the spot');
  g.hold(1, 0, 0, 60);
  assert.ok(close(g.a.theta, rad(110)), 'up is straight on from there, not back');
  g.hold(1, null, 0, 20).hold(1, 90, 0, 60);
  assert.ok(close(g.a.theta, rad(200)), 'through the middle: from the new heading');
  g.hold(2, 90, 0, 60);
  assert.ok(close(g.a.theta, rad(290)), 'a new push as well');
  const s = new Phone(0, 3, 30, 53);
  s.hold(1, 30, 1, 60, { sprint: true });
  assert.ok(s.a.running && Math.abs(s.a.speed - MAIN.forward * MAIN.sprint) < 1e-6);
  s.hold(1, 180, 1, 60, { sprint: true });
  assert.ok(!s.a.running && s.a.speed < 0, 'no sprint backwards');
});

test('up is always straight on: slid there from any side, at any moment, it never turns the Main to the other side', () => {
  for (const h of HEADINGS) for (const to of [30, 90, -90, 130, -130]) for (const ticks of [5, 12, 80]) {
    const f = new Phone(rad(h));
    f.hold(1, to, 0.3, ticks);
    const t = f.a.theta, side = Math.sign(to);
    f.hold(1, to / 2, 0.3, 6, { each: () => assert.ok(turnTo(t, f.a.theta) * side > -DRIVE.slack - 1e-6, 'half-way back it does not turn back') });
    const u = f.a.theta;
    f.hold(1, 0, 0.3, 50);
    assert.ok(Math.abs(turnTo(u, f.a.theta)) <= DRIVE.slack + 1e-6 && f.a.speed > 0.5, `${h} ${to} ${ticks}`);
    const v = f.a.theta;
    f.hold(1, -to, 0.3, 80);
    assert.ok(Math.abs(turnTo(v, f.a.theta) + rad(to)) < DRIVE.slack + 0.02, 'and on to the other side: from there');
  }
  // straight from one side to the other, and out of backing up
  assert.ok(close(new Phone(0).hold(1, 90, 0, 60).hold(1, -90, 0, 60).a.theta, 0));
  assert.ok(close(new Phone(0).hold(1, 90, 0, 60).hold(1, 180, 0.3, 30).hold(1, 90, 0, 60).a.theta, Math.PI));
  // a wavering thumb does not make it creep round
  const w = new Phone(0).hold(1, 90, 0, 60);
  for (let i = 0; i < 40; i++) w.hold(1, 90 + (i % 2 ? 6 : -6), 0, 6);
  assert.ok(close(w.a.theta, rad(90), rad(8)));
});

test('pulled almost straight down it backs up without turning, so the lights and the shield stay where they are', () => {
  for (const h of HEADINGS) for (const off of [0, 20, -20]) {
    const f = new Phone(rad(h)), x = f.a.x, y = f.a.y;
    f.hold(1, 180 - off, 1, 60, { sprint: true });
    assert.ok(close(f.a.theta, rad(h), 1e-9));
    assert.ok(Math.abs(f.a.speed + MAIN.forward * 0.7) < 1e-9 && f.a.speed < -MOVING_SPEED_THRESHOLD);
    assert.ok(close(Math.atan2(f.a.y - y, f.a.x - x), rad(h + 180), 1e-6));
  }
  // also after it has turned: from the way it faces now
  const f = new Phone(0).hold(1, 90, 1, 60), t = f.a.theta;
  f.hold(1, 180, 1, 60);
  assert.ok(f.a.theta === t && f.a.speed < 0);
});

test('a thumb that trembles on the border neither flickers between turning and backing up nor swings from side to side', () => {
  const change = (from: number, wobble: number, begin: number): number => {
    const d = new Drive();
    let n = 0, was: boolean | null = null, theta = 0;
    d.set(1, rad(begin), 1, false, 0);
    for (let i = 0; i < 400; i++) { d.set(1, rad(from + (i % 2 ? wobble : -wobble)), 1, false, theta); theta += d.controls(theta).turn * MAIN.turnRate * DT; if (was !== null && was !== d.backing) n++; was = d.backing; }
    return n;
  };
  const deg = (r: number): number => (r * 180) / Math.PI;
  assert.ok(change(180 - deg(DRIVE.back.begin), 6, 180) === 0 && change(180 - deg(DRIVE.back.begin), 6, 100) <= 1);
  assert.ok(change(180 - deg(DRIVE.back.end), 6, 180) <= 1 && change(180 - deg(DRIVE.back.end), 6, 100) === 0);
  // facing right by now, the stick goes to the left: it turns left, and does not swing
  const d = new Drive();
  let theta = 0, signs = new Set<number>();
  d.set(1, 0, 1, false, 0); d.controls(0); theta = Math.PI / 2; // it faces right of its reference now
  for (let i = 0; i < 25; i++) { d.set(1, rad(-90 + (i % 2 ? 5 : -5)), 1, false, theta); const c = d.controls(theta); signs.add(Math.sign(c.turn)); theta += c.turn * MAIN.turnRate * DT; }
  assert.deepEqual([...signs], [-1]);
});

test('driving, turning and firing at once; and a gap in the Wi-Fi or a pause does not turn the same push into a new one', () => {
  const f = new Phone(), shots = (): number => f.a.stats.shots;
  f.hold(1, 60, 1, 120, { fire: 1 });
  assert.ok(shots() >= 2 && close(f.a.theta, rad(60)) && f.a.speed > 3);
  f.hold(1, 60, 1, 40, { silent: true });
  assert.ok(f.a.speed < 0.5 && f.p.ctl.drive.active === false, 'released after 300 ms');
  f.hold(1, 60, 1, 60);
  assert.ok(close(f.a.theta, rad(60)) && f.a.speed > 3, 'on in the same direction, not another 60 degrees');
  f.p.release();
  f.hold(1, 60, 1, 30);
  assert.ok(close(f.a.theta, rad(60)));
  assert.deepEqual([f.state.h[0], Math.abs(f.state.h[1]) < 1e-3], [1, true], 'the phone is told what "up" means');
});

test('a replay holds the controls that came out, and plays the same match again', () => {
  const m = new Match({ seed: 8, humanTeam: 0 }), p = new PhonePlayer(m, 0, { must() {}, latest() {} }, { ...DEFAULT_CONTROLS });
  for (let i = 0; i < 400; i++) { if (i % 6 === 0) p.receive({ t: 'c', n: i + 1, p: 1 + Math.floor(i / 90), s: [Math.sin(i / 40) * 3, 0.9], r: i > 200 ? 1 : 0, f: i % 120 < 60 ? 1 : 0 }, i * 16, true); p.beforeTick(i * 16); m.step(); }
  assert.equal(fingerprint(playReplay(JSON.stringify(m.replay), { maxTicks: 400 })), fingerprint(m));
});
