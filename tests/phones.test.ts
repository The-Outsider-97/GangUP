/** Playing from phones: two human teams, replays, what a phone is told and what it may say, and the shared screen of two players. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { GameAudio } from '../src/client/audio/gameAudio.js';
import { HumanController } from '../src/client/controller.js';
import { Feed } from '../src/client/phones/feed.js';
import { PhonePlayer } from '../src/client/phones/player.js';
import { DEFAULT_CONTROLS, parseControls, type HostMessage, type StateMessage, type ToPhone } from '../src/client/phones/protocol.js';
import { MapTouch, stick, unitAt } from '../src/client/phone/touch.js';
import { Timeline } from '../src/client/phone/timeline.js';
import { Renderer } from '../src/client/renderer.js';
import { inSight } from '../src/client/sight.js';
import { MatchView } from '../src/client/view.js';
import { ArenaCamera } from '../src/client/view3d/arenaCamera.js';
import { containerSizes } from '../src/client/view3d/covers.js';
import { FrameBuilder } from '../src/client/view3d/frame.js';
import { checkPack, type ModelPack } from '../src/client/view3d/models.js';
import { project, toWorld3 } from '../src/client/view3d/space.js';
import { MAP_IDS } from '../src/engine/arena.js';
import { VISION } from '../src/engine/constants.js';
import { Match } from '../src/engine/match.js';
import { playReplay, readReplay, replayMatch } from '../src/engine/replay.js';
import type { Actor, GameEvent, Team } from '../src/engine/types.js';
import { PhoneBot, bout } from './phoneBot.js';
import { baselineDirectors, checkInvariants, clearSoldiers, fingerprint, put, stepN } from './helpers.js';

const pvp = (seed: number, map: (typeof MAP_IDS)[number] = 'crossroads'): Match => new Match({ seed, humanTeam: null, humanTeams: [0, 1], map, episodeId: 'pvp' });
const other = (t: Team): Team => (1 - t) as Team;
const dir = new URL('../assets/models/web/', import.meta.url), bin = fs.readFileSync(new URL('models.bin', dir));
const pack: ModelPack = checkPack(JSON.parse(fs.readFileSync(new URL('models.json', dir), 'utf8')), bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) as ArrayBuffer);
function mockCanvas(): any {
  const ctx: any = new Proxy({}, { get(t: any, p: string) { return p in t ? t[p] : () => {}; }, set(t: any, p: string, v: unknown) { t[p] = v; return true; } });
  return { width: 1200, height: 720, getContext: () => ctx, getBoundingClientRect: () => ({ width: 1200, height: 720, left: 0, top: 0 }) };
}
/** A lively match between two phones, up to `ticks`. */
function played(seed: number, ticks: number, map: (typeof MAP_IDS)[number] = 'crossroads', keep = false): { m: Match; bots: [PhoneBot, PhoneBot] } {
  const m = pvp(seed, map), bots: [PhoneBot, PhoneBot] = [new PhoneBot(m, 0, seed + 1, undefined, keep), new PhoneBot(m, 1, seed + 2, undefined, keep)];
  while (m.tick < ticks && !m.result.over) bout(m, bots);
  return { m, bots };
}

// ------------------------------------------------------------------ engine and replays
test('two human teams: both give orders and drive, neither can act for the other or be taken over by the computer', () => {
  const m = pvp(1), seen: string[] = [];
  m.commandListeners.push((env, r) => seen.push(`${env.source}${env.team}:${r.ok ? 'ok' : r.reason}`));
  for (const team of [0, 1] as Team[]) { m.setControls(team, 1, 0); m.submit({ source: 'human', team, cmd: { t: 'Stance', stance: 'offensive' }, issuedAt: 0 }); m.submit({ source: 'baseline', team, cmd: { t: 'Stance', stance: 'defensive' }, issuedAt: 0 }); }
  const x = [m.mainOf(0).x, m.mainOf(1).x];
  stepN(m, 30);
  assert.deepEqual(seen, ['human0:ok', 'baseline0:forbidden-authority', 'human1:ok', 'baseline1:forbidden-authority']);
  assert.ok(m.mainOf(0).x > x[0] + 1 && m.mainOf(1).x < x[1] - 1);
  assert.deepEqual(m.teams.map((t) => t.stance), ['offensive', 'offensive']);
});

test('a replay saved before there were two human teams still loads and plays the same match, and such matches are still saved the same way', () => {
  const old = JSON.parse(fs.readFileSync(new URL('./fixtures/replay-v1.json', import.meta.url), 'utf8')); // written by the version before this one
  assert.equal(old.replay.version, 1);
  const d = new Map<Match, ReturnType<typeof baselineDirectors>>();
  const m = playReplay(old.replay, { maxTicks: old.tick, everyTick: (q) => { if (!d.has(q)) d.set(q, baselineDirectors(q, [1])); for (const x of d.get(q)!) x.poll(q); } });
  let h = 0;
  const mix = (n: number): void => { h = Math.imul(h ^ (Math.round(n * 1000) | 0), 16777619) >>> 0; };
  for (const a of m.actors.values()) { mix(a.id); mix(a.x); mix(a.y); mix(a.hp); mix(a.mag); }
  assert.equal(m.tick, old.tick);
  assert.equal(h, old.state);
  assert.deepEqual(JSON.parse(JSON.stringify(m.replay)), old.replay);
});

test('a replay of rules version 3 (inner ring 5 m, flat price of a touch) still plays the same match', () => {
  const old = JSON.parse(fs.readFileSync(new URL('./fixtures/replay-v3.json', import.meta.url), 'utf8')); // written by the version before rules 4
  const again = (r: unknown): Match => { let d: ReturnType<typeof baselineDirectors> | null = null; return playReplay(r, { maxTicks: old.played.ticks, everyTick: (q) => { for (const x of (d ??= baselineDirectors(q, [1]))) x.poll(q); } }); };
  const m = again(old);
  assert.deepEqual([m.rules, m.tick, fingerprint(m)], [3, old.played.ticks, old.played.fingerprint]);
  assert.notEqual(fingerprint(again({ ...old, config: { ...old.config, rules: 4 } })), old.played.fingerprint, 'and it does make a difference');
});

test('a replay of two players records both and plays the same match again; the same inputs always give the same match', () => {
  const { m } = played(77, 60 * 240, 'plains');
  const saved = JSON.parse(JSON.stringify(m.replay));
  assert.equal(saved.version, 2);
  assert.deepEqual(saved.config.humanTeams, [0, 1]);
  for (const t of [0, 1]) for (const kind of ['cmd', 'ctl', 'act']) assert.ok(saved.inputs.some((i: any) => i.team === t && i.kind === kind), `${kind} of team ${t}`);
  const again = playReplay(JSON.stringify(saved), { maxTicks: m.tick });
  assert.equal(fingerprint(again), fingerprint(m));
  assert.deepEqual(again.result, m.result);
  assert.deepEqual(JSON.parse(JSON.stringify(again.replay)), saved);
  assert.equal(fingerprint(played(77, 60 * 240, 'plains').m), fingerprint(m));
});

test('what is no replay is refused with a reason', () => {
  const good = JSON.parse(JSON.stringify(pvp(1).replay));
  assert.ok(replayMatch(readReplay(good)).teams.every((t) => t.humanControlled));
  for (const [bad, why] of [[{}, /not a GangUP replay/], [{ ...good, version: 3 }, /newer version/], [{ ...good, config: { ...good.config, humanTeams: [2] } }, /unknown team/], [{ ...good, config: { ...good.config, map: 'moon' } }, /unknown map/],
    [{ ...good, config: { humanTeam: 0 }, inputs: [{ tick: 1, team: 1, kind: 'act', data: 'fire' }] }, /no player/], [{ ...good, inputs: [{ tick: 1, team: 1, kind: 'act', data: 'fly' }] }, /unknown input/]] as const) assert.throws(() => readReplay(bad), why);
});

// ------------------------------------------------------------------ what a phone is told
const KEYS: Record<string, string[]> = {
  s: ['t', 'k', 'c', 'm', 'u', 'e', 'l', 'q', 's', 'p', 'w', 'g', 'h' /* the player's own stick */], begin: ['t', 'match', 'side', 'size', 'zone', 'supply', 'controls'], walls: ['t', 'v'], events: ['t', 'v'], done: ['t', 'id'], note: ['t', 'text', 'kind'],
  end: ['t', 'result', 'reason', 'seconds', 'stats'],
};
const MAIN_KEYS = ['hp', 'hpMax', 'shield', 'shieldMax', 'sword', 'mag', 'reserve', 'reloading', 'strain', 'overload', 'offensive', 'soldiers', 'wave', 'waveBase', 'kills', 'streak', 'streakLeft', 'lastStand', 'run', 'breath', 'rest'];
const SQUAD_KEYS = ['n', 'hp', 'd', 'f', 'a', 'b', 'l', 'to', 'fo', 'ho', 'ra', 'ta'];

/** Checks one message against the match itself, with rules written independently of `feed.ts`. */
class Judge {
  walls = 0; enemies = 0; marks = 0; events = 0;
  private sighted: { x: number; y: number; tick: number }[] = []; // every place where an enemy was in sight during the last three seconds
  private names = new Map<number, number>(); // the phone's number of an enemy -> the engine's
  constructor(private m: Match, private team: Team) { m.listeners.push((e) => this.heard.push(e)); }
  private heard: GameEvent[] = [];
  /** after each tick, before the messages are checked */
  tick(): void {
    for (const id of this.m.teams[this.team].teamVisible) { const a = this.m.actors.get(id)!; if (a.alive) this.sighted.push({ x: a.x, y: a.y, tick: this.m.tick }); }
    this.sighted = this.sighted.filter((p) => this.m.tick - p.tick <= VISION.lastKnown + VISION.perceptionInterval + 2);
  }
  done(): void { this.heard = []; }
  private near(x: number, y: number, a: { x: number; y: number }): boolean { return Math.abs(a.x - x) < 0.011 && Math.abs(a.y - y) < 0.011; }
  check(msg: ToPhone): void {
    const { m, team } = this, own = m.live.filter((a) => a.alive && a.team === team), vis = m.teams[team].teamVisible;
    assert.ok(KEYS[msg.t], `a message of kind ${msg.t}`);
    for (const k of Object.keys(msg)) assert.ok(KEYS[msg.t].includes(k), `${msg.t}.${k} is not on the list`);
    if (msg.t === 's') {
      assert.deepEqual(Object.keys(msg.m), MAIN_KEYS);
      assert.equal(msg.u.length, own.length);
      for (const u of msg.u) { assert.equal(u.length, 9); assert.ok(own.some((a) => this.near(u[2], u[3], a))); }
      const seen = [...vis].map((id) => m.actors.get(id)!).filter((a) => a.alive);
      assert.equal(msg.e.length, seen.length, 'exactly the enemies in sight');
      for (const e of msg.e) {
        assert.equal(e.length, 8, 'nothing more about an enemy than one can see');
        const a = seen.find((b) => this.near(e[2], e[3], b)) as Actor;
        assert.ok(a, 'an enemy where none is in sight');
        assert.notEqual(this.names.get(e[0]) ?? a.id, -1);
        this.names.set(e[0], a.id);
        this.enemies++;
      }
      for (const l of msg.l) {
        assert.equal(l.length, 4);
        assert.ok(l[3] >= 0 && l[3] <= VISION.lastKnown, 'a mark lasts three seconds');
        assert.ok(this.sighted.some((p) => this.near(l[0], l[1], p)), 'a mark where no enemy was in sight');
        this.marks++;
      }
      for (const q of msg.q) if (q) { for (const k of Object.keys(q)) assert.ok(SQUAD_KEYS.includes(k)); if (q.ta !== undefined) assert.ok(msg.e.some((e) => e[0] === q.ta), 'a target only while it is in sight'); }
      const at = inSight(m.arena.obstacles, own, m.arena.supply.x, m.arena.supply.y);
      assert.equal(msg.g, at ? (m.pickup ? 1 : 0) : -1, 'the supply only while its place is in sight');
    } else if (msg.t === 'walls') {
      for (const [x0, y0, x1, y1] of msg.v) {
        assert.ok(m.arena.obstacles.some((o) => o.x0 === x0 && o.y0 === y0 && o.x1 === x1 && o.y1 === y1));
        // some unit really can see its outside: tested more finely than the game does
        const edge: [number, number][] = [];
        for (let k = 0; k <= 60; k++) { const f = k / 60; edge.push([x0 + (x1 - x0) * f, y0 - 0.04], [x0 + (x1 - x0) * f, y1 + 0.04], [x0 - 0.04, y0 + (y1 - y0) * f], [x1 + 0.04, y0 + (y1 - y0) * f]); }
        assert.ok(edge.some(([x, y]) => inSight(m.arena.obstacles, own, x, y)), 'a wall nobody of the team sees');
        this.walls++;
      }
    } else if (msg.t === 'events') {
      const known = (id: number): boolean => { const a = m.actors.get(id); return !!a && (a.team === team || vis.has(id)); };
      for (const e of msg.v) {
        this.events++;
        const all = this.heard;
        if (e[0] === 'shot') {
          const s = all.find((x) => x.type === 'shot' && Math.abs(x.x0 - e[1]) < 0.011 && Math.abs(x.y0 - e[2]) < 0.011);
          assert.ok(s, "a shot nobody fired"); assert.ok(known(s!.actor), "a shot by somebody unseen");
          if (s!.victim !== undefined && !known(s!.victim)) assert.ok(['miss', 'cover'].includes(e[6]), 'it tells that it hit something unseen');
        } else if (e[0] === 'hit' || e[0] === 'down') assert.ok(m.actors.size && [...m.actors.values()].some((a) => this.near(e[1], e[2], a) && known(a.id)), 'something happened to a unit that is not in sight');
        else if (e[0] === 'sword' || e[0] === 'overload') assert.ok([...m.actors.values()].some((a) => this.near(e[1], e[2], a) && known(a.id)));
        else if (e[0] === 'bump') assert.ok([...m.actors.values()].some((a) => a.team === team && Math.hypot(a.x - e[1], a.y - e[2]) < 0.7)); // units are pushed apart within the same tick
        else if (e[0] === 'wave') assert.ok(all.some((x) => x.type === 'wave' && x.team === team && x.spawned === e[1]));
        else if (e[0] === 'streak') assert.ok(all.some((x) => x.type.startsWith('streak') && x.team === team));
        else if (e[0] === 'supply' && e[1] === 'theirs') assert.ok(all.some((x) => x.type === 'pickupTaken' && vis.has(x.actor)));
        else if (e[0] === 'supply' && e[1] === 'there') assert.ok(inSight(m.arena.obstacles, own, m.arena.supply.x, m.arena.supply.y));
      }
    } else if (msg.t === 'note') assert.ok(!/\d/.test(msg.text) || /10 soldiers|Squad \d is empty/.test(msg.text), msg.text);
  }
}

test('whole matches on every map: every message to each phone holds only what that team knows', () => {
  let decided = 0;
  const sum = { walls: 0, enemies: 0, marks: 0, events: 0, messages: 0 };
  MAP_IDS.forEach((map, i) => {
    const m = pvp(500 + i, map), inbox: ToPhone[][] = [[], []];
    const judges = [new Judge(m, 0), new Judge(m, 1)];
    const bots = ([0, 1] as Team[]).map((t) => new PhoneBot(m, t, 900 + i * 2 + t, (msg) => inbox[t].push(msg)));
    const settle = (): void => { for (const t of [0, 1]) { for (const msg of inbox[t]) { judges[t].check(msg); sum.messages++; } inbox[t].length = 0; judges[t].done(); } };
    settle();
    while (!m.result.over) {
      if (m.tick === 60 * 200) bots[i % 2].act('surrender'); // a match has no time limit
      for (const b of bots) { b.think(); b.player.beforeTick(b.now); }
      for (const t of [0, 1]) inbox[t] = inbox[t].filter((x) => x.t !== 'done'); // notes and receipts for what was just said
      m.step();
      for (const j of judges) j.tick();
      for (const b of bots) b.player.afterTick();
      settle();
    }
    if (m.tick < 60 * 200) decided++;
    for (const b of bots) judges[b.team].check(b.player.feed.end());
    assert.deepEqual(checkInvariants(m), []);
    for (const j of judges) { sum.walls += j.walls; sum.enemies += j.enemies; sum.marks += j.marks; sum.events += j.events; }
  });
  assert.ok(sum.messages > 50000 && sum.enemies > 5000 && sum.marks > 500 && sum.events > 1000 && sum.walls > 60, `the matches were too quiet to prove anything: ${JSON.stringify(sum)}`);
  assert.ok(decided >= 1, 'no match was fought to the end');
});

/** Change everything about the units of `t` that `knows` does not know, without touching what the engine has already told anybody. */
function disturb(m: Match, t: Team, hidden: (a: Actor) => boolean): number {
  let n = 0;
  for (const a of m.live) {
    if (!a.alive || a.team !== t || !hidden(a)) continue;
    n++;
    a.x += 0.37; a.y -= 0.41; a.theta += 0.7; a.hp = Math.max(1, a.hp * 0.6); a.shield *= 0.5; a.mode = a.mode === 'rifle' ? 'sword' : 'rifle'; a.mag = 1; a.strain = 50; a.squadSlot = (a.squadSlot % 9) + 1;
  }
  const ts = m.teams[t];
  ts.stance = ts.stance === 'defensive' ? 'offensive' : 'defensive';
  ts.streak = { ...ts.streak, active: true, activatedAt: 0, activeUntil: m.tick + 999, activations: 3 };
  ts.collapseStart = m.tick; ts.soldiersSpawned += 7; ts.waves.push({ tick: 1, team: t, base: 1, ownBonus: 1, enemyPenalty: 1, adjusted: 1, capacityRoom: 1, spawned: 1, note: 'x' });
  ts.squads.forEach((q, i) => { q.doctrine = 'Harass'; q.move = { kind: 'Move', x: 10 + i, y: 10, followId: -1, orient: 0 }; q.rally = { x: 5, y: 5 }; });
  return n;
}

test('hidden enemies can be moved, hurt and reordered without one character of the phone\'s message changing', () => {
  let changed = 0;
  for (const ticks of [200, 900, 1500, 2400, 3600]) for (const team of [0, 1] as Team[]) {
    const read = (d: boolean): string => {
      const { m, bots } = played(31, ticks), foe = other(team);
      if (d) changed += disturb(m, foe, (a) => !m.teams[team].teamVisible.has(a.id));
      return JSON.stringify([bots[team].player.feed.state(bots[team].player.ctl, 0), bots[team].player.feed.tick()]);
    };
    assert.equal(read(true), read(false), `team ${team} after ${ticks} ticks`);
  }
  assert.ok(changed > 20, `only ${changed} hidden units`);
});

test('events: a hidden shooter, a hidden victim and a hidden death give nothing away', () => {
  const m = pvp(3), sent: HostMessage[] = [], line = { must: (x: HostMessage) => sent.push(x), latest() {} };
  const p = new PhonePlayer(m, 0, line, { ...DEFAULT_CONTROLS });
  stepN(m, 7);
  p.feed.tick();
  const me = m.mainOf(0), foe = m.mainOf(1), grunt = m.soldiers(1)[0];
  assert.ok(!m.teams[0].teamVisible.has(foe.id));
  const happen = (type: string, data: Record<string, unknown>): any[] => { m.emit(type, data); const e = p.feed.tick().find((x) => x.t === 'events'); return e && e.t === 'events' ? e.v : []; };
  const from = { actor: foe.id, x0: me.x + 9, y0: me.y + 9, x1: me.x, y1: me.y };
  assert.deepEqual(happen('shot', { ...from, result: 'body', victim: me.id, dmg: 5 }), [['hit', me.x, me.y, 1, 0, 5, 1]], 'where it hurts, not where it came from');
  assert.deepEqual(happen('shot', { ...from, result: 'cover' }), []);
  // my own shot into an unseen enemy looks exactly like one that hit nobody
  const mine = { actor: me.id, x0: me.x, y0: 57, y1: 57 };
  assert.deepEqual(happen('shot', { ...mine, x1: me.x + 6, result: 'body', victim: grunt.id, dmg: 3 }), happen('shot', { ...mine, x1: me.x + 18, result: 'miss' }));
  for (const [type, data] of [['kill', { victim: grunt.id, victimKind: 'soldier', team: 1, killer: me.id }], ['wave', { team: 1, spawned: 5 }], ['streakStart', { team: 1 }], ['stance', { team: 1, stance: 'offensive' }], ['spawn', { actor: grunt.id, team: 1 }],
    ['pickupTaken', { actor: foe.id, team: 1, gain: 20 }], ['pickupSpawn', {}], ['overload', { actor: foe.id }], ['heal', { actor: foe.id, amount: 3 }], ['reloaded', { actor: foe.id }], ['sword', { actor: foe.id, kind: 'swipe', hits: [] }]] as const) assert.deepEqual(happen(type, { ...data }), [], type);
});

test('a last-seen mark stays its three seconds, also when that enemy dies unseen; and an enemy forgotten comes back under a new number', () => {
  const look = (kill: boolean): { marks: number[]; numbers: number[] } => {
    const m = pvp(82);
    clearSoldiers(m);
    put(m.mainOf(0), 20, 20, 0);
    const [me] = [m.mainOf(0)], foe = m.createSoldier(1, 34, 20, 0);
    foe.ai.bodyguard = false;
    const feed = new Feed(m, 0), ctl = new HumanController(m, 0), marks: number[] = [], numbers: number[] = [];
    const go = (n: number): void => { for (let i = 0; i < n; i++) { feed.tick(); const s = feed.state(ctl, 0); marks.push(s.l.length); for (const e of s.e) if (!numbers.includes(e[0])) numbers.push(e[0]); m.step(); put(me, 20, 20, 0); } };
    go(14);
    put(foe, 80, 55);
    go(10);
    if (kill) { foe.alive = false; foe.hp = 0; m.live = m.live.filter((a) => a.alive); }
    go(190);
    if (!kill) { put(foe, 34, 20); go(12); }
    return { marks: marks.slice(0, 200), numbers };
  };
  const dies = look(true), lives = look(false);
  assert.ok(lives.marks.filter(Boolean).length > 150);
  assert.deepEqual(dies.marks, lives.marks);
  assert.equal(lives.numbers.length, 2);
});

// ------------------------------------------------------------------ what a phone may say
function alone(): { m: Match; p: PhonePlayer; sent: HostMessage[] } {
  const m = pvp(5), sent: HostMessage[] = [];
  const p = new PhonePlayer(m, 0, { must: (x) => sent.push(x), latest() {} }, { ...DEFAULT_CONTROLS });
  p.arrive(1);
  sent.length = 0;
  return { m, p, sent };
}

test('controls: at once, never more than the keys, let go after 300 ms of silence, old messages ignored', () => {
  const { m, p } = alone(), c = (): object => ({ ...m.teams[0].controls }), right = Math.PI / 2;
  p.receive({ t: 'c', n: 1, p: 1, s: [-0.5, 9], f: 1 }, 1000, true);
  const { throttle, turn } = m.teams[0].controls;
  assert.ok(throttle > 0.8 && throttle <= 1 && turn === -1);
  assert.ok(m.mainOf(0).wantFire);
  p.beforeTick(1290);
  assert.deepEqual(c(), { throttle, turn });
  m.mainOf(0).wantFire = false;
  p.beforeTick(1301);
  assert.deepEqual(c(), { throttle: 0, turn: 0 }, 'released');
  p.beforeTick(1320);
  assert.ok(!m.mainOf(0).wantFire);
  p.receive({ t: 'c', n: 5, p: 2, s: [0, 0.5], f: 0 }, 1400, true);
  p.receive({ t: 'c', n: 4, p: 2, s: [3.14, 1], f: 1 }, 1401, true);
  assert.deepEqual(c(), { throttle: 0.5, turn: 0 });
  p.controls = parseControls({ turn: 0.5 });
  p.receive({ t: 'c', n: 6, p: 2, s: [right, 1], f: 0 }, 1402, true);
  assert.deepEqual(c(), { throttle: 0, turn: 0.5 }, 'the host sets the turning speed');
  for (const bad of [[NaN, 1], ['0', 1], [0], [0, 1, 2], {}, 5]) p.receive({ t: 'c', n: 60, p: 9, s: bad, f: 0 }, 1402, true);
  p.receive({ t: 'c', n: 7, p: 2, s: [0, 1], f: 1 }, 1403, false);
  assert.deepEqual(c(), { throttle: 0, turn: 0.5 }, 'nothing moves during a pause');
  p.release();
  p.receive({ t: 'c', n: 8, p: 3, s: [0, 1], f: 0 }, 1500, true);
  p.leave();
  assert.deepEqual(c(), { throttle: 0, turn: 0 }, 'a lost connection lets go at once');
});

test('an action runs once however often it arrives; nonsense does nothing; another team cannot be named', () => {
  const { m, p, sent } = alone(), mode = (): string => m.mainOf(0).mode;
  for (let i = 0; i < 3; i++) p.receive({ t: 'a', id: 'x1', k: 'switch' }, 0, true);
  m.step();
  assert.equal(mode(), 'sword');
  assert.equal(sent.filter((x) => x.t === 'done').length, 3, 'and is confirmed each time');
  const before = JSON.stringify(m.replay.inputs);
  let id = 0;
  for (const bad of [null, 3, 'x', [], {}, { t: 'a' }, { t: 'a', id: 7, k: 'switch' }, { t: 'c', n: 'a', s: [1, 1], f: 0 }, { t: 'c', n: 1, s: [NaN, 1], f: 0 }, { t: 'c', n: 1, s: 4, f: 0 }, { t: 'c', n: 1, s: [1, 1], f: 9 },
    ...[{ k: 'squad', v: 12 }, { k: 'ground', x: 'a', y: 1 }, { k: 'units', u: [1, 'a'] }, { k: 'units', u: Array(51).fill(1) }, { k: 'unit', u: -4 }, { k: 'doctrine', v: 1.5 }, { k: '__proto__' }, { k: 'constructor' }].map((a) => ({ t: 'a', id: `b${id++}`, ...a }))]) p.receive(bad, 0, true);
  assert.equal(JSON.stringify(m.replay.inputs), before);
  p.receive({ t: 'a', id: 'team', k: 'stance', v: 1, team: 1 }, 0, true);
  m.step();
  assert.deepEqual(m.teams.map((t) => t.stance), ['offensive', 'defensive']);
  p.receive({ t: 'a', id: 'later', k: 'switch' }, 0, false);
  assert.ok(sent.some((x) => x.t === 'note' && x.text === 'The match is paused'));
});

test('orders by touch are the same commands as with the mouse; naming a hidden, a dead and an invented unit gets one and the same answer', () => {
  const { m, p, sent } = alone(), log: any[] = [];
  m.commandListeners.push((e, r) => log.push([e.cmd, r.ok]));
  let id = 0;
  const act = (a: object): string[] => { sent.length = 0; p.receive({ t: 'a', id: `n${id++}`, ...a }, 0, true); m.step(); return sent.flatMap((x) => (x.t === 'note' ? [x.text] : [])); };
  assert.deepEqual(act({ k: 'ground', x: 20, y: 20, rally: false }), ['Tap a squad number first']);
  act({ k: 'units', u: [...p.feed.state(p.ctl, 0).u.map((u) => u[0]), 999], add: false }); // the Main and an invented one are left out
  act({ k: 'assign', v: 2 });
  act({ k: 'ground', x: 20, y: 20, rally: false });
  act({ k: 'ground', x: 12, y: 20, rally: true });
  act({ k: 'formation', v: 2 }); act({ k: 'doctrine', v: 3 }); act({ k: 'hold' });
  const state = p.feed.state(p.ctl, 0), main = state.u.find((u) => u[1])!, member = state.u.find((u) => u[8] === 2 && u[0] !== (state.q[1] as any).l)!;
  act({ k: 'follow' }); act({ k: 'unit', u: main[0] });
  act({ k: 'leader' }); act({ k: 'unit', u: member[0] });
  assert.deepEqual(log.map(([c, ok]) => `${c.t}${ok ? '' : '!'}`), ['CreateSquad', 'SquadMove', 'SquadRally', 'SquadFormation', 'SquadDoctrine', 'SquadHold', 'SquadFollow', 'SquadLeader']);
  assert.equal(m.teams[0].squads[1].formation, 'Spread');
  // an enemy: in sight, then hidden, then dead
  const foe = m.soldiers(1)[0], me = m.mainOf(0);
  put(me, 12, 30, 0); put(foe, 13.5, 26, 0);
  for (let i = 0; i < 7; i++) { m.step(); put(foe, 13.5, 26); }
  const h = p.feed.state(p.ctl, 0).e[0][0];
  log.length = 0;
  assert.deepEqual(act({ k: 'unit', u: h }), []);
  assert.deepEqual(log.map(([c, ok]) => [c.t, ok]), [['SquadTarget', true]]);
  m.teams[0].teamVisible.delete(foe.id);
  const ask = (u: number): string[] => { sent.length = 0; p.receive({ t: 'a', id: `z${id++}`, k: 'unit', u }, 0, true); return sent.flatMap((x) => (x.t === 'note' ? [x.text] : [])); };
  const hidden = ask(h);
  foe.alive = false;
  assert.deepEqual([hidden, ask(h), ask(123456)], Array(3).fill(['That unit is not in sight any more']));
});

// ------------------------------------------------------------------ the shared screen
test('Shared sight is the intersection: a unit is shown only while the other team sees it, and never what only one team knows', () => {
  const m = new Match({ seed: 31, humanTeam: null }), d = baselineDirectors(m), v = new MatchView(m, null, 'both', 'shared', ['Ada', 'Bo']);
  let shown = 0, less = 0;
  for (let i = 0; i < 60 && !m.result.over; i++) {
    stepN(m, 40, d);
    for (const a of m.live) {
      if (!a.alive) continue;
      assert.equal(v.sees(a.id), m.teams[other(a.team)].teamVisible.has(a.id));
      if (v.sees(a.id)) shown++; else less++;
    }
    for (let k = 0; k < 20; k++) { const x = (k * 37) % 100, y = (k * 23) % 60; if (v.lit(x, y)) for (const t of [0, 1] as Team[]) assert.ok(inSight(m.arena.obstacles, m.live.filter((a) => a.alive && a.team === t), x, y), 'lit only where both teams see'); }
  }
  assert.ok(shown > 50 && less > 50);
  assert.deepEqual([v.follows(0), v.follows(1), v.single, v.ownMainId, v.followed.length], [false, false, null, -1, 0]);
  v.set('p1');
  assert.equal(v.follows(0), false, 'and nobody can choose whom to follow');
  assert.equal(v.mainLabel(1), 'Bo');
});

test('Everything: all units, and nobody is followed there either', () => {
  const m = new Match({ seed: 31, humanTeam: null }), v = new MatchView(m, null, 'p1', 'all');
  stepN(m, 60);
  assert.ok(m.live.every((a) => v.sees(a.id)));
  assert.deepEqual([v.both, v.single, v.lit(50, 1)], [true, null, true]);
  v.set('p2');
  assert.equal(v.both, true);
});

/** All that reaches the shared screen in one match: units, lamps, shadows, bars, effects, light, sounds and the camera. */
function screen(m: Match): { step(): string; frame(): any; sounds: string[]; r: Renderer; view: MatchView } {
  const view = new MatchView(m, null, 'both', 'shared', ['Ada', 'Bo']), r = new Renderer(mockCanvas(), m, view), b = new FrameBuilder(m, view, pack, containerSizes(pack.models)), cam = new ArenaCamera(m, view), sounds: string[] = [];
  const audio = new GameAudio(m, view, { play: (id: string, o?: object) => sounds.push(`${m.tick} ${id} ${JSON.stringify(o ?? null)}`), setLoop: (id: string, on: boolean) => { if (on) sounds.push(id); }, setMusic() {}, duck() {} } as any);
  b.cull = false;
  let last: any;
  const step = (): string => {
    audio.update();
    const eye = cam.at(1 / 60, 1.7), f = b.build(1 / 60, eye, null, r.lights.glows(m.tick));
    last = { eye, f };
    return JSON.stringify([[...eye.viewProjection], f.instances.map((i) => [i.model, i.team, i.matrices.map((x) => [...x]), i.shield, i.hurt, i.damage]), f.lamps, f.shades, f.glows, f.marks.map((k) => [k.a.id, k.x, k.y, k.a.hp]), r.effects(), view.pickup]);
  };
  return { step, frame: () => last, sounds, r, view };
}

test('Shared sight over whole matches: units, lamps, light, effects and sounds all come from units that both teams know', () => {
  let shots = 0, sounds = 0, frames = 0;
  for (const [seed, map] of [[31, 'crossroads'], [9, 'ruins'], [12, 'courtyard']] as const) {
    const m = new Match({ seed, humanTeam: null, map }), d = baselineDirectors(m), s = screen(m), raw: GameEvent[] = [];
    m.listeners.push((e) => raw.push({ ...e }));
    const known = (id: number): boolean => { const a = m.actors.get(id); return !!a && m.teams[other(a.team)].teamVisible.has(id); };
    for (let i = 0; i < 60 * 150 && !m.result.over; i++) {
      raw.length = 0; s.sounds.length = 0;
      stepN(m, 1, d);
      for (const e of raw) {
        const e2 = s.view.event(e);
        if (!e2 || e.type === 'end') continue;
        for (const id of [e2.actor, e2.victim, e2.a, e2.b, ...(e2.hits ?? [])]) if (id !== undefined) assert.ok(known(id), `${e.type} names a unit that is not shown`);
        assert.ok(!['wave', 'spawn', 'stance', 'heal', 'reloaded', 'streakStart', 'streakEnd'].includes(e.type), `${e.type} belongs to one team`);
        if (e.type === 'shot') { shots++; if (e2.victim === undefined) assert.ok(['miss', 'cover'].includes(e2.result) && e2.dmg === undefined); }
      }
      const about = raw.some((e) => ['end', 'kill', 'shot', 'sword', 'contact', 'overload', 'pickupSpawn', 'pickupTaken'].includes(e.type) && s.view.event(e));
      if (m.tick > 2 && !about) assert.deepEqual(s.sounds, [], 'a sound without anything both know');
      sounds += s.sounds.length;
      if (i % 4) continue;
      s.step(); frames++;
      const { f } = s.frame(), up = m.live.filter((a) => a.alive && known(a.id));
      assert.equal(f.marks.length, up.length);
      assert.equal(f.lamps.length, up.length);
      assert.ok(f.overlap && f.lamps.every((l: any) => l.range <= VISION.range));
      assert.ok(f.marks.every((k: any) => known(k.a.id)));
    }
  }
  assert.ok(shots > 100 && sounds > 100 && frames > 2000, `${shots} shots, ${sounds} sounds, ${frames} frames`);
});

test('Shared sight: hidden units of either side can be anywhere and in any state, and the screen, the sound and the camera stay the same', () => {
  let changed = 0;
  for (const [seed, until] of [[31, 120], [31, 1400], [31, 2300], [12, 900], [9, 1700], [77, 2600]]) {
    const run = (d: boolean): [string, string] => {
      const m = new Match({ seed, humanTeam: null }), dirs = baselineDirectors(m), s = screen(m);
      for (let i = 0; i < until; i++) { stepN(m, 1, dirs); if (i % 2) s.step(); }
      s.sounds.length = 0;
      const shown = new Set(m.live.filter((a) => s.view.sees(a.id)).map((a) => a.id));
      if (d) for (const t of [0, 1] as Team[]) changed += disturb(m, t, (a) => !shown.has(a.id));
      let out = '';
      for (let i = 0; i < 90; i++) out += s.step(); // a second and a half of picture and camera movement
      return [out, s.sounds.join()];
    };
    const [a, b] = [run(true), run(false)];
    assert.equal(a[1], b[1]);
    assert.ok(a[0] === b[0], `the picture after ${until} ticks depends on a hidden unit`);
  }
  assert.ok(changed > 20, `only ${changed} hidden units`);
});

test('Shared sight: a shown shooter who hits a hidden unit, and one who hits nobody, look alike', () => {
  const m = pvp(4), v = new MatchView(m, null, 'both', 'shared'), a = m.mainOf(0), b = m.mainOf(1), far = m.soldiers(1)[0];
  put(a, 40, 30, 0); put(b, 56, 30, Math.PI);
  stepN(m, 8);
  assert.ok(v.sees(a.id) && v.sees(b.id));
  m.teams[0].teamVisible.delete(far.id);
  const shot = (o: object): GameEvent | null => v.event({ tick: m.tick, type: 'shot', actor: a.id, x0: 40, y0: 30, y1: 30, ...o } as GameEvent);
  assert.deepEqual(shot({ x1: 47, result: 'body', victim: far.id, dmg: 9 }), shot({ x1: 58, result: 'miss' }));
  assert.equal(shot({ x1: 56, result: 'body', victim: b.id, dmg: 9 })?.victim, b.id);
});

test('Everything: whatever happens and however the host turns the camera, both Mains stay in the picture', () => {
  const m = new Match({ seed: 9, humanTeam: null }), d = baselineDirectors(m), v = new MatchView(m, null, 'both', 'all'), cam = new ArenaCamera(m, v);
  cam.zoomBy(99);
  for (let i = 0; i < 60 * 90 && !m.result.over; i++) {
    stepN(m, 1, d);
    if (i === 600) cam.turnBy(9); if (i === 1200) cam.tiltBy(-9); if (i === 1800) { cam.tiltBy(9); cam.turnBy(-9); }
    const aspect = i % 2 ? 1.78 : 1.2, eye = cam.at(1 / 60, aspect);
    for (const t of [0, 1] as Team[]) { const a = m.mainOf(t), p = project(eye.viewProjection, toWorld3(a.x, a.y, 0.6)); assert.ok(p[3] > 0 && Math.abs(p[0] / p[3]) < 1 && Math.abs(p[1] / p[3]) < 1, `Main ${t} left the picture at tick ${i}`); }
  }
});

test('Shared sight: with nobody shown the camera has the whole arena, and it moves without jumps', () => {
  const m = pvp(6), v = new MatchView(m, null, 'both', 'shared'), cam = new ArenaCamera(m, v), eye = cam.at(1 / 60, 1.7);
  for (const [x, y] of [[0, 0], [100, 0], [0, 60], [100, 60]]) { const p = project(eye.viewProjection, toWorld3(x, y)); assert.ok(Math.abs(p[0] / p[3]) <= 1 && Math.abs(p[1] / p[3]) <= 1); }
  put(m.mainOf(0), 44, 30, 0); put(m.mainOf(1), 56, 30, Math.PI);
  stepN(m, 7);
  let last = eye.eye;
  for (let i = 0; i < 200; i++) { const e = cam.at(1 / 60, 1.7).eye; assert.ok(Math.hypot(...e.map((n, k) => n - last[k])) < 1.5); last = e; }
  assert.ok(last[2] < eye.eye[2] * 0.7, 'closer to those who are shown');
});

// ------------------------------------------------------------------ the phone's own logic
test('the stick: where it points and how far; quiet in the middle, only turning just outside it, full at the edge, sprint beyond', () => {
  const near = (dx: number, dy: number, angle: number, power: number, sprint = false): void => { const s = stick(dx, dy, 70)!; assert.ok(Math.abs(s.angle - angle) < 0.006 && Math.abs(s.power - power) < 0.02 && s.sprint === sprint, JSON.stringify(s)); };
  near(0, -70, 0, 1); near(70, 0, Math.PI / 2, 1); near(-70, 0, -Math.PI / 2, 1); near(0, 70, Math.PI, 1); near(50, -50, Math.PI / 4, 1);
  near(0, -90, 0, 1, true); near(90, 0, Math.PI / 2, 1, true);
  near(0, -18, 0, 0); near(0, -70 * 0.63, 0, 0.5);
  assert.equal(stick(8, -9, 70), null);
});

test('fingers on the map: tap, box, two fingers move and zoom, and lifting one of two is no tap', () => {
  const log: string[] = [], t = new MapTouch({ tap: (x, y) => log.push(`tap ${x} ${y}`), look: (dx, dy, z) => log.push(`look ${dx} ${dy} ${z.toFixed(2)}`), box: (b, done) => log.push(b ? `box ${b.x1} ${done}` : 'no box') });
  t.down(1, 10, 10, 0); t.move(1, 14, 12); t.up(1, 100);
  t.down(1, 10, 10, 0); t.move(1, 90, 10); t.up(1, 100);
  t.boxes = true;
  t.down(1, 10, 10, 0); t.move(1, 90, 50); t.up(1, 900);
  assert.deepEqual(log.splice(0), ['tap 10 10', 'box 90 false', 'box 90 true']);
  t.down(1, 0, 0, 0); t.down(2, 100, 0, 5); t.move(2, 200, 0); t.up(1, 50); t.up(2, 60);
  assert.deepEqual(log.splice(0), ['no box', 'look 50 0 2.00']);
  t.boxes = false;
  t.down(1, 5, 5, 0); t.up(1, 10);
  assert.deepEqual(log, ['tap 5 5']);
  assert.equal(unitAt([[7, 0, 10, 10], [8, 1, 12, 10]], 11.2, 10, 1), 8);
  assert.equal(unitAt([[7, 0, 10, 10], [8, 1, 12, 10]], 11.2, 10, 1, true), 7);
  assert.equal(unitAt([[7, 0, 10, 10]], 14, 10, 1), null);
});

test('the timeline: smooth between pictures, never ahead of the newest, shows nobody who has gone out of sight', () => {
  const pic = (k: number, x: number, seen = true): StateMessage => ({ t: 's', k, c: 0, m: {} as any, u: [[1, 1, x, 0, 0, 100, 100, 0, 0]], e: seen ? [[2, 0, x, 5, 0, 100, 100, 0]] : [], l: [], q: [], s: 0, p: [], w: 0, g: -1, h: [0, 0] });
  const line = new Timeline(), T = 1000 / 60, xs: number[] = [];
  let wobble = 0;
  for (let now = 0, sent = 0; now < 3000; now += 8) {
    while (sent * 2 * T + 20 + wobble <= now) { line.add(pic(sent * 2, sent), now); sent++; wobble = (sent * 7) % 9; }
    const v = line.at(now);
    if (!v) continue;
    assert.ok(v.tick <= line.newest!.k);
    if (now > 500) xs.push(v.own[0][2]);
  }
  const steps = xs.slice(1).map((x, i) => x - xs[i]);
  assert.ok(steps.every((s) => s >= -1e-9 && s < 0.6), `jumps of ${Math.max(...steps)}`);
  const end = line.newest!.k;
  line.add(pic(end + 2, 200, false), 3040);
  assert.equal(line.at(3300)!.seen.length, 0);
  line.add(pic(end, 0), 3310);
  assert.equal(line.newest!.k, end + 2, 'an old picture changes nothing');
  line.add(pic(end + 4, 1), 9000); // after a long pause it carries on without running ahead
  line.add(pic(end + 6, 2), 9033);
  assert.ok(line.tickAt(9034) <= end + 6 && line.delay < 120);
});
