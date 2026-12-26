/** The camera of the flat pictures: the computer's 2D view and the phone's map. Pure numbers.
 *
 *  Whole arena: everything, up is always the same direction. Follow, no turning: the unit in the middle, up stays the same. Follow and turn: the unit looks up, and the arena turns around it. */
import { GLIDE, ease, flatView, shortWay } from './cameras.js';
const UP = -Math.PI / 2, TURN = 0.12;
export class FlatCamera {
    o;
    view = 'global';
    w = 1;
    h = 1;
    top = 0;
    zoomed = 1;
    moved = null; // looked away with two fingers
    heading = null;
    now;
    from = null;
    t = 1;
    /** Go at once instead of gliding: for people who asked their system for less motion. */
    calm = false;
    constructor(o) {
        this.o = o;
        this.now = this.whole();
    }
    get mode() { return this.view; }
    set(v) { const f = flatView(v); if (f === this.view)
        return; this.view = f; this.moved = null; this.zoomed = 1; this.heading = null; this.glide(); }
    /** `top`: pixels at the top that something else covers. */
    area(w, h, top = 0) { this.w = w; this.h = h; this.top = top; if (!this.from)
        this.now = this.wanted(null); }
    /** Travel to the new place instead of jumping: another view or another unit. */
    glide() { this.from = this.calm ? null : { ...this.now }; this.t = 0; this.heading = null; }
    /** Begin close by the unit and draw back: out of its eyes. */
    leave() { if (this.calm)
        return; this.now = { ...this.wanted(null) }; this.now.scale *= 2.6; this.glide(); }
    /** Jump: a new match. */
    cut() { this.from = null; this.moved = null; this.zoomed = 1; this.heading = null; this.last = null; this.now = this.whole(); }
    get mx() { return this.w / 2; }
    get my() { return this.top + (this.h - this.top) / 2; }
    whole() {
        const [W, H] = this.o.arena, p = this.o.pad * 2;
        return { cx: W / 2, cy: H / 2, scale: Math.max(0.1, Math.min((this.w - p) / W, (this.h - this.top - p) / H)), angle: 0 };
    }
    last = null;
    /** Pixels per metre without zooming by hand. */
    get base() { return this.view === 'global' ? this.whole().scale : Math.min(this.w, this.h - this.top) / this.o.metres; }
    wanted(u) {
        this.last = u ?? this.last;
        const at = this.last, scale = this.fit(this.base * this.zoomed);
        if (this.moved)
            return { ...this.moved, scale };
        if (this.view === 'global' || !at)
            return { ...this.whole(), scale };
        const turns = this.view === 'follow', h = this.heading ?? at.theta, ahead = turns ? (this.o.lead * (this.h - this.top)) / scale : 0;
        return { cx: at.x + Math.cos(h) * ahead, cy: at.y + Math.sin(h) * ahead, scale, angle: turns ? shortWay(UP - h) : 0 };
    }
    fit(scale) { return Math.min(this.o.most, Math.max(this.whole().scale * 0.96, scale)); }
    /** Once a picture: `u` is the followed unit where it is drawn now. */
    update(dt, u) {
        if (u)
            this.heading = this.heading === null ? u.theta : this.heading + shortWay(u.theta - this.heading) * (1 - Math.exp(-dt / TURN));
        const to = this.wanted(u);
        if (this.from) {
            this.t = Math.min(1, this.t + dt / GLIDE);
            const k = ease(this.t), a = this.from;
            this.now = { cx: a.cx + (to.cx - a.cx) * k, cy: a.cy + (to.cy - a.cy) * k, scale: a.scale * (to.scale / a.scale) ** k, angle: a.angle + shortWay(to.angle - a.angle) * k };
            if (this.t >= 1)
                this.from = null;
        }
        else
            this.now = to;
        return this.now;
    }
    get lens() { return this.now; }
    get scale() { return this.now.scale; }
    get angle() { return this.now.angle; }
    get gliding() { return this.from !== null; }
    /** Pixels at which the arena's corner (0, 0) lies, before the arena is turned around the middle of the picture. */
    get ox() { return this.mx - this.now.cx * this.now.scale; }
    get oy() { return this.my - this.now.cy * this.now.scale; }
    /** Turn a drawing around the middle of the picture. */
    turn(c) { if (this.now.angle) {
        c.translate(this.mx, this.my);
        c.rotate(this.now.angle);
        c.translate(-this.mx, -this.my);
    } }
    toScreen(x, y) {
        const l = this.now, dx = (x - l.cx) * l.scale, dy = (y - l.cy) * l.scale, c = Math.cos(l.angle), s = Math.sin(l.angle);
        return { x: this.mx + dx * c - dy * s, y: this.my + dx * s + dy * c };
    }
    toWorld(px, py) {
        const l = this.now, dx = (px - this.mx) / l.scale, dy = (py - this.my) / l.scale, c = Math.cos(l.angle), s = Math.sin(l.angle);
        return { x: l.cx + dx * c + dy * s, y: l.cy - dx * s + dy * c };
    }
    // ------------------------------------------------------------------ by hand
    /** It was moved away from what it follows. */
    get away() { return this.moved !== null; }
    back() { if (this.moved) {
        this.moved = null;
        if (this.view === 'global')
            this.zoomed = 1;
        this.glide();
    } }
    zoomBy(k) {
        this.zoomed = this.fit(this.base * this.zoomed * k) / this.base;
        if (!this.from)
            this.now = this.wanted(null);
    }
    /** Two fingers: moved by, and drawn apart around a point. Zooming alone stays with the unit. */
    look(dx, dy, zoom, px, py) {
        const at = this.toWorld(px, py);
        this.zoomBy(zoom);
        if (!this.moved && Math.hypot(dx, dy) <= 1.5 && this.view !== 'global')
            return;
        if (!this.moved && this.view === 'global' && this.zoomed <= 1.001)
            return; // the whole arena is there: nothing to look for
        this.from = null;
        const now = this.toWorld(px, py), l = this.now, c = Math.cos(l.angle), s = Math.sin(l.angle), mx = (dx * c + dy * s) / l.scale, my = (-dx * s + dy * c) / l.scale;
        const [W, H] = this.o.arena;
        this.moved = { cx: Math.min(W, Math.max(0, l.cx + at.x - now.x - mx)), cy: Math.min(H, Math.max(0, l.cy + at.y - now.y - my)), angle: l.angle };
        this.now = { ...l, ...this.moved };
    }
}
//# sourceMappingURL=flatCamera.js.map