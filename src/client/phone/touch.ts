/** What fingers mean. Pure: positions in, meanings out; the page passes the browser's pointer events on. */

/** Parts of the stick's radius: up to `rest` nothing, up to `turn` the Main only turns (to aim), from there it drives, at `full` as fast as it can, and beyond `sprint` it sprints. */
export const STICK = { rest: 0.2, turn: 0.36, full: 0.9, sprint: 1.2 } as const;

/** Where the stick points, `dx`, `dy` from where the thumb came down and `r` its radius: clockwise from up, and how far. Null near that place. `room`: pixels from there to the lower edge
 *  of the screen; where they are few, a shorter pull down does as much. */
export function stick(dx: number, dy: number, r: number, room = Infinity): { angle: number; power: number; sprint: boolean } | null {
  if (dy > 0 && room < r) dy *= r / Math.max(room, r * 0.3);
  const l = Math.hypot(dx, dy) / r;
  if (l <= STICK.rest) return null;
  return { angle: Math.round(Math.atan2(dx, -dy) * 100) / 100, power: Math.round(32 * Math.min(1, Math.max(0, (l - STICK.turn) / (STICK.full - STICK.turn)))) / 32, sprint: l > STICK.sprint };
}

export interface MapActions {
  tap(x: number, y: number): void;
  /** two fingers: moved by, and around which point the distance between them changed */
  look(dx: number, dy: number, zoom: number, cx: number, cy: number): void;
  box(b: { x0: number; y0: number; x1: number; y1: number } | null, done: boolean): void;
}
interface Finger { x: number; y: number; x0: number; y0: number; t: number }
const TAP_MOVE = 12, TAP_MS = 600;

/** Fingers on the map: one taps, or draws a box while soldiers are being selected; two move and zoom. Fingers on the stick and the buttons never come here. */
export class MapTouch {
  private fingers = new Map<number, Finger>();
  private busy = false; // a second finger was down: what the first does until all are up is no tap
  boxes = false;

  constructor(private readonly on: MapActions) {}

  down(id: number, x: number, y: number, t: number): void {
    this.fingers.set(id, { x, y, x0: x, y0: y, t });
    if (this.fingers.size > 1) { if (!this.busy) this.on.box(null, false); this.busy = true; }
  }
  move(id: number, x: number, y: number): void {
    const f = this.fingers.get(id);
    if (!f) return;
    if (this.fingers.size === 2) {
      const o = [...this.fingers].find(([k]) => k !== id)?.[1] as Finger;
      const before = Math.hypot(f.x - o.x, f.y - o.y), after = Math.hypot(x - o.x, y - o.y);
      this.on.look((x - f.x) / 2, (y - f.y) / 2, before > 10 ? after / before : 1, (x + o.x) / 2, (y + o.y) / 2);
    }
    f.x = x; f.y = y;
    if (this.boxes && !this.busy && this.far(f)) this.on.box({ x0: f.x0, y0: f.y0, x1: x, y1: y }, false);
  }
  up(id: number, t: number): void {
    const f = this.fingers.get(id);
    if (!f) return;
    this.fingers.delete(id);
    if (!this.busy) {
      if (!this.far(f)) { if (t - f.t < TAP_MS) this.on.tap(f.x0, f.y0); }
      else if (this.boxes) this.on.box({ x0: f.x0, y0: f.y0, x1: f.x, y1: f.y }, true);
    }
    if (!this.fingers.size) this.busy = false;
  }
  cancel(id: number): void {
    this.fingers.delete(id);
    this.on.box(null, false);
    if (!this.fingers.size) this.busy = false;
  }
  private far(f: Finger): boolean { return Math.hypot(f.x - f.x0, f.y - f.y0) > TAP_MOVE; }
}

/** What a tap at a place of the arena is on. `reach`: how far a finger may miss, in metres. An enemy counts before the ground around it; own units only when they are asked for,
 *  so an order next to one's own soldiers is still an order. */
export function unitAt(units: readonly (readonly [h: number, main: number, x: number, y: number, ...rest: number[]])[], x: number, y: number, reach: number, soldiersOnly = false): number | null {
  let best: number | null = null, bd = Infinity;
  for (const u of units) {
    if (soldiersOnly && u[1]) continue;
    const d = Math.hypot(u[2] - x, u[3] - y) - (u[1] ? 0.5 : 0.35);
    if (d <= reach && d < bd) { bd = d; best = u[0]; }
  }
  return best;
}
