/** The 3D view of one match: ties the camera, the scene and the overlay to the same `Match`, `MatchView` and effects the 2D view uses. It reads the match and never writes to it. */
import type { Match } from '../../engine/match.js';
import { MAIN } from '../../engine/constants.js';
import type { GameEvent, Team } from '../../engine/types.js';
import type { CameraView } from '../cameras.js';
import type { HumanController } from '../controller.js';
import type { Renderer } from '../renderer.js';
import type { Subject } from '../subject.js';
import type { MatchView } from '../view.js';
import { ArenaCamera } from './arenaCamera.js';
import { FollowCamera, type Eye } from './camera.js';
import { containerSizes } from './covers.js';
import { FrameBuilder, type FrameData } from './frame.js';
import { loadModels, type ModelPack } from './models.js';
import { Overlay, type Box } from './overlay.js';
import { pick, toScreen } from './pick.js';
import { QUALITY, type Quality } from './quality.js';
import { Scene } from './scene.js';

export interface Stage3D { scene: Scene; pack: ModelPack; quality: Quality; canvas: HTMLCanvasElement }
let stage: Stage3D | null = null;
let models: Promise<ModelPack> | null = null;

/** The canvas behind the stage, its WebGL and the models: made once and kept for the next match. Rejects with a reason a person can read. */
export async function prepare3D(quality: Quality): Promise<Stage3D> {
  if (stage && !stage.scene.lost && stage.quality === quality) return stage;
  models ??= loadModels();
  let pack: ModelPack;
  try { pack = await models; } catch (e) { models = null; throw e; } // the next attempt loads again
  if (stage && !stage.scene.lost && stage.quality === quality) return stage;
  stage?.scene.dispose();
  stage = null;
  const old = document.getElementById('stage3d') as HTMLCanvasElement, canvas = old.cloneNode(false) as HTMLCanvasElement; // a canvas keeps its first WebGL settings for life
  old.replaceWith(canvas);
  stage = { scene: new Scene(canvas, pack, quality), pack, quality, canvas };
  return stage;
}

export class View3D {
  readonly camera = new FollowCamera();
  /** Two people share the screen: the camera belongs to neither. */
  readonly arena: ArenaCamera | null;
  readonly overlay: Overlay;
  private readonly builder: FrameBuilder;
  private frame: FrameData | null = null;
  private eye: Eye | null = null;
  private w = 1; private h = 1;
  private fps = 0; private since = 0; private frames = 0;
  /** The selection box while it is drawn, in CSS pixels. */
  box: Box | null = null;
  /** Milliseconds this view spent on the last picture (without the graphics card's own time). */
  cost = 0;
  private readonly listener = (e: GameEvent): void => {
    if (e.type === 'shot') this.builder.fired(e.actor);
    else if (e.type === 'kill') { const a = this.m.actors.get(e.victim); if (a) this.builder.fell(a); }
  };

  constructor(private readonly stage3d: Stage3D, private readonly m: Match, private readonly view: MatchView, private readonly flat: Renderer, private readonly subject: Subject) {
    this.builder = new FrameBuilder(m, view, stage3d.pack, containerSizes(stage3d.pack.models));
    this.builder.far = QUALITY[stage3d.quality].far;
    this.overlay = new Overlay(m, view);
    this.arena = view.neutral ? new ArenaCamera(m, view) : null;
    stage3d.scene.setArena(m.arena);
    m.listeners.push(this.listener);
    const calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches; // then the units recoil, the camera does not
    this.camera.calm = calm;
    flat.impact.onJolt = (j) => { this.builder.jolt(j); if (!this.arena && j.id === this.subject.unit.id && !calm) this.camera.jolt(j.kind, j.dx, j.dy, j.strength); };
    view.onChange(() => { this.builder.clear(); this.overlay.clear(); this.frame = null; this.camera.cut(); });
  }

  get lost(): boolean { return this.stage3d.scene.lost; }
  /** What the mouse of the host turns, tilts and zooms. */
  get steered(): Pick<FollowCamera, 'holding' | 'zoomBy' | 'tiltBy' | 'turnBy'> { return this.arena ?? this.camera; }
  /** First person ends with the unit: the camera then holds above the place where it fell. */
  get first(): boolean { return !this.arena && this.camera.mode === 'first' && this.subject.unit.alive; }

  /** The picture changes over from 2D: into first person the camera comes down from above. */
  enter(v: CameraView): void {
    const c = this.camera, u = this.subject.unit;
    c.cut();
    c.mode = v === 'first' ? 'follow' : v;
    if (v === 'first') { c.update(0, u.x, u.y, u.theta); c.at(this.w / Math.max(1, this.h)); c.go(v); }
  }

  /** Before every tick of the match. */
  beforeTick(): void { this.builder.remember(); }

  /** `alpha`: how much of the running tick has passed. `centre`: orders go to the middle of the picture (the mouse is locked). */
  draw(dt: number, alpha: number, ctl: HumanController | null, paused: boolean, centre: boolean): void {
    const t0 = performance.now(), f = this.flat;
    this.w = f.cssW; this.h = f.cssH;
    this.stage3d.scene.resize(this.w, this.h, f.density);
    const c = f.beginOverlay(), shake = f.shake.offset();
    this.builder.between(alpha);
    const eye = this.arena ? this.arena.at(dt, this.w / Math.max(1, this.h)) : this.follow(dt, !!ctl);
    if (shake.x || shake.y) { const p = eye.viewProjection; for (let i = 0; i < 4; i++) { p[i * 4] += p[i * 4 + 3] * ((2 * shake.x) / this.w); p[i * 4 + 1] -= p[i * 4 + 3] * ((2 * shake.y) / this.h); } }
    const data = this.builder.build(paused ? 0 : dt, eye, this.arena ? null : this.subject.unit, f.lights.glows(this.m.tick));
    this.stage3d.scene.draw(data, eye);
    this.eye = eye; this.frame = data;
    this.since += dt; this.frames++;
    if (this.since >= 0.5) { this.fps = Math.round(this.frames / this.since); this.since = 0; this.frames = 0; }
    this.overlay.draw(c, this.w, this.h, eye, data, f.effects(), ctl, this.arena ? -1 : this.subject.unit.id, this.box, centre && eye.first && !!ctl && (ctl.selectedSquad > 0 || ctl.targetMode !== 'none'), this.fps ? `${this.fps} fps` : '');
    if (this.subject.soldier) this.overlay.pointer(this.builder.shown(this.subject.main));
    f.endOverlay(paused);
    this.cost = performance.now() - t0;
  }

  private follow(dt: number, returns: boolean): Eye {
    const unit = this.subject.unit, me = this.builder.shown(unit), still = this.camera.mode;
    if (still === 'first' && !unit.alive) this.camera.mode = 'follow';
    this.camera.size = unit.radius / MAIN.radius;
    this.camera.returns = returns;
    this.camera.update(dt, me.x, me.y, me.theta);
    const eye = this.camera.at(this.w / Math.max(1, this.h));
    this.camera.mode = still;
    return eye;
  }

  /** The point of the arena under a point of the stage (CSS pixels); `map`: it was on the small map. Null: nothing but darkness there. */
  pick(px: number, py: number): { x: number; y: number; map: boolean } | null {
    const b = this.overlay.mapBox(this.w, this.h);
    if (px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1) return { x: ((px - b.x0) / (b.x1 - b.x0)) * this.m.arena.width, y: ((py - b.y0) / (b.y1 - b.y0)) * this.m.arena.height, map: true };
    if (!this.eye || !this.frame) return null;
    const p = pick(this.eye, (px / this.w) * 2 - 1, 1 - (py / this.h) * 2, this.frame.marks.filter((k) => k.a.alive && this.view.sees(k.a.id)).map((k) => ({ x: k.x, y: k.y, r: k.a.radius, height: k.height })), this.builder.covers.filter((c) => c.opacity > 0.9).map((c) => c.rect));
    if (!p) return null;
    const unit = this.frame.marks.find((k) => k.x === p.x && k.y === p.y); // the unit's place in the match, not the one in between two ticks
    return unit ? { x: unit.a.x, y: unit.a.y, map: false } : { ...p, map: false };
  }
  /** The middle of the picture, in CSS pixels. */
  get middle(): { px: number; py: number } { return { px: this.w / 2, py: this.h / 2 }; }

  /** The own soldiers inside a box on the screen. */
  inBox(b: Box, team: Team): number[] {
    const eye = this.eye;
    if (!eye) return [];
    const lx = Math.min(b.x0, b.x1), hx = Math.max(b.x0, b.x1), ly = Math.min(b.y0, b.y1), hy = Math.max(b.y0, b.y1);
    return this.m.live.filter((a) => { if (!a.alive || a.team !== team || a.kind !== 'soldier') return false; const p = toScreen(eye, this.w, this.h, a.x, a.y, 0.25); return !!p && p.x >= lx && p.x <= hx && p.y >= ly && p.y <= hy; }).map((a) => a.id);
  }

  dispose(): void { this.flat.impact.onJolt = null; const i = this.m.listeners.indexOf(this.listener); if (i >= 0) this.m.listeners.splice(i, 1); }
}
