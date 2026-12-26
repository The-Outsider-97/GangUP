/** A player on a phone, for tests: it knows only the messages the phone gets and answers with the messages a phone may send. */
import { PhonePlayer } from '../src/client/phones/player.js';
import { DEFAULT_CONTROLS, type HostMessage, type StateMessage, type ToPhone } from '../src/client/phones/protocol.js';
import type { Match } from '../src/engine/match.js';
import type { Team } from '../src/engine/types.js';
import { Rng } from '../src/engine/rng.js';

export class PhoneBot {
  readonly player: PhonePlayer;
  /** every message that reached this phone, as text, with the tick after which it came */
  readonly got: { tick: number; text: string }[] = [];
  state: StateMessage | null = null;
  private n = 0;
  private acts = 0;
  private rng: Rng;

  constructor(private readonly m: Match, readonly team: Team, seed: number, public onMessage: (msg: ToPhone, bot: PhoneBot) => void = () => {}, keep = false) {
    this.rng = new Rng(seed);
    const take = (text: string): void => { if (keep) this.got.push({ tick: m.tick, text }); const msg = JSON.parse(text) as ToPhone; if (msg.t === 's') this.state = msg; this.onMessage(msg, this); };
    this.player = new PhonePlayer(m, team, { must: (msg: HostMessage) => take(JSON.stringify(msg)), latest: take }, { ...DEFAULT_CONTROLS });
    this.player.onSurrender = () => m.submit({ source: 'human', team, cmd: { t: 'Surrender' }, issuedAt: m.tick });
    this.player.arrive(1);
  }
  get now(): number { return this.m.tick * (1000 / 60); }
  say(msg: Record<string, unknown>): void { this.player.receive(JSON.parse(JSON.stringify(msg)), this.now, true); }
  act(k: string, more: Record<string, unknown> = {}): void { this.say({ t: 'a', id: `t${this.team}-${++this.acts}`, k, ...more }); }
  private push = 0;
  /** A new push of the stick: `angle` clockwise from the way the Main faces now. */
  hold(angle: number | null, power: number, f = 0, sprint = false): void { this.say({ t: 'c', n: ++this.n, p: ++this.push, s: angle === null ? null : [angle, power], r: sprint ? 1 : 0, f }); }

  /** Decide something now and then: drive about, fight whatever is seen, order squads around. */
  think(): void {
    const s = this.state, r = this.rng;
    if (!s || this.m.tick % 6) return;
    const me = s.u.find((u) => u[1]);
    if (!me) return;
    const foe = [...s.e].sort((a, b) => Math.hypot(a[2] - me[2], a[3] - me[3]) - Math.hypot(b[2] - me[2], b[3] - me[3]))[0], goal = foe ?? [0, 0, 50, 30];
    const want = Math.atan2(goal[3] - me[3], goal[2] - me[2]), off = Math.atan2(Math.sin(want - me[4]), Math.cos(want - me[4]));
    this.hold(foe || r.next() < 0.8 ? off : Math.PI, foe ? 0.3 : 1, foe && Math.abs(off) < 0.2 ? (s.m.sword && r.next() < 0.5 ? 2 : 1) : 0);
    if (r.next() < 0.03) this.act('switch');
    if (r.next() < 0.03) this.act('reload');
    if (r.next() < 0.02) this.act('stance', { v: r.next() < 0.5 ? 0 : 1 });
    if (r.next() < 0.05) {
      const free = s.u.filter((u) => !u[1] && !u[8]).slice(0, 10), slot = 1 + Math.floor(r.next() * 9);
      this.act('none');
      for (const u of free) this.act('pick', { u: u[0], add: true });
      if (free.length) { this.act('assign', { v: slot }); this.act('doctrine', { v: r.next() < 0.7 ? 1 : Math.floor(r.next() * 4) }); this.act('formation', { v: Math.floor(r.next() * 3) }); }
    }
    if (r.next() < 0.2) {
      const mine = s.q.flatMap((q, i) => (q ? [i + 1] : []));
      if (mine.length) {
        this.act('squad', { v: mine[Math.floor(r.next() * mine.length)] });
        if (foe && r.next() < 0.6) this.act('unit', { u: foe[0] }); else this.act('ground', { x: 30 + r.next() * 40, y: 5 + r.next() * 50, rally: r.next() < 0.1 });
        if (r.next() < 0.1) { this.act('follow'); this.act('unit', { u: me[0] }); }
        if (r.next() < 0.05) this.act('hold');
      }
    }
  }
}
/** One tick of a match between bots. */
export function bout(m: Match, bots: PhoneBot[], each: () => void = () => {}): void {
  for (const b of bots) { b.think(); b.player.beforeTick(b.now); }
  each();
  m.step();
  for (const b of bots) b.player.afterTick();
}
