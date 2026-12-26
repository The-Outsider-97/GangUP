/** The camera of the shared screen when two people play against each other. It belongs to nobody: it frames what is shown. Pure numbers; no DOM and no WebGL.
 *
 *  Everything: it frames all units and the places of the last shots and blows. The host may come closer, but both Mains always stay in the picture.
 *  Shared sight: only units that are shown move it, and for a moment the places where they were last shown; with none it shows the whole arena. It is given nothing else, so its
 *  movement cannot give a hidden unit away. */
import { ARENA } from '../../engine/constants.js';
import type { Match } from '../../engine/match.js';
import type { GameEvent, Team } from '../../engine/types.js';
import type { MatchView } from '../view.js';
import { distanceFor, type Eye } from './camera.js';
import { lookAt, multiply, perspective, toWorld3, type Vec3 } from './space.js';

const rad = (d: number): number => (d * Math.PI) / 180;
export const ARENA_CAMERA = {
  tilt: { min: rad(25), max: rad(85), start: rad(58) }, turn: rad(60),
  zoom: { min: 0.45, max: 1.6 },
  fov: rad(46), near: 1, far: 260,
  /** seconds until about two thirds of a movement are made up */
  follow: 0.9, hand: 0.08,
  /** metres shown at least from side to side, and the part of the picture that is filled */
  least: 22, fill: 0.84, edge: 0.95,
  /** seconds the place of a shot, or of a unit that is no longer shown, still counts */
  remember: 2.5,
} as const;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
interface Place { x: number; y: number; at: number }

export class ArenaCamera {
  holding = false;
  private time = 0;
  private places = new Map<number, Place>(); // by unit, or below zero for the place of a shot
  private shots = 0;
  private x = ARENA.width / 2; private y = ARENA.height / 2; private distance = 0;
  private zoomTo = 1; private zoomed = 1; private tiltTo: number = ARENA_CAMERA.tilt.start; private tilted: number = ARENA_CAMERA.tilt.start; private turnTo = 0; private turned = 0;

  constructor(private readonly m: Match, private readonly view: MatchView) {
    m.listeners.push((raw) => { const e = view.event(raw); if (e) this.happened(e); });
  }

  zoomBy(steps: number): void { this.zoomTo = clamp(this.zoomTo * 1.12 ** steps, ARENA_CAMERA.zoom.min, ARENA_CAMERA.zoom.max); }
  tiltBy(angle: number): void { this.tiltTo = clamp(this.tiltTo + angle, ARENA_CAMERA.tilt.min, ARENA_CAMERA.tilt.max); }
  turnBy(angle: number): void { this.turnTo = clamp(this.turnTo + angle, -ARENA_CAMERA.turn, ARENA_CAMERA.turn); }

  private happened(e: GameEvent): void {
    if (this.view.shared || (e.type !== 'shot' && e.type !== 'sword' && e.type !== 'contact')) return; // in shared sight the units themselves say enough
    const a = this.m.actors.get(e.type === 'contact' ? e.a : e.actor);
    if (a) this.places.set(-1 - (this.shots++ % 24), { x: a.x, y: a.y, at: this.time });
  }

  /** The places that have to be in the picture. */
  points(): { x: number; y: number }[] {
    for (const t of [0, 1] as Team[]) {
      for (const a of this.view.shown(t)) this.places.set(a.id, { x: a.x, y: a.y, at: this.time });
      if (!this.view.shared) { const a = this.m.mainOf(t); this.places.set(a.id, { x: a.x, y: a.y, at: this.time }); } // also after it has fallen
    }
    for (const [k, p] of this.places) if (this.time - p.at > ARENA_CAMERA.remember) this.places.delete(k);
    return this.places.size ? [...this.places.values()] : [[0, 0], [ARENA.width, 0], [0, ARENA.height], [ARENA.width, ARENA.height]].map(([x, y]) => ({ x, y }));
  }

  /** How far back the camera has to stand, looking at (cx, cy), for these places to lie within `fill` of the picture. */
  private needed(points: readonly { x: number; y: number }[], cx: number, cy: number, aspect: number, fill: number): number {
    return distanceFor(points, cx, cy, this.forward(), ARENA_CAMERA.fov, aspect, fill);
  }
  private forward(): Vec3 {
    const flat = Math.cos(this.tilted);
    return [Math.sin(this.turned) * flat, Math.cos(this.turned) * flat, -Math.sin(this.tilted)];
  }

  at(dt: number, aspect: number): Eye {
    const C = ARENA_CAMERA, first = this.distance === 0, k = (time: number): number => (first ? 1 : 1 - Math.exp(-dt / time));
    this.time += dt;
    this.zoomed += (this.zoomTo - this.zoomed) * k(C.hand);
    this.tilted += (this.tiltTo - this.tilted) * k(C.hand);
    this.turned += (this.turnTo - this.turned) * k(C.hand);
    const p = this.points(), xs = p.map((q) => q.x), ys = p.map((q) => q.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    this.x += (cx - this.x) * k(C.follow);
    this.y += (cy - this.y) * k(C.follow);
    const least = C.least / 2 / Math.tan(C.fov / 2);
    const want = Math.max(least, this.needed(p, cx, cy, aspect, C.fill));
    this.distance += (want - this.distance) * k(C.follow);
    let d = this.distance / this.zoomed;
    if (!this.view.shared) d = Math.max(d, this.needed([this.m.mainOf(0), this.m.mainOf(1)], this.x, this.y, aspect, C.edge)); // whatever the host does, both Mains stay in the picture
    const f = this.forward(), target = toWorld3(this.x, this.y), eye: Vec3 = [target[0] - f[0] * d, target[1] - f[1] * d, target[2] - f[2] * d];
    return { eye, target, viewProjection: multiply(perspective(C.fov, aspect, C.near, C.far), lookAt(eye, target)), first: false, pitch: 0, fov: C.fov, aspect };
  }
}
