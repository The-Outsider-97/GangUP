import { nearestObstacle } from '../engine/geom.js';
export const LIGHT_LEVELS = ['full', 'reduced', 'off'];
export const LIGHT = {
    max: { full: 48, reduced: 16, off: 0 },
    speed: 3.6, // metres per tick (60 ticks = 1 s): 18 m in 5 ticks
    fade: 9, // ticks the light takes to die at the impact
    radius: 2.6, // metres lit around the moving light
    muzzle: 1.5,
    impact: 1.9,
    peak: 0.30, // opacity at the brightest: subtle on the lit floor, visible in the dark
    layerScale: 0.5, // the light layer is drawn at half resolution and enlarged: soft anyway, and a quarter of the pixels
    rays: 28,
    intoCover: 0.35, // metres of a cover's face that catch the light
};
export class ShotLights {
    pool = [];
    next = 0;
    level = 'full';
    add(s, tick) {
        const max = LIGHT.max[this.level];
        if (max === 0 || (!s.travel && !s.impact))
            return;
        const flight = s.travel ? Math.max(1, Math.round(Math.hypot(s.x1 - s.x0, s.y1 - s.y0) / LIGHT.speed)) : 0;
        const light = { ...s, born: tick, hit: tick + flight, end: tick + flight + LIGHT.fade, live: true };
        let slot = this.pool.findIndex((l) => !l.live || l.end <= tick);
        if (slot < 0 && this.pool.length < max)
            slot = this.pool.length;
        if (slot < 0 || slot >= max) {
            slot = this.next % max;
            this.next++;
        } // full: the oldest slot in turn gives way
        this.pool[slot] = light;
    }
    clear() { this.pool = []; this.next = 0; }
    get active() { return this.pool.filter((l) => l.live).length; }
    /** Everything that shines at this tick (the pool is swept on the way). */
    glows(tick) {
        const out = [];
        for (const l of this.pool) {
            if (!l.live)
                continue;
            if (tick >= l.end || tick < l.born) {
                l.live = false;
                continue;
            }
            const peak = LIGHT.peak * l.strength;
            if (l.travel) {
                const age = tick - l.born;
                if (age < 4)
                    out.push({ x: l.x0, y: l.y0, r: LIGHT.muzzle, a: peak * (1 - age / 4), tint: 0 });
                if (this.level === 'full' && tick < l.hit) {
                    const k = age / Math.max(1, l.hit - l.born);
                    out.push({ x: l.x0 + (l.x1 - l.x0) * k, y: l.y0 + (l.y1 - l.y0) * k, r: LIGHT.radius, a: peak * 0.75, tint: l.tint });
                }
            }
            if (tick >= l.hit) {
                const k = 1 - (tick - l.hit) / LIGHT.fade;
                if (l.impact)
                    out.push({ x: l.x1, y: l.y1, r: LIGHT.impact * (1.15 - 0.15 * k), a: peak * k * k * 1.25, tint: l.tint });
                else if (l.travel && this.level === 'full')
                    out.push({ x: l.x1, y: l.y1, r: LIGHT.radius, a: peak * 0.75 * k * k, tint: l.tint });
            }
        }
        return out;
    }
}
/** The outline a light at (x, y) reaches, or null when no cover is near and it is a full circle. Rays stop just inside the face of a cover, so the face is lit and
 *  what is behind it stays dark. */
export function litOutline(obstacles, x, y, r) {
    const near = obstacles.some((o) => Math.hypot(Math.max(o.x0 - x, 0, x - o.x1), Math.max(o.y0 - y, 0, y - o.y1)) < r);
    if (!near)
        return null;
    const out = [];
    for (let i = 0; i < LIGHT.rays; i++) {
        const a = (i / LIGHT.rays) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
        const t = nearestObstacle(obstacles, x, y, dx, dy, r);
        const d = t === null ? r : Math.min(r, t + LIGHT.intoCover);
        out.push({ x: x + dx * d, y: y + dy * d });
    }
    return out;
}
const TINTS = [[255, 214, 150], [130, 205, 255]];
/** Draws the glows into a half-resolution layer and adds that on top of the finished picture (fog included), so they also show in the dark. */
export class LightLayer {
    canvas = null;
    ctx = null;
    sprites = [];
    constructor() {
        if (typeof document === 'undefined')
            return;
        this.canvas = document.createElement('canvas');
        this.ctx = this.canvas.getContext('2d');
        for (const [r, g, b] of TINTS) {
            const s = document.createElement('canvas');
            s.width = s.height = 64;
            const c = s.getContext('2d');
            if (c) {
                const grad = c.createRadialGradient(32, 32, 0, 32, 32, 32);
                for (const [stop, alpha] of [[0, 1], [0.25, 0.62], [0.55, 0.22], [0.8, 0.06], [1, 0]])
                    grad.addColorStop(stop, `rgba(${r},${g},${b},${alpha})`);
                c.fillStyle = grad;
                c.fillRect(0, 0, 64, 64);
            }
            this.sprites.push(s);
        }
    }
    draw(target, glows, obstacles, cssW, cssH, scale, ox, oy, within = null, turn = () => { }) {
        const l = this.ctx, cv = this.canvas;
        if (!l || !cv || !glows.length)
            return;
        const q = LIGHT.layerScale, w = Math.ceil(cssW * q), h = Math.ceil(cssH * q);
        if (cv.width !== w || cv.height !== h) {
            cv.width = w;
            cv.height = h;
        }
        l.setTransform(1, 0, 0, 1, 0, 0);
        l.clearRect(0, 0, w, h);
        l.setTransform(q, 0, 0, q, 0, 0);
        turn(l);
        l.globalCompositeOperation = 'lighter';
        for (const g of glows) {
            const sx = ox + g.x * scale, sy = oy + g.y * scale, sr = g.r * scale;
            const outline = litOutline(obstacles, g.x, g.y, g.r);
            if (outline) {
                l.save();
                l.beginPath();
                outline.forEach((p, i) => (i ? l.lineTo(ox + p.x * scale, oy + p.y * scale) : l.moveTo(ox + p.x * scale, oy + p.y * scale)));
                l.closePath();
                l.clip();
            }
            l.globalAlpha = Math.max(0, Math.min(1, g.a));
            l.drawImage(this.sprites[g.tint], sx - sr, sy - sr, sr * 2, sr * 2);
            if (outline)
                l.restore();
        }
        l.globalAlpha = 1;
        if (within) {
            l.setTransform(q, 0, 0, q, 0, 0);
            l.globalCompositeOperation = 'destination-in';
            l.drawImage(within, 0, 0, Math.ceil(cssW), Math.ceil(cssH));
        }
        target.save();
        target.globalCompositeOperation = 'lighter';
        target.drawImage(cv, 0, 0, cssW, cssH);
        target.restore();
    }
}
//# sourceMappingURL=lighting.js.map