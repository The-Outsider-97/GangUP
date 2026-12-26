/** Turns pictures of the match that arrive thirty times a second, and never quite evenly, into smooth movement. Pure.
 *
 *  Each picture carries the tick it shows. The earliest arrivals of the last seconds tell how the host's clock runs; the screen shows a moment that lies one picture and a little
 *  reserve for the Wi-Fi's unevenness in the past, between two pictures it already has. It never guesses ahead: a unit must not appear where it may not be. */
import type { OwnUnit, SeenUnit, StateMessage } from '../phones/protocol.js';

const TICK_MS = 1000 / 60, KEPT = 16, WINDOW = 45;
export const PICTURE_MS = 2 * TICK_MS;

export class Timeline {
  private pictures: StateMessage[] = [];
  private arrivals: number[] = []; // arrival time minus the time of the tick
  private jitter = 0;

  clear(): void { this.pictures = []; this.arrivals = []; this.jitter = 0; }
  get newest(): StateMessage | null { return this.pictures[this.pictures.length - 1] ?? null; }
  /** Milliseconds the screen is behind the newest possible picture. */
  get delay(): number { return PICTURE_MS + Math.min(80, Math.max(6, this.jitter * 2)); }

  add(s: StateMessage, now: number): void {
    const last = this.newest;
    if (last && s.k < last.k) { if (last.k - s.k < 600) return; this.clear(); } // an old one; much older: another match
    const off = now - s.k * TICK_MS, base = this.base;
    if (last && s.k > last.k && off - base > 250) this.arrivals = []; // the match stood still, or the host is slower than the clock: start counting again
    if (last && s.k === last.k) { this.pictures[this.pictures.length - 1] = s; return; } // the same moment again (paused): only what is selected can have changed
    this.arrivals.push(off);
    if (this.arrivals.length > WINDOW) this.arrivals.shift();
    this.jitter += (Math.min(100, off - this.base) - this.jitter) * 0.08;
    this.pictures.push(s);
    if (this.pictures.length > KEPT) this.pictures.shift();
  }
  private get base(): number { return this.arrivals.length ? Math.min(...this.arrivals) : 0; }

  /** The tick shown at this time, as a fraction. */
  tickAt(now: number): number {
    const last = this.newest;
    if (!last) return 0;
    return Math.min(last.k, Math.max(this.pictures[0].k, (now - this.base - this.delay) / TICK_MS));
  }

  /** Who is shown at this time, and where. A unit is shown only when the later of the two pictures has it. */
  at(now: number): { tick: number; own: OwnUnit[]; seen: SeenUnit[]; state: StateMessage } | null {
    if (!this.pictures.length) return null;
    const tick = this.tickAt(now);
    let i = this.pictures.findIndex((p) => p.k >= tick);
    if (i < 0) i = this.pictures.length - 1;
    const b = this.pictures[i], a = this.pictures[Math.max(0, i - 1)], f = b.k > a.k ? Math.min(1, Math.max(0, (tick - a.k) / (b.k - a.k))) : 1;
    return { tick, own: between(a.u, b.u, f), seen: between(a.e, b.e, f), state: b };
  }
}

function between<T extends OwnUnit | SeenUnit>(a: readonly T[], b: readonly T[], f: number): T[] {
  if (f >= 1) return [...b];
  const before = new Map(a.map((u) => [u[0], u]));
  return b.map((u) => {
    const p = before.get(u[0]);
    if (!p || Math.hypot(u[2] - p[2], u[3] - p[3]) > 3) return u;
    const n = [...u] as T, turn = Math.atan2(Math.sin(u[4] - p[4]), Math.cos(u[4] - p[4]));
    n[2] = p[2] + (u[2] - p[2]) * f;
    n[3] = p[3] + (u[3] - p[3]) * f;
    n[4] = p[4] + turn * f;
    return n;
  });
}
