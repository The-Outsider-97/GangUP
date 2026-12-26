/** What a team can see of the ground, as geometry. The engine decides which *units* are seen (`teamVisible`); this answers the same question for a *place*: for shots, effects,
 *  the supply and the light on the shared screen. Pure. */
import { RIFLE, VISION } from '../engine/constants.js';
import { angleDiff, nearestObstacle, segmentBlocked, type Rect } from '../engine/geom.js';
import type { Match } from '../engine/match.js';
import type { Actor, GameEvent } from '../engine/types.js';
import { lampOutline, type Point } from './view3d/lightfield.js';

export type Watcher = Pick<Actor, 'x' | 'y' | 'theta'>;

/** Whether one of these units has the place (x, y) in sight: range, 220 degrees forward, no cover in between. */
export function inSight(obstacles: readonly Rect[], units: readonly Watcher[], x: number, y: number): boolean {
  for (const u of units) {
    const dx = x - u.x, dy = y - u.y, d = Math.hypot(dx, dy);
    if (d > VISION.range) continue;
    if (d > 1e-6 && Math.abs(angleDiff(u.theta, Math.atan2(dy, dx))) > VISION.fov / 2) continue;
    if (!segmentBlocked(obstacles, u.x, u.y, x, y)) return true;
  }
  return false;
}

const STEP = 0.75; // metres between the places tested along a shot

/** A shot as somebody may see it who does not know what it hit. It ends where it would have ended without a hidden unit in its way, or earlier, where it leaves what can be seen
 *  (`lit`). So neither its length nor its look says that something unseen was there. */
export function clipShot(m: Match, e: GameEvent, lit: (x: number, y: number) => boolean): GameEvent {
  const a = Math.atan2(e.y1 - e.y0, e.x1 - e.x0), dx = Math.cos(a), dy = Math.sin(a);
  const wall = nearestObstacle(m.arena.obstacles, e.x0, e.y0, dx, dy, RIFLE.range), full = wall ?? RIFLE.range;
  let d = Math.min(STEP, full); // the muzzle itself: the shooter is known
  while (d < full && lit(e.x0 + dx * Math.min(full - 0.01, d + STEP), e.y0 + dy * Math.min(full - 0.01, d + STEP))) d = Math.min(full, d + STEP);
  return { tick: e.tick, type: 'shot', actor: e.actor, x0: e.x0, y0: e.y0, x1: e.x0 + dx * d, y1: e.y0 + dy * d, result: wall !== null && d >= full ? 'cover' : 'miss' };
}

/** The outline of what a unit sees, up to exactly the range of its sight (a Main's lamp shines further). */
export const sightOutline = (obstacles: readonly Rect[], u: Watcher): Point[] => lampOutline(obstacles, u.x, u.y, u.theta, VISION.range);

/** The ground two groups of units both see, painted opaque on a canvas of its own. */
export class OverlapMask {
  private a: HTMLCanvasElement | null = null;
  private b: HTMLCanvasElement | null = null;
  constructor() { if (typeof document !== 'undefined') { this.a = document.createElement('canvas'); this.b = document.createElement('canvas'); } }

  paint(w: number, h: number, scale: number, ox: number, oy: number, obstacles: readonly Rect[], groups: readonly [readonly Watcher[], readonly Watcher[]], colour = '#fff'): HTMLCanvasElement | null {
    const cs = [this.a, this.b].map((c) => { if (!c) return null; if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return c.getContext('2d'); });
    const [a, b] = cs;
    if (!a || !b || !this.a || !this.b) return null;
    [a, b].forEach((c, i) => {
      c.globalCompositeOperation = 'source-over';
      c.clearRect(0, 0, w, h);
      c.fillStyle = colour;
      for (const u of groups[i]) {
        c.beginPath();
        c.moveTo(ox + u.x * scale, oy + u.y * scale);
        for (const p of sightOutline(obstacles, u)) c.lineTo(ox + p.x * scale, oy + p.y * scale);
        c.closePath();
        c.fill();
      }
    });
    a.globalCompositeOperation = 'destination-in';
    a.drawImage(this.b, 0, 0);
    return this.a;
  }
}
