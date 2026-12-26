import { RIFLE, SHIELD, SUPPLY, SWORD, VISION, auraRings } from '../engine/constants.js';
import { nearestObstacle } from '../engine/geom.js';
import { drawPointer, edgePoint } from './cameras.js';
import { ImpactTracker, ScreenShake, lowHpVignette } from './effects.js';
import { FlatCamera } from './flatCamera.js';
import { LightLayer, ShotLights } from './lighting.js';
import { OverlapMask } from './sight.js';
/** Faction identity never relies on colour alone (15.4): Green = round outline, Red = diamond outline. */
export const COL = {
    green: '#3ddc84',
    red: '#ff5d5d',
    greenDark: '#145a37',
    redDark: '#6b1f1f',
    floor: '#14181d',
    grid: '#1b2128',
    cover: '#4a5666',
    coverEdge: '#98a8bd',
    text: '#e6edf3',
    shield: '#5cc8ff',
    warn: '#ffb020',
};
export const teamColor = (t) => (t === 0 ? COL.green : COL.red);
const teamDark = (t) => (t === 0 ? COL.greenDark : COL.redDark);
const MAX_FX = 600;
const SHIELD_ARC = Math.PI - Math.acos(SHIELD.arcDot); // to each side of straight behind
/** Deterministic little generator for particle spread (visual only; never the engine's RNG). */
function mulberry(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
export class Renderer {
    canvas;
    m;
    view;
    subject;
    ctx;
    fog = null;
    fogCtx = null;
    fx = [];
    /** hit / recoil nudges, camera tremor and screen-edge pulses: visual only */
    impact = new ImpactTracker();
    shake = new ScreenShake();
    /** light cast by shots: visual only, see lighting.ts */
    lights = new ShotLights();
    lightLayer = new LightLayer();
    frameNo = 0;
    burstSeq = 0;
    /** Where the picture is taken from; the whole arena until a player chooses otherwise. */
    camera;
    get scale() { return this.camera.scale; }
    get ox() { return this.camera.ox; }
    get oy() { return this.camera.oy; }
    cssW = 0;
    cssH = 0;
    dpr = 1;
    /** The selection box while it is drawn, in CSS pixels. */
    dragRect = null;
    fogEnabled = true;
    overlap;
    lit = null; // the shared screen: where the light may fall, painted once per picture
    constructor(canvas, m, view, subject = null) {
        this.canvas = canvas;
        this.m = m;
        this.view = view;
        this.subject = subject;
        this.camera = new FlatCamera({ arena: [m.arena.width, m.arena.height], metres: 34, lead: 0.16, pad: 14, most: 40 });
        this.camera.calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        this.ctx = canvas.getContext('2d');
        this.fog = typeof document !== 'undefined' ? document.createElement('canvas') : null;
        this.fogCtx = this.fog ? this.fog.getContext('2d') : null;
        this.overlap = view.shared ? new OverlapMask() : null;
        m.listeners.push((e) => { const known = view.event(e); if (known)
            this.onEvent(known); });
        view.onChange(() => this.forget());
        this.resize();
    }
    setFog(on) {
        this.fogEnabled = this.view.neutral ? this.view.shared : on; // on the shared screen of two players the view decides, not the menu
    }
    setLighting(level) {
        this.lights.level = level;
        this.lights.clear();
    }
    /** The running effects, for the 3D view: it draws the same ones, so what may be shown is decided once, in `onEvent`. */
    effects() {
        const t = this.m.tick;
        return (this.fx = this.fx.filter((f) => t - f.born <= f.life)).filter((f) => t >= f.born);
    }
    /** Begin a frame that the 3D view draws: the stage is cleared (the 3D picture lies behind it) and set to CSS pixels. */
    beginOverlay() {
        this.frameNo++;
        this.impact.beginFrame();
        this.shake.beginFrame();
        this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.ctx.clearRect(0, 0, this.cssW, this.cssH);
        return this.ctx;
    }
    /** The screen edges and the shade of a pause, on top of everything. */
    endOverlay(paused) {
        this.drawVignettes(this.ctx);
        if (paused) {
            this.ctx.fillStyle = 'rgba(0,0,0,0.45)';
            this.ctx.fillRect(0, 0, this.cssW, this.cssH);
        }
    }
    get density() { return this.dpr; }
    /** Another team is followed: whatever the previous view had put on the screen is not this one's to see. */
    forget() {
        this.fx = [];
        this.lights.clear();
        this.impact.clear();
        this.shake.clear();
    }
    // ------------------------------------------------------------------ geometry
    resize() {
        const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
        const rect = this.canvas.getBoundingClientRect();
        this.cssW = Math.max(320, rect.width || this.canvas.width);
        this.cssH = Math.max(200, rect.height || this.canvas.height);
        this.dpr = dpr;
        this.canvas.width = Math.round(this.cssW * dpr);
        this.canvas.height = Math.round(this.cssH * dpr);
        if (this.fog) {
            this.fog.width = this.canvas.width;
            this.fog.height = this.canvas.height;
        }
        this.camera.area(this.cssW, this.cssH);
    }
    /** Another camera; the shared screen of two players has only the whole arena. */
    look(v) { if (!this.view.neutral)
        this.camera.set(v); }
    toWorld(px, py) { return this.camera.toWorld(px, py); }
    /** The own soldiers inside a box on the screen. */
    inBox(b, team) {
        const lx = Math.min(b.x0, b.x1), hx = Math.max(b.x0, b.x1), ly = Math.min(b.y0, b.y1), hy = Math.max(b.y0, b.y1);
        return this.m.soldiers(team).filter((a) => { const p = this.camera.toScreen(a.x, a.y); return p.x >= lx && p.x <= hx && p.y >= ly && p.y <= hy; }).map((a) => a.id);
    }
    /** Set the canvas so that `sx`, `sy` land where the camera shows them. */
    aim(c, dx = 0, dy = 0) { c.setTransform(this.dpr, 0, 0, this.dpr, dx * this.dpr, dy * this.dpr); this.camera.turn(c); }
    /** Draw something upright beside a point, however the arena is turned. */
    upright(c, x, y, f) {
        c.save();
        c.translate(x, y);
        if (this.camera.angle)
            c.rotate(-this.camera.angle);
        f();
        c.restore();
    }
    word(c, s, x, y, down) { this.upright(c, x, y, () => c.fillText(s, 0, down)); }
    sx(x) { return this.ox + x * this.scale; }
    sy(y) { return this.oy + y * this.scale; }
    // ------------------------------------------------------------------ feedback effects (visibility-safe)
    seen(id) {
        return this.view.sees(id);
    }
    add(f) {
        this.fx.push(f);
        if (this.fx.length > MAX_FX)
            this.fx.splice(0, this.fx.length - MAX_FX);
    }
    /** A small spray of sparks: `dir` is the general direction (radians) and `spread` the cone width. */
    burst(x, y, n, color, dir, spread = Math.PI * 2, speed = 0.09, life = 14) {
        const rnd = mulberry((this.m.tick * 2654435761 + this.burstSeq++ * 40503) >>> 0);
        for (let i = 0; i < n; i++) {
            const a = (dir ?? 0) + (rnd() - 0.5) * (dir === null ? Math.PI * 2 : spread);
            const v = speed * (0.5 + rnd());
            this.add({ kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, color, born: this.m.tick, life: life + Math.floor(rnd() * 6), len: 2 + rnd() * 3 });
        }
    }
    isOwnMain(id) {
        return this.view.ownMainId === id;
    }
    /** Effects are only generated for things the player may know about; hidden-enemy fire never reveals its origin. */
    onEvent(e) {
        const t = this.m.tick;
        const A = (id) => this.m.actors.get(id);
        switch (e.type) {
            case 'shot': {
                const shooter = A(e.actor);
                if (!shooter)
                    return;
                const victim = e.victim !== undefined ? A(e.victim) : undefined;
                const shooterKnown = this.seen(e.actor);
                const victimMine = !!victim && this.view.follows(victim.team);
                const color = e.result === 'shield' ? COL.shield : e.result === 'body' ? '#ffffff' : e.result === 'ally' ? COL.warn : '#7d8a99';
                const aim = Math.atan2(e.y1 - e.y0, e.x1 - e.x0);
                if (shooterKnown) {
                    this.add({ kind: 'tracer', x0: e.x0, y0: e.y0, x1: e.x1, y1: e.y1, color, born: t, life: 8, width: shooter.kind === 'main' ? 2 : 1, dashed: e.result === 'miss' });
                    this.add({ kind: 'glow', x: e.x0 + Math.cos(aim) * 0.9, y: e.y0 + Math.sin(aim) * 0.9, r: shooter.kind === 'main' ? 0.9 : 0.6, color: '#fff2b0', born: t, life: 3 }); // muzzle flash
                    this.impact.recoil(shooter.id, e.x1 - e.x0, e.y1 - e.y0);
                }
                // Light: from the muzzle only when the shooter may be known, at the impact only when what was hit may be. A light that ends on something hidden
                // would give it away, so there it runs on to where the shot would have ended without it.
                const victimSeen = !!victim && this.seen(victim.id);
                let lx = e.x1, ly = e.y1;
                if (victim && !victimSeen) {
                    const dx = Math.cos(aim), dy = Math.sin(aim);
                    const t0 = nearestObstacle(this.m.arena.obstacles, e.x0, e.y0, dx, dy, RIFLE.range) ?? RIFLE.range;
                    lx = e.x0 + dx * t0;
                    ly = e.y0 + dy * t0;
                }
                this.lights.add({ x0: e.x0, y0: e.y0, x1: lx, y1: ly, tint: e.result === 'shield' && victimSeen ? 1 : 0, strength: shooterKnown && shooter.kind === 'main' ? 1 : 0.6,
                    travel: shooterKnown, impact: victim ? victimSeen && (shooterKnown || victimMine) : shooterKnown && e.result === 'cover' }, t);
                if (e.result === 'cover' && shooterKnown)
                    this.burst(e.x1, e.y1, 3, '#aab6c6', aim + Math.PI, Math.PI * 0.8, 0.07, 10);
                if (victim && (e.result === 'body' || e.result === 'shield') && (shooterKnown || victimMine)) {
                    const strength = e.result === 'shield' ? 0.45 : Math.max(0.5, Math.min(1, (e.dmg ?? 10) / 25));
                    this.impact.hit(victim.id, e.x1 - e.x0, e.y1 - e.y0, strength);
                    this.burst(e.x1, e.y1, e.result === 'shield' ? 4 : 6, e.result === 'shield' ? COL.shield : '#ff6b6b', aim + Math.PI, Math.PI * 0.9);
                    if (this.isOwnMain(victim.id))
                        this.shake.hurtMain(e.result === 'shield' ? 0.2 : (e.dmg ?? 10) / 25);
                }
                if (e.result === 'shield' && victim && (shooterKnown || victimMine)) {
                    this.add({ kind: 'arc', x: victim.x, y: victim.y, r: victim.radius + 0.5, a0: victim.theta + Math.PI - SHIELD_ARC, a1: victim.theta + Math.PI + SHIELD_ARC, color: COL.shield, born: t, life: 14, width: 3 });
                    this.add({ kind: 'text', x: victim.x, y: victim.y - 1.2, text: 'BLOCK', color: COL.shield, born: t, life: 24 });
                }
                else if (e.result === 'body' && victim && (shooterKnown || victimMine)) {
                    this.add({ kind: 'ring', x: e.x1, y: e.y1, r: 0.9, color: '#ff4d4d', born: t, life: 12, width: 2 });
                    if (victim.kind === 'main' || victimMine)
                        this.add({ kind: 'text', x: victim.x, y: victim.y - 1.2, text: `-${Math.round(e.dmg)}`, color: '#ff8080', born: t, life: 26 });
                }
                else if (e.result === 'ally' && shooterKnown) {
                    this.add({ kind: 'cross', x: e.x1, y: e.y1, color: COL.warn, born: t, life: 24 }); // friendly lane block
                }
                else if (e.result === 'miss' && shooterKnown && this.view.follows(shooter.team) && shooter.kind === 'main') {
                    this.add({ kind: 'text', x: shooter.x, y: shooter.y - 1.4, text: 'out of range', color: '#7d8a99', born: t, life: 22 });
                }
                break;
            }
            case 'sword': {
                const a = A(e.actor);
                if (!a || !this.seen(e.actor))
                    return;
                const thrust = e.kind === 'thrust';
                const spec = thrust ? SWORD.thrust : SWORD.swipe;
                this.add({ kind: 'sector', x: a.x, y: a.y, theta: a.theta, spread: spec.sector, reach: spec.reach, color: thrust ? '#ffd24d' : '#ffffff', born: t, life: 10 });
                this.impact.lunge(a.id, Math.cos(a.theta), Math.sin(a.theta));
                for (const id of (e.hits ?? [])) {
                    const v = A(id);
                    if (!v)
                        continue;
                    this.impact.hit(v.id, v.x - a.x, v.y - a.y, 1);
                    this.burst(v.x, v.y, 7, thrust ? '#ffd24d' : '#ffffff', Math.atan2(v.y - a.y, v.x - a.x), Math.PI * 0.9, 0.11);
                    if (this.isOwnMain(v.id))
                        this.shake.hurtMain(0.8);
                }
                break;
            }
            case 'overload': {
                const a = A(e.actor);
                if (a && this.seen(e.actor)) {
                    this.add({ kind: 'ring', x: a.x, y: a.y, r: 1.6, color: COL.warn, born: t, life: 40, width: 3 });
                    this.add({ kind: 'text', x: a.x, y: a.y - 1.6, text: 'OVERLOAD', color: COL.warn, born: t, life: 50 });
                }
                break;
            }
            case 'kill': {
                const v = A(e.victim);
                // only mark deaths the player could witness (own units, or enemies currently visible)
                if (v && this.seen(v.id)) {
                    this.add({ kind: 'ring', x: v.x, y: v.y, r: 1.4, color: teamColor(v.team), born: t, life: 18, width: 2 });
                    this.burst(v.x, v.y, v.kind === 'main' ? 28 : 11, teamColor(v.team), null, Math.PI * 2, v.kind === 'main' ? 0.16 : 0.1, v.kind === 'main' ? 26 : 16);
                    if (v.kind === 'main')
                        this.add({ kind: 'ring', x: v.x, y: v.y, r: 2.2, color: '#ffffff', born: t, life: 34, width: 3, grow: 2.4 });
                }
                break;
            }
            case 'streakStart': {
                const main = this.m.mainOf(e.team);
                if (this.seen(main.id)) {
                    this.add({ kind: 'ring', x: main.x, y: main.y, r: 3, color: '#ffe066', born: t, life: 50, width: 4 });
                    this.add({ kind: 'text', x: main.x, y: main.y - 2.2, text: 'STREAK!', color: '#ffe066', born: t, life: 70 });
                    this.add({ kind: 'ring', x: main.x, y: main.y, r: 1.5, color: '#fff3b0', born: t, life: 36, width: 2, grow: 3.2 });
                    this.burst(main.x, main.y, 22, '#ffe066', null, Math.PI * 2, 0.14, 24);
                }
                break;
            }
            case 'heal': {
                const a = A(e.actor);
                if (a && this.view.follows(a.team) && a.kind === 'main')
                    this.add({ kind: 'text', x: a.x, y: a.y - 1.2, text: `+${Math.round(e.amount)}`, color: COL.green, born: t, life: 26 });
                break;
            }
            case 'contact': {
                const a = A(e.a), b = A(e.b);
                if (a && b && (this.seen(a.id) || this.seen(b.id))) {
                    this.add({ kind: 'ring', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, r: 0.7, color: '#ffa94d', born: t, life: 10, width: 2 });
                    this.impact.hit(a.id, a.x - b.x, a.y - b.y, 0.55);
                    this.impact.hit(b.id, b.x - a.x, b.y - a.y, 0.55);
                    this.burst((a.x + b.x) / 2, (a.y + b.y) / 2, 4, '#ffa94d', null, Math.PI * 2, 0.07, 10);
                    if (this.isOwnMain(a.id) || this.isOwnMain(b.id))
                        this.shake.hurtMain(0.35);
                }
                break;
            }
            case 'pickupTaken': {
                const p = this.m.arena.supply;
                this.add({ kind: 'text', x: p.x, y: p.y - 1.5, text: 'SUPPLY', color: '#7ee0ff', born: t, life: 50 });
                this.burst(p.x, p.y, 16, '#7ee0ff', null, Math.PI * 2, 0.12, 22);
                break;
            }
            case 'pickupSpawn': {
                const p = this.m.arena.supply;
                this.add({ kind: 'ring', x: p.x, y: p.y, r: 0.8, color: '#7ee0ff', born: t, life: 40, width: 3, grow: 3.5 });
                this.add({ kind: 'ring', x: p.x, y: p.y, r: 0.4, color: '#ffffff', born: t + 6, life: 34, width: 2, grow: 2.6 });
                break;
            }
            case 'wave': {
                const z = this.m.arena.zones[e.team];
                if (this.view.follows(e.team))
                    this.add({ kind: 'zone', x0: z.x0, y0: z.y0, x1: z.x1, y1: z.y1, color: teamColor(e.team), born: t, life: 36 });
                else if (e.spawned > 0 && this.view.followed.some((f) => this.m.teams[f].teamVisible.size > 0))
                    this.add({ kind: 'zone', x0: z.x0, y0: z.y0, x1: z.x1, y1: z.y1, color: teamColor(e.team), born: t, life: 24 });
                break;
            }
            case 'reloaded': {
                const a = A(e.actor);
                if (a && a.kind === 'main' && this.view.follows(a.team)) {
                    this.add({ kind: 'ring', x: a.x, y: a.y, r: 1.2, color: '#9be7ff', born: t, life: 16, width: 2, grow: 1.2 });
                    this.add({ kind: 'text', x: a.x, y: a.y - 1.6, text: 'RELOADED', color: '#9be7ff', born: t, life: 30 });
                }
                break;
            }
            case 'spawn': {
                const a = A(e.actor);
                if (a && this.view.follows(a.team))
                    this.add({ kind: 'ring', x: a.x, y: a.y, r: 0.4, color: teamColor(a.team), born: t, life: 14, width: 1.5, grow: 1.0 });
                break;
            }
            default:
                break;
        }
    }
    /** UI-level feedback (e.g. an invalid squad target) drawn near the cursor or a point. */
    flashAt(x, y, text, color = '#ff8080') {
        this.add({ kind: 'text', x, y, text, color, born: this.m.tick, life: 50 });
    }
    // ------------------------------------------------------------------ frame
    draw(ctl, paused = false, dt = 0) {
        const c = this.ctx;
        const m = this.m;
        this.frameNo++;
        this.impact.beginFrame();
        this.shake.beginFrame();
        const sh = this.shake.offset(), unit = this.subject?.unit ?? null;
        this.camera.update(dt, unit);
        c.setTransform(this.dpr, 0, 0, this.dpr, sh.x * this.dpr, sh.y * this.dpr);
        c.clearRect(0, 0, this.cssW, this.cssH);
        c.fillStyle = '#0b0e12';
        c.fillRect(0, 0, this.cssW, this.cssH);
        this.aim(c, sh.x, sh.y);
        this.lit = this.overlap?.paint(Math.ceil(this.cssW), Math.ceil(this.cssH), this.scale, this.ox, this.oy, m.arena.obstacles, [this.view.shown(0), this.view.shown(1)]) ?? null;
        this.drawFloor(c);
        this.drawZones(c);
        this.drawSupply(c);
        this.drawCover(c);
        this.drawAura(c);
        this.drawStale(c);
        this.drawSelectionTargets(c, ctl);
        this.drawActors(c, ctl);
        this.drawEffects(c);
        if (this.fogEnabled)
            this.drawFog(c);
        c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.lightLayer.draw(c, this.lights.glows(m.tick), m.arena.obstacles, this.cssW, this.cssH, this.scale, this.ox, this.oy, this.lit, (l) => this.camera.turn(l)); // after the fog: a shot also lights the dark
        this.drawSelectionBox(c); // from here on in pixels of the screen, which does not shake
        this.drawPointer(c);
        this.drawVignettes(c);
        if (paused) {
            c.fillStyle = 'rgba(0,0,0,0.45)';
            c.fillRect(0, 0, this.cssW, this.cssH);
        }
    }
    drawFloor(c) {
        const a = this.m.arena;
        c.fillStyle = COL.floor;
        c.fillRect(this.sx(0), this.sy(0), a.width * this.scale, a.height * this.scale);
        c.strokeStyle = COL.grid;
        c.lineWidth = 1;
        c.beginPath();
        for (let x = 0; x <= a.width; x += 10) {
            c.moveTo(this.sx(x), this.sy(0));
            c.lineTo(this.sx(x), this.sy(a.height));
        }
        for (let y = 0; y <= a.height; y += 10) {
            c.moveTo(this.sx(0), this.sy(y));
            c.lineTo(this.sx(a.width), this.sy(y));
        }
        c.stroke();
        c.strokeStyle = '#2a323c';
        c.lineWidth = 2;
        c.strokeRect(this.sx(0), this.sy(0), a.width * this.scale, a.height * this.scale);
    }
    drawZones(c) {
        for (const t of [0, 1]) {
            const z = this.m.arena.zones[t];
            c.fillStyle = t === 0 ? 'rgba(61,220,132,0.07)' : 'rgba(255,93,93,0.07)';
            c.fillRect(this.sx(z.x0), this.sy(z.y0), (z.x1 - z.x0) * this.scale, (z.y1 - z.y0) * this.scale);
            c.setLineDash([6, 6]);
            c.strokeStyle = t === 0 ? 'rgba(61,220,132,0.35)' : 'rgba(255,93,93,0.35)';
            c.lineWidth = 1;
            c.strokeRect(this.sx(z.x0), this.sy(z.y0), (z.x1 - z.x0) * this.scale, (z.y1 - z.y0) * this.scale);
            c.setLineDash([]);
        }
    }
    drawSupply(c) {
        const p = this.m.arena.supply;
        c.strokeStyle = '#3b5566';
        c.lineWidth = 1;
        c.setLineDash([3, 4]);
        c.beginPath();
        c.arc(this.sx(p.x), this.sy(p.y), SUPPLY.pickupRadius * this.scale, 0, Math.PI * 2);
        c.stroke();
        c.setLineDash([]);
        if (this.view.pickup) {
            const pulse = 0.5 + 0.5 * Math.sin(this.m.tick / 8);
            c.fillStyle = `rgba(126,224,255,${0.35 + pulse * 0.4})`;
            c.beginPath();
            c.rect(this.sx(p.x) - 6, this.sy(p.y) - 6, 12, 12);
            c.fill();
            c.strokeStyle = '#7ee0ff';
            c.lineWidth = 2;
            c.strokeRect(this.sx(p.x) - 6, this.sy(p.y) - 6, 12, 12);
            c.fillStyle = '#7ee0ff';
            c.font = 'bold 10px system-ui, sans-serif';
            c.textAlign = 'center';
            this.word(c, '+', this.sx(p.x), this.sy(p.y), 3.5);
        }
    }
    drawCover(c) {
        for (const o of this.m.arena.obstacles) {
            c.fillStyle = COL.cover;
            c.fillRect(this.sx(o.x0), this.sy(o.y0), (o.x1 - o.x0) * this.scale, (o.y1 - o.y0) * this.scale);
            c.strokeStyle = COL.coverEdge;
            c.lineWidth = 1.5;
            c.strokeRect(this.sx(o.x0), this.sy(o.y0), (o.x1 - o.x0) * this.scale, (o.y1 - o.y0) * this.scale);
        }
    }
    /** How far the Main's presence reaches: its own team's business, so only for a followed team. */
    drawAura(c) {
        for (const t of this.view.followed) {
            const a = this.m.mainOf(t);
            if (!a.alive)
                continue;
            auraRings(this.m.rules).forEach((r, i) => {
                c.strokeStyle = t === 0 ? `rgba(61,220,132,${0.28 - i * 0.12})` : `rgba(255,93,93,${0.28 - i * 0.12})`;
                c.lineWidth = 1;
                c.beginPath();
                c.arc(this.sx(a.x), this.sy(a.y), r.radius * this.scale, 0, Math.PI * 2);
                c.stroke();
            });
        }
    }
    /** Last-known markers: clearly marked, frozen, at most 3 s old; never tracks the real position (15.3). */
    drawStale(c) {
        for (const f of this.view.followed)
            for (const lk of this.m.teams[f].lastKnown.values()) {
                if (this.seen(lk.id))
                    continue;
                const age = this.m.tick - lk.observedAt;
                if (age > VISION.lastKnown)
                    continue;
                const a = this.m.actors.get(lk.id);
                if (!a || !a.alive)
                    continue;
                const alpha = 1 - age / VISION.lastKnown;
                c.globalAlpha = 0.25 + alpha * 0.6;
                c.setLineDash([3, 3]);
                c.strokeStyle = teamColor(a.team);
                c.lineWidth = 1.5;
                this.shapePath(c, a.team, this.sx(lk.x), this.sy(lk.y), Math.max(5, (a.kind === 'main' ? 0.7 : 0.45) * this.scale));
                c.stroke();
                c.setLineDash([]);
                c.fillStyle = teamColor(a.team);
                c.font = 'bold 10px system-ui, sans-serif';
                c.textAlign = 'center';
                this.word(c, '?', this.sx(lk.x), this.sy(lk.y), 3.5);
                c.globalAlpha = 1;
            }
    }
    drawSelectionTargets(c, ctl) {
        const own = this.view.player;
        if (!ctl || !ctl.selectedSquad || own === null)
            return;
        const sq = this.m.teams[own].squads[ctl.selectedSquad - 1];
        const mv = sq.move;
        if (mv.kind === 'Move') {
            c.strokeStyle = 'rgba(61,220,132,0.8)';
            c.lineWidth = 1.5;
            c.setLineDash([4, 3]);
            c.beginPath();
            c.arc(this.sx(mv.x), this.sy(mv.y), 0.9 * this.scale, 0, Math.PI * 2);
            c.stroke();
            c.setLineDash([]);
            c.fillStyle = '#3ddc84';
            c.font = 'bold 11px system-ui, sans-serif';
            c.textAlign = 'center';
            this.word(c, String(sq.slot), this.sx(mv.x), this.sy(mv.y), 4);
        }
        if (sq.rally) {
            c.strokeStyle = 'rgba(255,224,102,0.8)';
            c.lineWidth = 1.5;
            c.beginPath();
            c.moveTo(this.sx(sq.rally.x), this.sy(sq.rally.y) - 7);
            c.lineTo(this.sx(sq.rally.x) + 7, this.sy(sq.rally.y));
            c.lineTo(this.sx(sq.rally.x), this.sy(sq.rally.y) + 7);
            c.lineTo(this.sx(sq.rally.x) - 7, this.sy(sq.rally.y));
            c.closePath();
            c.stroke();
        }
        if (sq.target.kind === 'unit') {
            const t = this.m.actors.get(sq.target.id);
            if (t && t.alive && this.m.teams[own].teamVisible.has(t.id)) {
                c.strokeStyle = '#ffe066';
                c.lineWidth = 2;
                c.beginPath();
                c.arc(this.sx(t.x), this.sy(t.y), Math.max(8, t.radius * this.scale + 5), 0, Math.PI * 2);
                c.stroke();
            }
        }
    }
    shapePath(c, team, x, y, r) {
        c.beginPath();
        if (team === 0)
            c.arc(x, y, r, 0, Math.PI * 2);
        else {
            c.moveTo(x, y - r * 1.2);
            c.lineTo(x + r * 1.2, y);
            c.lineTo(x, y + r * 1.2);
            c.lineTo(x - r * 1.2, y);
            c.closePath();
        }
    }
    /** Red screen edges: a quick pulse when the player's Main is hurt and a heartbeat below 20 / 10 HP. */
    drawVignettes(c) {
        const own = this.view.single;
        if (own === null)
            return; // both teams followed: nobody's Main is "yours"
        const main = this.m.mainOf(own);
        const alpha = Math.max(this.shake.hurtPulse() * 0.35, main.alive ? lowHpVignette(main.hp, this.frameNo) : 0);
        if (alpha <= 0.005)
            return;
        const w = this.cssW, h = this.cssH;
        c.fillStyle = '#ff1e1e';
        for (let i = 0; i < 5; i++) { // nested frames fading inwards
            const t = 10 + i * 12;
            c.globalAlpha = alpha * (1 - i / 5);
            c.fillRect(0, 0, w, t);
            c.fillRect(0, h - t, w, t);
            c.fillRect(0, 0, t, h);
            c.fillRect(w - t, 0, t, h);
        }
        c.globalAlpha = 1;
    }
    drawActors(c, ctl) {
        const list = [];
        for (const a of this.m.live) {
            if (!a.alive)
                continue;
            if (!this.seen(a.id))
                continue; // hidden enemies are never rendered
            list.push(a);
        }
        list.sort((p, q) => (p.kind === q.kind ? p.id - q.id : p.kind === 'main' ? 1 : -1)); // Mains on top
        const selSquad = ctl?.selectedSquad ?? 0;
        for (const a of list) {
            const nudge = this.impact.offset(a.id);
            const x = this.sx(a.x) + nudge.x, y = this.sy(a.y) + nudge.y;
            const isMain = a.kind === 'main';
            const r = Math.max(isMain ? 8 : 5, a.radius * this.scale);
            // rear shield arc (120° behind facing) — thickness shows remaining shield
            if (a.shield > 0) {
                c.strokeStyle = COL.shield;
                c.globalAlpha = 0.35 + 0.65 * (a.shield / a.shieldMax);
                c.lineWidth = isMain ? 3 : 2;
                c.beginPath();
                c.arc(x, y, r + 3, a.theta + Math.PI - SHIELD_ARC, a.theta + Math.PI + SHIELD_ARC);
                c.stroke();
                c.globalAlpha = 1;
            }
            // body
            this.shapePath(c, a.team, x, y, r);
            c.fillStyle = teamDark(a.team);
            c.fill();
            c.strokeStyle = teamColor(a.team);
            c.lineWidth = isMain ? 3 : 2;
            c.stroke();
            const flash = this.impact.flash(a.id);
            if (flash > 0) { // brief white flash of the body that was just hit
                this.shapePath(c, a.team, x, y, r);
                c.globalAlpha = 0.75 * flash;
                c.fillStyle = '#ffffff';
                c.fill();
                c.globalAlpha = 1;
            }
            if (isMain) {
                this.shapePath(c, a.team, x, y, r + 4);
                c.lineWidth = 1;
                c.stroke();
            }
            // facing line
            c.strokeStyle = '#ffffff';
            c.lineWidth = isMain ? 2 : 1.5;
            c.beginPath();
            c.moveTo(x, y);
            c.lineTo(x + Math.cos(a.theta) * (r + (isMain ? 7 : 4)), y + Math.sin(a.theta) * (r + (isMain ? 7 : 4)));
            c.stroke();
            if (isMain && a.mode === 'sword') {
                c.strokeStyle = '#ffd24d';
                c.lineWidth = 1.5;
                c.beginPath();
                c.arc(x, y, r + 7, a.theta - 0.5, a.theta + 0.5);
                c.stroke();
            }
            // squad glyph + selection rings for own units
            if (this.view.follows(a.team) && a.kind === 'soldier') {
                if (a.squadSlot) {
                    c.fillStyle = a.squadSlot === selSquad ? '#ffffff' : teamColor(a.team);
                    c.font = `bold ${a.squadSlot === selSquad ? 11 : 9}px system-ui, sans-serif`;
                    c.textAlign = 'center';
                    this.word(c, String(a.squadSlot), x, y, r + 10);
                }
                const squadSel = a.squadSlot !== 0 && a.squadSlot === selSquad;
                const unitSel = ctl?.selection.has(a.id);
                if (squadSel || unitSel) {
                    c.strokeStyle = unitSel ? '#ffe066' : '#ffffff';
                    c.lineWidth = 1.5;
                    c.setLineDash(unitSel ? [] : [2, 2]);
                    c.beginPath();
                    c.arc(x, y, r + 5, 0, Math.PI * 2);
                    c.stroke();
                    c.setLineDash([]);
                    if (squadSel && a.id === this.m.teams[a.team].squads[selSquad - 1].leader) {
                        c.fillStyle = '#ffe066';
                        this.upright(c, x, y, () => c.fillRect(-2, -r - 9, 4, 4)); // leader marker
                    }
                }
            }
            // health bar: own units always; enemies only while visible (exact HP only while currently visible)
            const bw = isMain ? 34 : 18;
            const bx = -bw / 2, by = -r - (isMain ? 14 : 9);
            this.upright(c, x, y, () => {
                c.fillStyle = 'rgba(0,0,0,0.6)';
                c.fillRect(bx - 1, by - 1, bw + 2, 5);
                const f = Math.max(0, a.hp / a.hpMax);
                c.fillStyle = f > 0.5 ? '#4ade80' : f > 0.25 ? '#facc15' : '#f87171';
                c.fillRect(bx, by, bw * f, 3);
                if (a.shield > 0) {
                    c.fillStyle = COL.shield;
                    c.fillRect(bx, by + 3, bw * (a.shield / a.shieldMax), 1.5);
                }
                if (isMain) {
                    c.fillStyle = COL.text;
                    c.font = 'bold 10px system-ui, sans-serif';
                    c.textAlign = 'center';
                    c.fillText(this.view.mainLabel(a.team), 0, r + 14);
                }
            });
        }
    }
    drawEffects(c) {
        const t = this.m.tick;
        this.fx = this.fx.filter((f) => t - f.born <= f.life);
        for (const f of this.fx) {
            if (t < f.born)
                continue; // scheduled for a few ticks from now
            const k = (t - f.born) / f.life;
            c.globalAlpha = Math.max(0, 1 - k);
            switch (f.kind) {
                case 'tracer':
                    c.strokeStyle = f.color;
                    c.lineWidth = f.width;
                    c.setLineDash(f.dashed ? [4, 4] : []);
                    c.beginPath();
                    c.moveTo(this.sx(f.x0), this.sy(f.y0));
                    c.lineTo(this.sx(f.x1), this.sy(f.y1));
                    c.stroke();
                    c.setLineDash([]);
                    break;
                case 'ring':
                    c.strokeStyle = f.color;
                    c.lineWidth = f.width;
                    c.beginPath();
                    c.arc(this.sx(f.x), this.sy(f.y), (f.r + k * (f.grow ?? 0.8)) * this.scale, 0, Math.PI * 2);
                    c.stroke();
                    break;
                case 'arc':
                    c.strokeStyle = f.color;
                    c.lineWidth = f.width;
                    c.beginPath();
                    c.arc(this.sx(f.x), this.sy(f.y), (f.r + k * 0.4) * this.scale, f.a0, f.a1);
                    c.stroke();
                    break;
                case 'text':
                    c.fillStyle = f.color;
                    c.font = 'bold 11px system-ui, sans-serif';
                    c.textAlign = 'center';
                    this.word(c, f.text, this.sx(f.x), this.sy(f.y), -k * 18);
                    break;
                case 'cross': {
                    const x = this.sx(f.x), y = this.sy(f.y);
                    c.strokeStyle = f.color;
                    c.lineWidth = 2;
                    c.beginPath();
                    c.moveTo(x - 5, y - 5);
                    c.lineTo(x + 5, y + 5);
                    c.moveTo(x + 5, y - 5);
                    c.lineTo(x - 5, y + 5);
                    c.stroke();
                    break;
                }
                case 'spark': {
                    const age = t - f.born;
                    const x = this.sx(f.x + f.vx * age), y = this.sy(f.y + f.vy * age);
                    c.strokeStyle = f.color;
                    c.lineWidth = 1.5;
                    c.beginPath();
                    c.moveTo(x, y);
                    c.lineTo(x - f.vx * this.scale * f.len * 0.9, y - f.vy * this.scale * f.len * 0.9);
                    c.stroke();
                    break;
                }
                case 'glow':
                    c.fillStyle = f.color;
                    c.beginPath();
                    c.arc(this.sx(f.x), this.sy(f.y), f.r * this.scale * (1 - k * 0.4), 0, Math.PI * 2);
                    c.fill();
                    break;
                case 'zone':
                    c.fillStyle = f.color;
                    c.globalAlpha = Math.max(0, 0.22 * (1 - k));
                    c.fillRect(this.sx(f.x0), this.sy(f.y0), (f.x1 - f.x0) * this.scale, (f.y1 - f.y0) * this.scale);
                    break;
                case 'sector':
                    c.fillStyle = f.color;
                    c.globalAlpha = Math.max(0, 0.45 * (1 - k));
                    c.beginPath();
                    c.moveTo(this.sx(f.x), this.sy(f.y));
                    c.arc(this.sx(f.x), this.sy(f.y), f.reach * this.scale, f.theta - f.spread / 2, f.theta + f.spread / 2);
                    c.closePath();
                    c.fill();
                    break;
            }
            c.globalAlpha = 1;
        }
    }
    /** Dark overlay with the followed team's (or both teams') real field of view cut out (range 24 m, 220°, blocked by cover). */
    drawFog(c) {
        if (!this.fog || !this.fogCtx)
            return;
        const f = this.fogCtx;
        f.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        f.globalCompositeOperation = 'source-over';
        f.clearRect(0, 0, this.cssW, this.cssH);
        this.aim(f);
        f.fillStyle = this.view.shared ? 'rgba(4,6,9,0.72)' : 'rgba(4,6,9,0.5)';
        f.fillRect(this.sx(0), this.sy(0), this.m.arena.width * this.scale, this.m.arena.height * this.scale);
        f.globalCompositeOperation = 'destination-out';
        f.fillStyle = 'rgba(0,0,0,1)';
        const obs = this.m.arena.obstacles;
        const rays = 40;
        if (this.lit)
            f.drawImage(this.lit, 0, 0, Math.ceil(this.cssW), Math.ceil(this.cssH));
        else
            for (const a of this.m.live) {
                if (!a.alive || !this.view.follows(a.team))
                    continue;
                f.beginPath();
                f.moveTo(this.sx(a.x), this.sy(a.y));
                const half = VISION.fov / 2;
                for (let i = 0; i <= rays; i++) {
                    const ang = a.theta - half + (VISION.fov * i) / rays;
                    const dx = Math.cos(ang), dy = Math.sin(ang);
                    const t = nearestObstacle(obs, a.x, a.y, dx, dy, VISION.range);
                    const d = t === null ? VISION.range : Math.min(t, VISION.range);
                    f.lineTo(this.sx(a.x + dx * d), this.sy(a.y + dy * d));
                }
                f.closePath();
                f.fill();
                // close-range awareness disc so units never sit in the dark
                f.beginPath();
                f.arc(this.sx(a.x), this.sy(a.y), 1.5 * this.scale, 0, Math.PI * 2);
                f.fill();
            }
        f.globalCompositeOperation = 'source-over';
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.drawImage(this.fog, 0, 0);
        c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
    /** While a soldier is followed: where the Main is, when it is not in the picture. */
    drawPointer(c) {
        const s = this.subject;
        if (!s?.soldier)
            return;
        const p = this.camera.toScreen(s.main.x, s.main.y);
        if (p.x > 14 && p.y > 14 && p.x < this.cssW - 14 && p.y < this.cssH - 14)
            return;
        drawPointer(c, edgePoint(this.cssW, this.cssH, p.x - this.cssW / 2, p.y - this.cssH / 2, { x: 40, top: 46, bottom: 36 }), teamColor(s.main.team), 'MAIN', s.main.hp / s.main.hpMax);
    }
    drawSelectionBox(c) {
        if (!this.dragRect)
            return;
        const r = this.dragRect;
        c.strokeStyle = '#ffe066';
        c.fillStyle = 'rgba(255,224,102,0.10)';
        c.lineWidth = 1;
        c.setLineDash([4, 3]);
        const x = Math.min(r.x0, r.x1), y = Math.min(r.y0, r.y1), w = Math.abs(r.x1 - r.x0), h = Math.abs(r.y1 - r.y0);
        c.fillRect(x, y, w, h);
        c.strokeRect(x, y, w, h);
        c.setLineDash([]);
    }
}
//# sourceMappingURL=renderer.js.map