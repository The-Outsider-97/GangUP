/** What the 3D picture consists of at this moment, as plain data. This is the only place where the match is read for the 3D scene, and everything about units passes
 *  `MatchView.sees` first: a unit the viewer may not see gives no model, no lamp, no glow and no contact shadow, because the drawing side never hears of it. */
import type { Rect } from '../../engine/geom.js';
import type { Match } from '../../engine/match.js';
import type { Actor, Team } from '../../engine/types.js';
import type { Glow } from '../lighting.js';
import type { MatchView } from '../view.js';
import { aimOf, type Aim } from './aim.js';
import { hides, type Eye } from './camera.js';
import { fill, type Placed, type Size } from './covers.js';
import { VISION } from '../../engine/constants.js';
import { LAMP, lampOutline, type Point } from './lightfield.js';
import type { ModelDef, ModelPack } from './models.js';
import type { Jolt } from '../effects.js';
import { ROCK, UnitMotion } from './pose.js';
import { about, inView, invertRigid, multiply, qmul, rigid, sub, toWorld3, yawOf, type Mat4, type Vec3 } from './space.js';

/** The scale at which a unit stays inside its collider all round, rear shield included. Colliders never overlap, so neither do the units. */
export const fitScale = (def: ModelDef, radius: number): number => radius / (def.reach ?? radius);
/** Metres above the floor at which the supply crate floats: units drive below it instead of through it. */
export const CRATE_HEIGHT = 1.05;
/** Seconds a destroyed unit takes to sink away. */
const FALL = 0.9;
/** How far the barrel can tilt before it would cut into the unit's own roof (seen from outside). */
const MAX_DROP = (8 * Math.PI) / 180;

/** What of a match the picture needs. The phone, which has no match, builds these two from what it was sent. */
export type World = Pick<Match, 'arena' | 'live' | 'tick'>;
export type Eyes = Pick<MatchView, 'sees' | 'pickup' | 'shared' | 'neutral'>;

export interface Instance {
  model: string; matrices: Mat4[]; team: Team | -1; shield: number; hurt: number; opacity: number;
  /** 0 whole .. 1 nearly destroyed */
  damage: number;
  /** drawn over everything else: what the viewer holds in first person */
  front?: boolean;
}
export interface Lamp { main: boolean; x: number; y: number; team: Team; theta: number; own: boolean; nose: number; range: number; power: number; /** strength of the light by the unit's back, 1 = as always */ back: number; outline: Point[] }
export interface Shade { x: number; y: number; r: number }
/** A unit the viewer sees, where it is drawn: for bars, numbers and clicks. */
export interface Mark { a: Actor; x: number; y: number; height: number }
export interface FrameData {
  instances: Instance[]; lamps: Lamp[]; glows: Glow[]; shades: Shade[]; marks: Mark[];
  /** where the followed Main's rifle points, in the 3D world */
  aim: { at: Aim['at']; point: Vec3 } | null;
  /** the lamps and shots light only what lamps of both teams reach */
  overlap: boolean;
  /** how bright the dark is, 1 = night */
  night: number;
}
const NIGHT = { all: 13, shared: 3.2 } as const;

interface Cover { rect: Rect; parts: Placed[]; opacity: number }
interface Falling { inst: Instance; at: Vec3; lean: number; age: number }

export class FrameBuilder {
  /** metres from the camera at which the simple models take over */
  far = Infinity;
  /** leave out what lies outside the picture */
  cull = true;
  readonly covers: Cover[];
  private motions = new Map<number, UnitMotion>();
  private hurt = new Map<number, { hp: number; k: number }>();
  private before = new Map<number, { x: number; y: number; theta: number }>();
  private backing = new Map<number, number>(); // 0 .. 1, how far the lights have changed over to reversing
  private last = new Map<number, Instance>();
  private falling: Falling[] = [];
  private alpha = 1;
  private outlines = new Map<number, { x: number; y: number; theta: number; p: Point[] }>();

  constructor(private readonly m: World, private readonly view: Eyes, private readonly pack: ModelPack, private readonly sizes: Size[]) {
    this.covers = [];
    this.addCovers();
  }
  /** Covers that have come into the match's list since the last time (a phone learns of them one by one). */
  addCovers(): void {
    for (const rect of this.m.arena.obstacles.slice(this.covers.length)) {
      const parts = fill(rect, this.sizes);
      if (!parts) throw new Error(`no containers fit the cover of ${rect.x1 - rect.x0} x ${rect.y1 - rect.y0} m`);
      this.covers.push({ rect, parts, opacity: 1 });
    }
    this.outlines.clear(); // more covers, other shadows
  }

  /** Call before every tick of the match: the picture is drawn between the last two ticks, so it moves evenly on screens faster than 60 Hz. */
  remember(): void {
    for (const a of this.m.live) {
      const b = this.before.get(a.id);
      if (b) { b.x = a.x; b.y = a.y; b.theta = a.theta; } else this.before.set(a.id, { x: a.x, y: a.y, theta: a.theta });
    }
  }
  /** `alpha`: how much of the running tick has passed (1 = show the latest state). */
  between(alpha: number): void { this.alpha = Math.min(1, Math.max(0, alpha)); }
  /** The unit as it is shown now: the same unit with the position and heading in between the ticks. */
  shown(a: Actor): Actor {
    const b = this.before.get(a.id), k = this.alpha;
    if (!b || k >= 1) return a;
    const turn = wrap(a.theta - b.theta);
    return Object.create(a, { x: { value: b.x + (a.x - b.x) * k }, y: { value: b.y + (a.y - b.y) * k }, theta: { value: b.theta + turn * k } }) as Actor;
  }

  /** Something shook a unit. */
  jolt(j: Jolt): void { if (this.view.sees(j.id)) this.motions.get(j.id)?.rock.push(j.dx, j.dy, ROCK[j.kind] * j.strength); }
  fired(id: number): void { if (this.view.sees(id)) this.motions.get(id)?.fired(); }
  /** A unit was destroyed: what the viewer saw of it topples and sinks. Nothing, if it was not in sight. */
  fell(a: Actor): void {
    const inst = this.last.get(a.id);
    if (inst && this.view.sees(a.id)) this.falling.push({ inst: { ...inst, front: false, shield: 0, damage: 1 }, at: toWorld3(a.x, a.y), lean: a.id * 2.4, age: 0 });
  }
  /** Another team is followed: what the previous view showed is not this one's to see. */
  clear(): void { this.motions.clear(); this.backing.clear(); this.hurt.clear(); this.last.clear(); this.falling = []; }

  private motion(a: Actor, def: ModelDef): UnitMotion {
    let s = this.motions.get(a.id);
    if (!s) this.motions.set(a.id, (s = new UnitMotion((def.wheel as number) * fitScale(def, a.radius))));
    return s;
  }

  build(dt: number, eye: Eye, focus: Actor | null, glows: Glow[]): FrameData {
    const out: FrameData = { instances: [], lamps: [], glows, shades: [], marks: [], aim: null, overlap: this.view.shared, night: this.view.neutral ? NIGHT[this.view.neutral] : 1 };
    const vp = eye.viewProjection, near = focus && this.shown(focus);
    for (const c of this.covers) {
      const want = near && !eye.first && hides(c.rect, eye.eye, near.x, near.y) ? 0.16 : 1;
      c.opacity += (want - c.opacity) * (1 - Math.exp(-dt / 0.1));
      if (Math.abs(want - c.opacity) < 0.01) c.opacity = want;
      for (const p of c.parts) {
        const at = toWorld3(p.x, p.y);
        if (!this.cull || inView(vp, [at[0], at[1], 1.1], Math.hypot(p.w, p.l) / 2 + 1.1)) out.instances.push(plain(`container_${p.w}x${p.l}`, [rigid(at, about(2, p.across ? Math.PI / 2 : 0))], c.opacity));
      }
    }
    const crate = this.view.pickup;
    if (crate) out.instances.push(this.still('crate_closed', crate.x, crate.y, CRATE_HEIGHT + 0.06 * Math.sin(this.m.tick / 40)));
    this.last.clear();
    for (const real of this.m.live) {
      if (!real.alive || !this.view.sees(real.id)) { this.motions.delete(real.id); this.hurt.delete(real.id); this.backing.delete(real.id); continue; }
      const a = this.shown(real), name = a.kind === 'main' ? 'main' : 'minion', def = this.pack.models[name], motion = this.motion(a, def), scale = fitScale(def, a.radius);
      motion.step(a, dt);
      const h = this.hurt.get(a.id) ?? { hp: a.hp, k: 0 };
      h.k = a.hp < h.hp - 1e-6 ? 1 : Math.max(0, h.k - dt / 0.25);
      h.hp = a.hp;
      this.hurt.set(a.id, h);
      const own = eye.first && a.id === focus?.id, at = toWorld3(a.x, a.y, 0.4);
      const lamp = a.kind === 'main' ? LAMP.main : LAMP.minion, range = this.view.shared ? VISION.range : lamp.range; // where sight itself is shown, a lamp shows no more than the unit sees
      const R = LAMP.reverse, was = this.backing.get(a.id) ?? 0, back = was + ((real.speed < -R.speed ? 1 : 0) - was) * (1 - Math.exp(-dt / R.time));
      this.backing.set(a.id, back);
      out.lamps.push({ main: a.kind === 'main', x: a.x, y: a.y, team: a.team, theta: a.theta, own, nose: a.radius * 0.85, range, power: lamp.power * (1 + (R.front - 1) * back), back: 1 + (R.back - 1) * back, outline: this.outline(a, range) });
      out.shades.push({ x: a.x, y: a.y, r: a.radius * 1.5 });
      if (!own) out.marks.push({ a: real, x: a.x, y: a.y, height: def.bounds[1][2] * scale });
      if (!own && a.id !== focus?.id && this.cull && !inView(vp, at, 1.2)) continue; // its light may still reach into the picture, the unit itself does not
      const aim = aimOf(this.m, this.view, a), from = own ? eye.eye[2] : def.bounds[1][2] * 0.85 * scale;
      const drop = motion.lower(from, aim.z, aim.distance, dt);
      const parts = motion.matrices(def, a, this.m.tick, scale, a.mode === 'sword' && !own ? this.room(real) : 1, own ? 0 : Math.min(MAX_DROP, Math.max(-MAX_DROP, drop)), 0, own ? 0 : this.lean(real, motion, def.bounds[1][2] * scale));
      if (a.id === focus?.id) out.aim = { at: aim.at, point: toWorld3(a.x + Math.cos(a.theta) * aim.distance, a.y + Math.sin(a.theta) * aim.distance, from - Math.tan(drop) * Math.max(0.3, aim.distance)) };
      const distance = Math.hypot(...sub(at, eye.eye)), simple = !own && distance > this.far && !!this.pack.models[`${name}_far`];
      const inst: Instance = { model: simple ? `${name}_far` : name, matrices: own ? held(def, parts, a, eye, (out.aim as { point: Vec3 }).point, motion.recoil) : parts, team: a.team, shield: a.shieldMax > 0 ? a.shield / a.shieldMax : 0,
        hurt: own ? 0 : h.k, opacity: 1, damage: Math.min(1, Math.max(0, 0.75 - a.hp / a.hpMax) / 0.75), front: own };
      out.instances.push(inst);
      this.last.set(a.id, own ? { ...inst, matrices: parts } : inst);
    }
    this.falling = this.falling.filter((f) => (f.age += dt) < FALL);
    for (const f of this.falling) {
      const k = f.age / FALL, tip = multiply(rigid([f.at[0], f.at[1], f.at[2] - 0.45 * k * k], qmul(qmul(about(2, f.lean), about(0, 1.1 * Math.min(1, k * 2.2))), about(2, -f.lean))), rigid([-f.at[0], -f.at[1], -f.at[2]], [0, 0, 0, 1]));
      out.instances.push({ ...f.inst, matrices: f.inst.matrices.map((m) => multiply(tip, m)), hurt: Math.max(0, 1 - k * 4), opacity: Math.min(1, (1 - k) * 2) });
    }
    return out;
  }

  /** The lit area of a unit, kept while it stands still. */
  private outline(a: Actor, range: number): Point[] {
    const o = this.outlines.get(a.id);
    if (o && o.x === a.x && o.y === a.y && o.theta === a.theta) return o.p;
    const p = lampOutline(this.m.arena.obstacles, a.x, a.y, a.theta, range);
    this.outlines.set(a.id, { x: a.x, y: a.y, theta: a.theta, p });
    return p;
  }

  /** How far a unit may rock now: never so far that its top would touch a neighbour, which may be rocking the other way. */
  private lean(a: Actor, motion: UnitMotion, height: number): number {
    const want = Math.hypot(motion.rock.x, motion.rock.y);
    if (want < 1e-4) return 0;
    let gap = Infinity;
    for (const b of this.m.live) if (b !== a && b.alive && this.view.sees(b.id)) gap = Math.min(gap, (Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius) / 2);
    for (const o of this.m.arena.obstacles) gap = Math.min(gap, Math.hypot(Math.max(o.x0 - a.x, 0, a.x - o.x1), Math.max(o.y0 - a.y, 0, a.y - o.y1)) - a.radius);
    return Math.min(want, Math.asin(Math.min(1, Math.max(0, gap) / height)));
  }

  /** Free space around a unit for its resting swords, 0 to 1: from the units of its own team the viewer sees and the covers. An enemy that close is what they are for. */
  private room(a: Actor): number {
    let gap = Infinity;
    for (const b of this.m.live) if (b !== a && b.alive && b.team === a.team && this.view.sees(b.id)) gap = Math.min(gap, Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius);
    for (const o of this.m.arena.obstacles) gap = Math.min(gap, Math.hypot(Math.max(o.x0 - a.x, 0, a.x - o.x1), Math.max(o.y0 - a.y, 0, a.y - o.y1)) - a.radius);
    return Math.min(1, Math.max(0, (gap - 0.1) / 0.5));
  }

  private still(model: string, x: number, y: number, z: number): Instance {
    const matrices = [rigid(toWorld3(x, y, z), [0, 0, 0, 1])];
    for (const n of this.pack.models[model].nodes) matrices.push(multiply(matrices[n.parent + 1], rigid(n.rest, n.rest.slice(3))));
    return plain(model, matrices);
  }
}

const plain = (model: string, matrices: Mat4[], opacity = 1): Instance => ({ model, matrices, team: -1, shield: 0, hurt: 0, opacity, damage: 0 });
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** First person: of the viewer's own Main only the rifle or the swords are drawn, held where a person expects them. */
const HELD: Record<string, Vec3> = { gun: [-0.17, -0.30, -0.20], sword_R: [-0.30, -0.42, -0.17], sword_L: [0.30, -0.42, -0.17] };
function held(def: ModelDef, parts: Mat4[], a: Actor, eye: Eye, mark: Vec3, recoil: number): Mat4[] {
  const none = new Float32Array(16), view = multiply(rigid(eye.eye, about(2, yawOf(a.theta))), rigid([0, 0, 0], about(0, -eye.pitch)));
  const inBody = invertRigid(parts[0]), k = Math.hypot(parts[0][0], parts[0][1], parts[0][2]);
  const shown = a.mode === 'sword' ? ['sword_R', 'sword_L'] : ['gun'];
  const out: Mat4[] = parts.map(() => none);
  def.nodes.forEach((n, i) => {
    if (shown.includes(n.name)) {
      const local = multiply(inBody, parts[i + 1]);
      for (let c = 0; c < 12; c++) local[c] *= k; // its turn within the body, at the unit's scale
      const at = HELD[n.name], back = n.name === 'gun' ? recoil : 0;
      local[12] = at[0]; local[13] = at[1] + 0.06 * back; local[14] = at[2] + 0.012 * back; // thrown back, and the muzzle climbs
      out[i + 1] = multiply(view, local);
      if (n.name === 'gun') { // the rifle points at the mark
        const p: Vec3 = [out[i + 1][12], out[i + 1][13], out[i + 1][14]], d = sub(mark, p), flat = Math.hypot(d[0], d[1]);
        const yaw = Math.max(-0.5, Math.min(0.5, wrap(Math.atan2(d[0], -d[1]) - yawOf(a.theta))));
        out[i + 1] = rigid(p, qmul(about(2, yawOf(a.theta) + yaw), about(0, Math.max(-0.4, Math.min(0.75, Math.atan2(-d[2], flat))) - 0.07 * recoil)), k);
      }
    } else if (n.name === 'gun_pitch' && shown.includes('gun')) out[i + 1] = multiply(out[n.parent + 1], multiply(invertRigid(parts[n.parent + 1]), parts[i + 1]));
  });
  return out;
}
