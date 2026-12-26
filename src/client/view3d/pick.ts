/** From a point on the screen to a point of the arena. A click on a unit gives that unit's own place, a click on a cover the cover, anything else the ground: so the controller
 *  gets game coordinates just as from the 2D view and gives the same commands. Only units that are drawn can be hit. */
import { ARENA } from '../../engine/constants.js';
import { rayRect, type Rect } from '../../engine/geom.js';
import { CAMERA, type Eye } from './camera.js';
import { cross, normalise, project, sub, toGame, toWorld3, type Vec3 } from './space.js';

export interface Pickable { x: number; y: number; r: number; height: number }

export function rayAt(eye: Eye, nx: number, ny: number): Vec3 {
  const f = normalise(sub(eye.target, eye.eye)), s = normalise(cross(f, [0, 0, 1])), u = cross(s, f), t = Math.tan(eye.fov / 2);
  return normalise([0, 1, 2].map((i) => f[i] + s[i] * nx * t * eye.aspect + u[i] * ny * t) as Vec3);
}

/** `nx`, `ny`: -1..1 from left to right and from bottom to top. Null: the point is above the horizon or off the floor. */
export function pick(eye: Eye, nx: number, ny: number, units: readonly Pickable[], covers: readonly Rect[]): { x: number; y: number } | null {
  const d = rayAt(eye, nx, ny), e = eye.eye, o = toGame(e[0], e[1]), flat = Math.hypot(d[0], d[1]);
  let best = Infinity, at: { x: number; y: number } | null = null;
  if (d[2] < -1e-6) {
    const t = -e[2] / d[2], g = toGame(e[0] + d[0] * t, e[1] + d[1] * t);
    if (g.x >= 0 && g.x <= ARENA.width && g.y >= 0 && g.y <= ARENA.height) { best = t; at = g; }
  }
  const dx = d[0] / (flat || 1), dy = -d[1] / (flat || 1); // the ray on the ground plan, in game directions
  for (const u of units) { // the nearest point of the ray to the unit's upright axis
    const along = Math.max(0, (u.x - o.x) * dx + (u.y - o.y) * dy), t = flat > 1e-6 ? along / flat : -e[2] / d[2];
    const z = e[2] + d[2] * t, r = u.r + 0.12;
    // looking steeply down the ray passes the axis above or below the body: test it where it goes through the body's middle as well
    const mid = d[2] < -1e-6 ? (e[2] - u.height / 2) / -d[2] : t, mx = o.x + dx * flat * mid, my = o.y + dy * flat * mid;
    const hit = (Math.hypot(o.x + dx * along - u.x, o.y + dy * along - u.y) <= r && z >= -0.05 && z <= u.height + 0.1) || (mid > 0 && Math.hypot(mx - u.x, my - u.y) <= r);
    if (hit && t < best) { best = t; at = { x: u.x, y: u.y }; }
  }
  if (flat > 1e-6) for (const c of covers) {
    const t = rayRect(o.x, o.y, dx, dy, c, 200);
    if (t === null) continue;
    let s = t / flat, z = e[2] + d[2] * s;
    if (z > CAMERA.cover) { // over the near edge: perhaps down onto the roof
      s = (e[2] - CAMERA.cover) / -d[2]; z = CAMERA.cover;
      const x = o.x + dx * flat * s, y = o.y + dy * flat * s;
      if (!(d[2] < 0) || x < c.x0 || x > c.x1 || y < c.y0 || y > c.y1) continue;
    }
    if (z >= 0 && s < best) { best = s; at = { x: Math.min(c.x1 - 0.01, Math.max(c.x0 + 0.01, o.x + dx * flat * s)), y: Math.min(c.y1 - 0.01, Math.max(c.y0 + 0.01, o.y + dy * flat * s)) }; }
  }
  return at;
}

/** Game coordinates and height to pixels of a stage of `w` x `h`; null when behind the eye. `ppm`: pixels per metre there. */
export function toScreen(eye: Eye, w: number, h: number, x: number, y: number, z = 0): { x: number; y: number; ppm: number } | null {
  const p = project(eye.viewProjection, toWorld3(x, y, z));
  if (p[3] < 0.06) return null;
  return { x: (p[0] / p[3] * 0.5 + 0.5) * w, y: (0.5 - (p[1] / p[3]) * 0.5) * h, ppm: h / (2 * Math.tan(eye.fov / 2) * p[3]) };
}
