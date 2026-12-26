/** The 3D camera of a player or spectator: above the whole arena, behind and above the followed unit (turning with it, or not), or in its place (first person). It travels from one view
 *  or unit to the next. Pure numbers; no DOM and no WebGL. */
import { ARENA } from '../../engine/constants.js';
import type { Rect } from '../../engine/geom.js';
import { GLIDE, ease, type CameraView } from '../cameras.js';
import { Spring } from './spring.js';
import { cross, dot, lookAt, multiply, normalise, perspective, sub, toWorld3, type Mat4, type Vec3 } from './space.js';

const rad = (d: number): number => (d * Math.PI) / 180;
export const CAMERA = {
  /** how far the camera looks down on the arena, in radians: adjustable */
  tilt: { min: rad(20), max: rad(80), start: rad(50) },
  fov: rad(56), near: 0.3, far: 160,
  zoom: { min: 4, max: 16, start: 8.5 },
  /** metres the picture is moved ahead of the Main in the direction the camera looks */
  ahead: 1.5,
  /** seconds until the camera has made up about two thirds of a movement, a turn, a zoom or tilt step */
  follow: 0.12, turn: 0.28, zooming: 0.12,
  /** first person: the eye above the ground and before the unit's axis, looking up (+) or down (-) */
  first: { height: 0.86, forward: 0.12, fov: rad(68), near: 0.04, pitch: { min: rad(-40), max: rad(8), start: rad(-7) } },
  /** above the whole arena: it does not turn by itself */
  global: { tilt: { min: rad(45), max: rad(85), start: rad(64) }, fov: rad(46), far: 260, fill: 0.94 },
  /** how far the mouse turns the arena view, and the look in first person, to either side; behind a unit it goes all the way round */
  pan: { min: rad(-60), max: rad(60) },
  /** looking aside in first person, with two fingers or by turning the phone; 0 is straight ahead */
  glance: { min: rad(-110), max: rad(110) },
  /** turning around the Main: seconds until it has followed the mouse, until it starts to swing back once the Main drives on, and for swinging back */
  orbit: { follow: 0.05, wait: 0.5, back: 0.4 },
  /** how far a shot, a blow and a hit push the camera, in metres; in first person also how far the view jumps up, in radians */
  jolt: { recoil: 0.05, lunge: 0.05, hit: 0.13, most: 0.2, climb: { recoil: rad(0.7), lunge: 0, hit: rad(1.3) } },
  /** height of a cover, and of the part of the Main that has to stay in sight */
  cover: 2.2, body: [0.15, 0.95],
} as const;
const clamp = (v: number, r: { min: number; max: number }): number => Math.min(r.max, Math.max(r.min, v));

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export type ViewMode = CameraView;
/** Up in the pictures that do not turn: the same as in 2D. */
const NORTH = -Math.PI / 2;
/** How far back a camera that looks along `f` at the middle point has to stand for these points to lie within `fill` of the picture. */
export function distanceFor(points: readonly { x: number; y: number }[], cx: number, cy: number, f: Vec3, fov: number, aspect: number, fill: number): number {
  const c = toWorld3(cx, cy), r = normalise(cross(f, [0, 0, 1])), u = cross(r, f), t = Math.tan(fov / 2) * fill;
  let d = 0;
  for (const p of points) for (const z of [0, 1.2]) {
    const v = sub(toWorld3(p.x, p.y, z), c), along = dot(v, f);
    d = Math.max(d, Math.abs(dot(v, r)) / (t * aspect) - along, Math.abs(dot(v, u)) / t - along);
  }
  return d;
}
const CORNERS = [[0, 0], [ARENA.width, 0], [0, ARENA.height], [ARENA.width, ARENA.height]].map(([x, y]) => ({ x, y }));
/** From where, and which way: `yaw` is a heading of the game, `down` how far below level. */
interface Pose { eye: Vec3; target: Vec3; yaw: number; down: number; fov: number; near: number; far: number }
export interface Eye { eye: Vec3; target: Vec3; viewProjection: Mat4; /** seen through the Main's own eyes */ first: boolean; pitch: number; fov: number; aspect: number }

export class FollowCamera {
  mode: ViewMode = 'follow';
  private x = 0; private y = 0; private heading = 0; private theta = 0; private ux = 0; private uy = 0;
  private distance: number = CAMERA.zoom.start; private wanted: number = CAMERA.zoom.start;
  private angle: number = CAMERA.tilt.start; private tiltTo: number = CAMERA.tilt.start;
  private pitch: number = CAMERA.first.pitch.start;
  private placed = false;
  private above: number = CAMERA.global.tilt.start; private aboveTo: number = CAMERA.global.tilt.start;
  private from: Pose | null = null; private shown: Pose | null = null; private t = 1;
  /** Go at once instead of travelling. */
  calm = false;
  /** the followed unit's size, 1 = a Main: the eyes of a soldier are lower */
  size = 1;
  /** First person may look aside (the phone: two fingers, or tilting it). With a mouse the look is the Main's heading. */
  glances = false;
  /** What the tilted phone adds to the look, in radians. */
  readonly tilted = { yaw: 0, down: 0 };
  private glance = 0;
  private side = 0; private sideTo = 0; private rested = 0;
  private readonly push = new Spring(CAMERA.jolt.most);
  private readonly climb = new Spring(rad(3));
  /** The mouse button that turns the camera is down. */
  holding = false;
  /** Swing back behind the Main when it drives or turns: for a player, whose keys go by the Main's heading. A spectator's camera stays where it was put. */
  returns = true;

  get zoom(): number { return this.wanted; }
  get tilt(): number { return this.tiltTo; }
  set tilt(v: number) { this.tiltTo = clamp(v, CAMERA.tilt); }
  set zoom(v: number) { this.wanted = clamp(v, CAMERA.zoom); }
  zoomBy(steps: number): void { this.wanted = clamp(this.wanted * 1.12 ** steps, CAMERA.zoom); }
  /** Tilt the camera, or in first person look up and down. `angle` > 0 looks further down. */
  tiltBy(angle: number): void { if (this.mode === 'first') this.pitch = clamp(this.pitch - angle, CAMERA.first.pitch); else if (this.mode === 'global') this.aboveTo = clamp(this.aboveTo + angle, CAMERA.global.tilt); else this.tilt = this.tiltTo + angle; }
  /** Turn by hand; > 0 looks further to the right. Around the followed unit, or up to 60 degrees to either side over the whole arena and in first person. */
  turnBy(angle: number): void {
    if (this.mode === 'first' && this.glances) { this.glance = clamp(this.glance + angle, CAMERA.glance); this.rested = 0; return; }
    this.sideTo += angle; this.rested = 0;
    if (this.mode === 'global' || this.mode === 'first') this.sideTo = clamp(this.sideTo, CAMERA.pan);
  }
  /** Look straight ahead again, or north in the pictures that do not turn by themselves. */
  centre(): void { this.sideTo -= this.sideTo - wrap(this.sideTo); this.side = wrap(this.side); this.glance = this.sideTo = 0; this.pitch = CAMERA.first.pitch.start; }
  /** It looks aside, or further up or down than by itself. */
  get aside(): boolean { return this.glance !== 0 || this.pitch !== CAMERA.first.pitch.start; }
  /** The angle to the place behind the Main, -PI..PI. */
  get around(): number { return wrap(this.sideTo); }
  /** Pushed by a shot or a hit, in the direction (dx, dy) of the game's plane. */
  jolt(kind: 'hit' | 'recoil' | 'lunge', dx: number, dy: number, strength: number): void {
    this.push.push(dx, dy, CAMERA.jolt[kind] * strength);
    this.climb.push(0, 1, CAMERA.jolt.climb[kind] * strength);
  }
  /** Another view: the camera travels there. */
  go(mode: ViewMode): void { if (mode === this.mode) return; this.mode = mode; this.glide(); }
  /** Travel to where the camera now belongs (another view, another unit). */
  glide(): void { this.placed = false; this.side = this.sideTo = this.glance = 0; this.push.clear(); this.climb.clear(); this.from = this.calm ? null : this.shown; this.t = 0; }
  get gliding(): boolean { return this.from !== null; }
  /** Jump to the next target instead of travelling there (another Main, a new match). */
  cut(): void { this.placed = false; this.from = this.shown = null; this.side = this.sideTo = this.glance = 0; this.push.clear(); this.climb.clear(); }

  /** Follow a unit at the game position (x, y) that looks along `theta`. */
  update(dt: number, x: number, y: number, theta: number): void {
    if (!this.placed) { this.x = this.ux = x; this.y = this.uy = y; this.heading = this.theta = theta; this.placed = true; }
    const k = (time: number): number => 1 - Math.exp(-dt / time);
    this.x += (x - this.x) * k(CAMERA.follow);
    this.y += (y - this.y) * k(CAMERA.follow);
    const turn = wrap(theta - this.heading), drives = dt > 0 && (Math.hypot(x - this.ux, y - this.uy) / dt > 0.4 || Math.abs(wrap(theta - this.theta)) / dt > 0.3);
    this.heading += turn * k(CAMERA.turn);
    this.rested = this.holding ? 0 : this.rested + dt;
    const swings = this.mode === 'follow' || this.mode === 'first'; // the others stay as the hand left them
    if (swings && this.returns && drives && this.rested > CAMERA.orbit.wait && this.sideTo !== 0) {
      const full = this.sideTo - wrap(this.sideTo); // whole turns are not unwound
      this.side -= full; this.sideTo -= full;
      this.sideTo -= this.sideTo * k(CAMERA.orbit.back);
      if (Math.abs(this.sideTo) < 1e-3) this.sideTo = 0;
    }
    if (this.mode === 'first' && this.returns && drives && this.rested > CAMERA.orbit.wait && this.glance !== 0) { this.glance -= this.glance * k(CAMERA.orbit.back); if (Math.abs(this.glance) < 1e-3) this.glance = 0; } // ahead on the screen is ahead for the stick
    this.side += (this.sideTo - this.side) * k(CAMERA.orbit.follow);
    this.push.step(dt); this.climb.step(dt);
    this.distance += (this.wanted - this.distance) * k(CAMERA.zooming);
    this.angle += (this.tiltTo - this.angle) * k(CAMERA.zooming);
    this.above += (this.aboveTo - this.above) * k(CAMERA.zooming);
    if (this.from && (this.t += dt / GLIDE) >= 1) this.from = null;
    this.ux = x; this.uy = y; this.theta = theta; // first person looks exactly where the Main looks: a lag would make aiming wrong
  }

  private pose(aspect: number): Pose {
    if (this.mode === 'first') {
      const f = CAMERA.first, k = this.size, look = this.glances ? clamp(this.glance + this.tilted.yaw, CAMERA.glance) : this.side, yaw = this.theta + look, up = clamp(this.pitch - this.tilted.down, f.pitch) + this.climb.y, flat = Math.cos(up);
      const ex = this.ux + Math.cos(this.theta) * f.forward * k + this.push.x * 0.5, ey = this.uy + Math.sin(this.theta) * f.forward * k + this.push.y * 0.5, z = f.height * k;
      return { eye: toWorld3(ex, ey, z), target: toWorld3(ex + Math.cos(yaw) * flat, ey + Math.sin(yaw) * flat, z + Math.sin(up)), yaw, down: -up, fov: f.fov, near: f.near, far: CAMERA.far };
    }
    if (this.mode === 'global') {
      const g = CAMERA.global, yaw = NORTH + this.side, target = toWorld3(ARENA.width / 2, ARENA.height / 2), f: Vec3 = [Math.cos(yaw) * Math.cos(this.above), -Math.sin(yaw) * Math.cos(this.above), -Math.sin(this.above)];
      const d = distanceFor(CORNERS, ARENA.width / 2, ARENA.height / 2, f, g.fov, aspect, g.fill);
      return { eye: [target[0] - f[0] * d, target[1] - f[1] * d, target[2] - f[2] * d], target, yaw, down: this.above, fov: g.fov, near: CAMERA.near, far: g.far };
    }
    const h = (this.mode === 'fixed' ? NORTH : this.heading) + this.side, c = Math.cos(h), s = Math.sin(h), back = Math.cos(this.angle) * this.distance, ahead = this.mode === 'fixed' ? 0 : CAMERA.ahead;
    const lx = this.x + c * ahead + this.push.x, ly = this.y + s * ahead + this.push.y;
    return { target: toWorld3(lx, ly, 0.45), eye: toWorld3(lx - c * back, ly - s * back, 0.45 + Math.sin(this.angle) * this.distance), yaw: h, down: this.angle, fov: CAMERA.fov, near: CAMERA.near, far: CAMERA.far };
  }

  at(aspect: number): Eye {
    let p = this.pose(aspect);
    const a = this.from;
    if (a) {
      const k = ease(Math.min(1, this.t)), mix = (u: number, v: number): number => u + (v - u) * k, eye = a.eye.map((v, i) => mix(v, p.eye[i])) as Vec3, yaw = a.yaw + wrap(p.yaw - a.yaw) * k, down = mix(a.down, p.down);
      p = { eye, target: [eye[0] + Math.cos(yaw) * Math.cos(down), eye[1] - Math.sin(yaw) * Math.cos(down), eye[2] - Math.sin(down)], yaw, down, fov: mix(a.fov, p.fov), near: Math.min(a.near, p.near), far: Math.max(a.far, p.far) };
    }
    this.shown = p;
    const first = this.mode === 'first' && !a; // while it travels, the unit is seen from outside
    return { eye: p.eye, target: p.target, viewProjection: multiply(perspective(p.fov, aspect, p.near, p.far), lookAt(p.eye, p.target)), first, pitch: first ? -p.down : 0, fov: p.fov, aspect };
  }
}

/** Whether a cover stands between the eye and the Main at the game position (x, y): then it is drawn see-through. Tested low and high at the middle, both sides and
 *  the near end of the Main. */
export function hides(o: Rect, eye: Vec3, x: number, y: number): boolean {
  const box: [Vec3, Vec3] = [toWorld3(o.x0, o.y1, 0), toWorld3(o.x1, o.y0, CAMERA.cover)];
  const m = toWorld3(x, y);
  const v = normalise([m[0] - eye[0], m[1] - eye[1], 0]);
  const points: [number, number][] = [[m[0], m[1]], [m[0] - v[1] * 0.45, m[1] + v[0] * 0.45], [m[0] + v[1] * 0.45, m[1] - v[0] * 0.45], [m[0] - v[0] * 0.5, m[1] - v[1] * 0.5]];
  for (const z of CAMERA.body) for (const [px, py] of points) if (crosses(box, eye, [px, py, z])) return true;
  return false;
}
function crosses([lo, hi]: [Vec3, Vec3], a: Vec3, b: Vec3): boolean {
  let t0 = 0, t1 = 1;
  for (let i = 0; i < 3; i++) {
    const d = b[i] - a[i];
    if (Math.abs(d) < 1e-9) { if (a[i] < lo[i] || a[i] > hi[i]) return false; continue; }
    const p = (lo[i] - a[i]) / d, q = (hi[i] - a[i]) / d;
    t0 = Math.max(t0, Math.min(p, q)); t1 = Math.min(t1, Math.max(p, q));
  }
  return t0 <= t1;
}
