/** One player who plays on a phone, as the host's match knows them. What the phone sends is checked here and becomes the same calls a keyboard and a mouse make on
 *  `HumanController`; the engine then checks every order as always. The server has already decided which team the sender is. */
import { MAX_SOLDIERS } from '../../engine/constants.js';
import type { Match } from '../../engine/match.js';
import type { Team } from '../../engine/types.js';
import { HINTS, HumanController } from '../controller.js';
import { REASONS } from '../reasons.js';
import { Feed } from './feed.js';
import { DOCTRINES, FORMATIONS, RELEASE_MS, type Controls, type HostMessage } from './protocol.js';

export interface PhoneLine { must(m: HostMessage): void; latest(json: string): void }
const DOCTRINE_KEY = ['KeyZ', 'KeyX', 'KeyC', 'KeyV'] as const;
const REMEMBERED = 256;
/** Ticks between two pictures of the match: 30 a second. */
export const STATE_EVERY = 2;

const number = (v: unknown, lo: number, hi: number): number => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('number'); return Math.min(hi, Math.max(lo, v)); };
const whole = (v: unknown, lo: number, hi: number): number => { if (!Number.isInteger(v) || (v as number) < lo || (v as number) > hi) throw new Error('whole number'); return v as number; };
/** Steps of 1/32: finer than a thumb, and a replay does not fill with noise. */
const step = (v: number): number => Math.round(v * 32) / 32;

export class PhonePlayer {
  readonly ctl: HumanController;
  readonly feed: Feed;
  /** Asked to give up. The game decides when that takes effect (also during a pause). */
  onSurrender: () => void = () => {};
  /** Told about every control message that counts, for measuring. */
  onControl: (n: number) => void = () => {};
  private heard = -Infinity;
  private released = true;
  private fire = 0;
  private last = 0;
  private done: string[] = [];
  connected = true;

  constructor(private readonly m: Match, readonly team: Team, private readonly line: PhoneLine, public controls: Controls) {
    this.ctl = new HumanController(m, team, (text, kind) => line.must({ t: 'note', text, kind }), HINTS.touch);
    this.feed = new Feed(m, team);
    m.commandListeners.push((env, res) => { if (env.source === 'human' && env.team === team && !res.ok) line.must({ t: 'note', text: REASONS[res.reason ?? ''] ?? 'That order is not possible', kind: 'bad' }); });
  }

  /** The phone has a new connection (the first one, a reload, or somebody else on the seat). */
  arrive(match: number): void {
    this.connected = true;
    this.last = 0;
    this.release();
    for (const msg of this.feed.begin(match, this.controls)) this.line.must(msg);
    this.show();
  }
  leave(): void { this.connected = false; this.release(); }
  release(): void { this.ctl.releaseAll(); this.fire = 0; this.released = true; }

  /** One message of the phone. Anything malformed is dropped: it cannot come from the phone page. `running`: the match is not paused. */
  receive(raw: unknown, now: number, running: boolean): void {
    if (typeof raw !== 'object' || raw === null) return;
    const v = raw as Record<string, unknown>;
    try {
      if (v.t === 'c') this.held(v, now, running);
      else if (v.t === 'a' && typeof v.id === 'string' && v.id.length > 0 && v.id.length <= 24) {
        if (!this.done.includes(v.id)) {
          this.done.push(v.id);
          if (this.done.length > REMEMBERED) this.done.shift();
          this.act(v, running);
        }
        this.line.must({ t: 'done', id: v.id });
      }
    } catch { /* not what the page sends */ }
  }

  private held(v: Record<string, unknown>, now: number, running: boolean): void {
    const n = whole(v.n, 1, 1e12), push = whole(v.p, 0, 1e12), s = v.s as unknown[] | null, fire = whole(v.f, 0, 2);
    if (s !== null && !(Array.isArray(s) && s.length === 2)) return;
    const angle = s && number(s[0], -Math.PI, Math.PI), power = s ? step(number(s[1], 0, 1)) : 0;
    if (n <= this.last) return; // older than what already counts
    this.last = n;
    this.heard = now;
    if (!running) return;
    this.released = false;
    this.ctl.stick(push, angle, power, v.r === 1, this.controls.turn);
    if (fire !== this.fire) {
      if (fire) this.ctl.mouseDown(0, 0, 0, { shift: fire === 2, ctrl: false }); else this.ctl.mouseUp(0);
      this.fire = fire;
    }
    this.onControl(n);
  }

  private act(v: Record<string, unknown>, running: boolean): void {
    const c = this.ctl, m = this.m, key = (code: string, shift = false): void => { c.keyDown(code, { shift, ctrl: false }); };
    if (v.k === 'surrender') { this.onSurrender(); return; }
    if (!running) { this.line.must({ t: 'note', text: 'The match is paused', kind: 'warn' }); return; }
    switch (v.k) {
      case 'switch': key('Tab'); break;
      case 'reload': key('KeyR'); break;
      case 'stance': key(whole(v.v, 0, 1) ? 'KeyE' : 'KeyQ'); break;
      case 'squad': key(`Digit${whole(v.v, 1, 9)}`); break;
      case 'assign': key(`Digit${whole(v.v, 1, 9)}`, true); break;
      case 'ground': c.tapGround(number(v.x, 0, m.arena.width), number(v.y, 0, m.arena.height), v.rally === true); break;
      case 'unit': c.tapUnit(this.feed.unit(whole(v.u, 0, 1e9))); break;
      case 'pick': c.tapSelect(this.feed.unit(whole(v.u, 0, 1e9)), v.add === true); break;
      case 'units': { // a box drawn on the phone: the map may be turned, so the phone says who was in it
        const u = v.u as unknown[];
        if (!Array.isArray(u) || u.length > MAX_SOLDIERS) return;
        c.selectUnits(u.map((h) => this.feed.unit(whole(h, 0, 1e9))), v.add === true);
        break;
      }
      case 'none': c.selection.clear(); c.selectedSquad = 0; c.targetMode = 'none'; break;
      case 'doctrine': key(DOCTRINE_KEY[whole(v.v, 0, DOCTRINES.length - 1)]); break;
      case 'formation': c.formation(FORMATIONS[whole(v.v, 0, FORMATIONS.length - 1)]); break;
      case 'hold': key('KeyH'); break;
      case 'follow': key('KeyF'); break;
      case 'leader': key('KeyL'); break;
      case 'cancel': c.cancel(); break;
      default: break;
    }
  }

  /** Before every tick. */
  beforeTick(now: number): void {
    if (!this.released && now - this.heard > RELEASE_MS) this.release();
    this.ctl.onTick();
  }
  /** After every tick. */
  afterTick(): void {
    for (const msg of this.feed.tick()) if (this.connected) this.line.must(msg);
    if (this.m.tick % STATE_EVERY === 0) this.show();
  }
  show(): void { if (this.connected) this.line.latest(JSON.stringify(this.feed.state(this.ctl, this.last))); }
}
