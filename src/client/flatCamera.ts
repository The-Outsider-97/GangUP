/** The camera of the flat pictures: the computer's 2D view and the phone's map. Pure numbers.
 *
 *  Whole arena: everything, up is always the same direction. Follow, no turning: the unit in the middle, up stays the same. Follow and turn: the unit looks up, and the arena turns around it. */
import { GLIDE, ease, flatView, shortWay, type CameraView } from './cameras.js';

/** The point of the arena in the middle of the picture, pixels per metre, and how far the arena is turned (clockwise, in radians). */
export interface Lens { cx: number; cy: number; scale: number; angle: number }
export interface FlatOptions {
  arena: readonly [number, number];
  /** metres across the shorter side of the picture while a unit is followed */
  metres: number;
  /** the part of the picture's height the followed unit stands below the middle, when the picture turns with it */
  lead: number;
  /** pixels left free around the whole arena */
  pad: number;
  /** the closest it goes, in pixels per metre */
  most: number;
}
const UP = -Math.PI / 2, TURN = 0.12;

export class FlatCamera {
  private view: Exclude<CameraView, 'first'> = 'global';
  private w = 1; private h = 1; private top = 0;
  private zoomed = 1;
  private moved: { cx: number; cy: number; angle: number } | null = null; // looked away with two fingers
  private heading: number | null = null;
  private now: Lens; private from: Lens | null = null; private t = 1;
  /** Go at once instead of gliding: for people who asked their system for less motion. */
  calm = false;

  constructor(private readonly o: FlatOptions) { this.now = this.whole(); }

  get mode(): Exclude<CameraView, 'first'> { return this.view; }
  set(v: CameraView): void { const f = flatView(v); if (f === this.view) return; this.view = f; this.moved = null; this.zoomed = 1; this.heading = null; this.glide(); }
  /** `top`: pixels at the top that something else covers. */
  area(w: number, h: number, top = 0): void { this.w = w; this.h = h; this.top = top; if (!this.from) this.now = this.wanted(null); }
  /** Travel to the new place instead of jumping: another view or another unit. */
  glide(): void { this.from = this.calm ? null : { ...this.now }; this.t = 0; this.heading = null; }
  /** Begin close by the unit and draw back: out of its eyes. */
  leave(): void { if (this.calm) return; this.now = { ...this.wanted(null) }; this.now.scale *= 2.6; this.glide(); }
  /** Jump: a new match. */
  cut(): void { this.from = null; this.moved = null; this.zoomed = 1; this.heading = null; this.last = null; this.now = this.whole(); }

  private get mx(): number { return this.w / 2; }
  private get my(): number { return this.top + (this.h - this.top) / 2; }
  private whole(): Lens {
    const [W, H] = this.o.arena, p = this.o.pad * 2;
    return { cx: W / 2, cy: H / 2, scale: Math.max(0.1, Math.min((this.w - p) / W, (this.h - this.top - p) / H)), angle: 0 };
  }
  private last: { x: number; y: number; theta: number } | null = null;
  /** Pixels per metre without zooming by hand. */
  private get base(): number { return this.view === 'global' ? this.whole().scale : Math.min(this.w, this.h - this.top) / this.o.metres; }
  private wanted(u: { x: number; y: number; theta: number } | null): Lens {
    this.last = u ?? this.last;
    const at = this.last, scale = this.fit(this.base * this.zoomed);
    if (this.moved) return { ...this.moved, scale };
    if (this.view === 'global' || !at) return { ...this.whole(), scale };
    const turns = this.view === 'follow', h = this.heading ?? at.theta, ahead = turns ? (this.o.lead * (this.h - this.top)) / scale : 0;
    return { cx: at.x + Math.cos(h) * ahead, cy: at.y + Math.sin(h) * ahead, scale, angle: turns ? shortWay(UP - h) : 0 };
  }
  private fit(scale: number): number { return Math.min(this.o.most, Math.max(this.whole().scale * 0.96, scale)); }

  /** Once a picture: `u` is the followed unit where it is drawn now. */
  update(dt: number, u: { x: number; y: number; theta: number } | null): Lens {
    if (u) this.heading = this.heading === null ? u.theta : this.heading + shortWay(u.theta - this.heading) * (1 - Math.exp(-dt / TURN));
    const to = this.wanted(u);
    if (this.from) {
      this.t = Math.min(1, this.t + dt / GLIDE);
      const k = ease(this.t), a = this.from;
      this.now = { cx: a.cx + (to.cx - a.cx) * k, cy: a.cy + (to.cy - a.cy) * k, scale: a.scale * (to.scale / a.scale) ** k, angle: a.angle + shortWay(to.angle - a.angle) * k };
      if (this.t >= 1) this.from = null;
    } else this.now = to;
    return this.now;
  }

  get lens(): Lens { return this.now; }
  get scale(): number { return this.now.scale; }
  get angle(): number { return this.now.angle; }
  get gliding(): boolean { return this.from !== null; }
  /** Pixels at which the arena's corner (0, 0) lies, before the arena is turned around the middle of the picture. */
  get ox(): number { return this.mx - this.now.cx * this.now.scale; }
  get oy(): number { return this.my - this.now.cy * this.now.scale; }
  /** Turn a drawing around the middle of the picture. */
  turn(c: CanvasRenderingContext2D): void { if (this.now.angle) { c.translate(this.mx, this.my); c.rotate(this.now.angle); c.translate(-this.mx, -this.my); } }

  toScreen(x: number, y: number): { x: number; y: number } {
    const l = this.now, dx = (x - l.cx) * l.scale, dy = (y - l.cy) * l.scale, c = Math.cos(l.angle), s = Math.sin(l.angle);
    return { x: this.mx + dx * c - dy * s, y: this.my + dx * s + dy * c };
  }
  toWorld(px: number, py: number): { x: number; y: number } {
    const l = this.now, dx = (px - this.mx) / l.scale, dy = (py - this.my) / l.scale, c = Math.cos(l.angle), s = Math.sin(l.angle);
    return { x: l.cx + dx * c + dy * s, y: l.cy - dx * s + dy * c };
  }

  // ------------------------------------------------------------------ by hand
  /** It was moved away from what it follows. */
  get away(): boolean { return this.moved !== null; }
  back(): void { if (this.moved) { this.moved = null; if (this.view === 'global') this.zoomed = 1; this.glide(); } }
  zoomBy(k: number): void {
    this.zoomed = this.fit(this.base * this.zoomed * k) / this.base;
    if (!this.from) this.now = this.wanted(null);
  }
  /** Two fingers: moved by, and drawn apart around a point. Zooming alone stays with the unit. */
  look(dx: number, dy: number, zoom: number, px: number, py: number): void {
    const at = this.toWorld(px, py);
    this.zoomBy(zoom);
    if (!this.moved && Math.hypot(dx, dy) <= 1.5 && this.view !== 'global') return;
    if (!this.moved && this.view === 'global' && this.zoomed <= 1.001) return; // the whole arena is there: nothing to look for
    this.from = null;
    const now = this.toWorld(px, py), l = this.now, c = Math.cos(l.angle), s = Math.sin(l.angle), mx = (dx * c + dy * s) / l.scale, my = (-dx * s + dy * c) / l.scale;
    const [W, H] = this.o.arena;
    this.moved = { cx: Math.min(W, Math.max(0, l.cx + at.x - now.x - mx)), cy: Math.min(H, Math.max(0, l.cy + at.y - now.y - my)), angle: l.angle };
    this.now = { ...l, ...this.moved };
  }
}
