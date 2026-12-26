/** 3D on the phone, in every camera: the computer's 3D view (`view3d/`), fed with what this phone was sent. It is loaded only when somebody chooses it. The phone has no match, so a small stand-in
 *  with the units, walls and supply of the last message takes its place; what is not in the message is not there. */
import { ARENA, MAIN, SOLDIER, VISION } from '../../engine/constants.js';
import { drawPointer, edgePoint } from '../cameras.js';
import { ShotLights } from '../lighting.js';
import { SHOT_HEIGHT } from '../view3d/aim.js';
import { CAMERA, FollowCamera } from '../view3d/camera.js';
import { containerSizes } from '../view3d/covers.js';
import { FrameBuilder } from '../view3d/frame.js';
import { loadModels } from '../view3d/models.js';
import { pick, toScreen } from '../view3d/pick.js';
import { QUALITY } from '../view3d/quality.js';
import { Scene } from '../view3d/scene.js';
import { toWorld3 } from '../view3d/space.js';
const TEAM = ['#3ddc84', '#ff5d5d'], BLOCK = '#5cc8ff', GOLD = '#ffe066';
const LOOK = 0.012; // radians per pixel of two fingers
const NOWHERE = -1000; // the other side's zone is not known to a phone
/** Whether a phone keeps up. Every verdict comes from the middle of many pictures, so one slow one says nothing. */
export class Pace {
    count;
    /** milliseconds between pictures that still look smooth: thirty a second, with a little to spare */
    static most = 36;
    times = [];
    skip = 15;
    constructor(count = 60) {
        this.count = count;
    }
    again() { this.times = []; this.skip = 15; }
    /** The time of one picture; the middle of the last ones once there are enough, and then it begins anew. */
    add(ms) {
        if (ms > 1000) {
            this.again();
            return null;
        } // the page was away
        if (this.skip > 0) {
            this.skip--;
            return null;
        } // shaders and models are still on their way
        this.times.push(ms);
        // a phone that is hopelessly slow need not be endured for sixty pictures
        if (this.times.length < this.count && !(this.times.length >= 12 && this.times.reduce((a, b) => a + b, 0) > 2500))
            return null;
        const middle = this.times.sort((a, b) => a - b)[Math.floor(this.times.length / 2)];
        this.times = [];
        return middle;
    }
}
export class FirstPerson {
    scene;
    pack;
    camera = new FollowCamera();
    /** Told when this phone is too slow even for a coarser picture, with the pictures a second it managed. */
    onSlow = () => { };
    /** Milliseconds the last picture took this processor, for measuring. */
    cost = 0;
    pace = new Pace();
    units = new Map();
    lights = new ShotLights();
    world;
    builder;
    crate = null;
    /** Which way the stick sends the Main, as a heading; null while it is let go. */
    going = null;
    eye = null;
    frame = null;
    w = 1;
    h = 1;
    marks = [];
    side;
    static async open(canvas, side, zone, supply) {
        const pack = await loadModels();
        return new FirstPerson(new Scene(canvas, pack, 'phone'), pack, side, zone, supply);
    }
    constructor(scene, pack, side, zone, supply) {
        this.scene = scene;
        this.pack = pack;
        this.side = side;
        const zones = [NOWHERE, NOWHERE].map((v) => ({ x0: v, y0: v, x1: v, y1: v }));
        zones[side] = { x0: zone[0], y0: zone[1], x1: zone[2], y1: zone[3] };
        this.world = { tick: 0, live: [], arena: { width: ARENA.width, height: ARENA.height, obstacles: [], zones, supply: { x: supply[0], y: supply[1] } } };
        const self = this, eyes = { sees: () => true, shared: false, neutral: null, get pickup() { return self.crate; } }; // everything in the message is in sight
        this.builder = new FrameBuilder(this.world, eyes, pack, containerSizes(pack.models));
        this.builder.far = QUALITY.phone.far;
        this.camera.glances = true;
        this.camera.calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        scene.setArena(this.world.arena);
    }
    dispose() { this.scene.dispose(); }
    get lost() { return this.scene.lost; }
    addWalls(v) {
        const o = this.world.arena.obstacles;
        for (const [x0, y0, x1, y1] of v)
            if (!o.some((r) => r.x0 === x0 && r.y0 === y0))
                o.push({ x0, y0, x1, y1 });
        if (o.length > this.builder.covers.length) {
            this.builder.addCovers();
            this.scene.setArena(this.world.arena);
        }
    }
    /** The units as the engine's own type, as far as a picture needs them. A unit's number is the phone's own. */
    put(own, seen, s, dt) {
        const live = [], there = new Set();
        for (const [list, team] of [[own, this.side], [seen, 1 - this.side]])
            for (const u of list) {
                const [h, main, x, y, theta, hp, shield, sword] = u, base = main ? MAIN : SOLDIER;
                let a = this.units.get(h);
                if (!a)
                    this.units.set(h, (a = { id: h, team, kind: main ? 'main' : 'soldier', x, y, theta, speed: 0, radius: base.radius, hpMax: 100, shieldMax: 100, alive: true, reloadEnd: -1, lastSwordAttempt: -1e6, overloadEnd: -1 }));
                if (dt > 0)
                    a.speed += (((x - a.x) * Math.cos(theta) + (y - a.y) * Math.sin(theta)) / dt - a.speed) * (1 - Math.exp(-dt / 0.1)); // not in the message: for the reversing light
                a.x = x;
                a.y = y;
                a.theta = theta;
                a.hp = hp;
                a.shield = shield;
                a.mode = sword ? 'sword' : 'rifle';
                a.squadSlot = team === this.side ? u[8] : 0;
                live.push(a);
                there.add(h);
            }
        for (const h of this.units.keys())
            if (!there.has(h))
                this.units.delete(h);
        this.world.live = live;
        this.crate = s.g === 1 ? { x: this.world.arena.supply.x, y: this.world.arena.supply.y, spawnedAt: 0 } : null;
    }
    near(x, y, reach, team) {
        let best = null, bd = reach;
        for (const a of this.world.live) {
            const d = Math.hypot(a.x - x, a.y - y);
            if (d < bd && (team === undefined || a.team === team)) {
                bd = d;
                best = a;
            }
        }
        return best;
    }
    happen(v, now) {
        const t = Math.floor(this.world.tick);
        for (const e of v) {
            if (e[0] === 'shot') {
                this.lights.add({ x0: e[1], y0: e[2], x1: e[3], y1: e[4], tint: e[6] === 'shield' ? 1 : 0, strength: e[5] ? 1 : 0.6, travel: true, impact: e[6] !== 'miss' && e[6] !== 'ally' }, t);
                const a = this.near(e[1], e[2], 1.2);
                if (a)
                    this.builder.fired(a.id);
                this.marks.push({ v: e, at: now, life: 140 });
            }
            else if (e[0] === 'sword') {
                const a = this.near(e[1], e[2], 1.2);
                if (a)
                    a.lastSwordAttempt = t;
            }
            else if (e[0] === 'down') {
                const a = this.near(e[1], e[2], 1.5, e[3] ? this.side : 1 - this.side);
                if (a)
                    this.builder.fell(a);
            }
            else if (e[0] === 'hit')
                this.marks.push({ v: e, at: now, life: 600 });
        }
        if (this.marks.length > 120)
            this.marks.splice(0, this.marks.length - 120);
    }
    /** `c`: the flat canvas above, already cleared and in CSS pixels. `unit`: whose eyes. */
    draw(c, w, h, density, dt, now, v, unit, top) {
        const t0 = performance.now();
        this.w = w;
        this.h = h;
        this.world.tick = v.tick;
        this.put(v.own, v.seen, v.state, dt);
        const me = this.units.get(unit);
        if (!me)
            return;
        this.camera.size = me.radius / MAIN.radius;
        this.camera.update(dt, me.x, me.y, me.theta);
        const eye = this.camera.at(w / Math.max(1, h));
        this.scene.resize(w, h, density);
        const f = this.builder.build(dt, eye, me, this.lights.glows(Math.floor(v.tick)));
        this.scene.draw(f, eye);
        this.eye = eye;
        this.frame = f;
        this.over(c, v, me, now, top);
        this.cost = performance.now() - t0;
        const middle = this.camera.gliding ? null : this.pace.add(dt * 1000);
        if (middle !== null && middle > Pace.most) {
            if (this.scene.detail > 0.6) {
                this.scene.detail = 0.6;
                this.pace.again();
            }
            else
                this.onSlow(Math.round(1000 / middle));
        }
    }
    /** Come down from above to where this camera belongs. */
    arrive(u, view = 'first') {
        const c = this.camera;
        c.cut();
        c.mode = 'follow';
        c.tilt = 9;
        c.zoom = 16;
        for (let i = 0; i < 90; i++)
            c.update(0.05, u.x, u.y, u.theta);
        c.at(this.w / Math.max(1, this.h));
        c.tilt = CAMERA.tilt.start;
        c.zoom = CAMERA.zoom.start;
        c.go(view);
        this.pace.again();
    }
    /** Two fingers: the picture goes with them. Apart and together zooms, except over the whole arena and in first person. */
    look(dx, dy, zoom) {
        const c = this.camera, first = c.mode === 'first';
        c.turnBy(-dx * LOOK);
        c.tiltBy((first ? -dy : dy) * LOOK);
        if (!first && zoom > 0)
            c.zoom /= zoom;
    }
    /** Turned by hand, or looking up or down: there is something to centre. */
    get aside() { return this.camera.mode === 'first' ? this.camera.aside : Math.abs(this.camera.around) > 0.02; }
    /** Metres a finger may miss by: from far above a unit is only a few pixels wide. */
    get reach() {
        const e = this.eye;
        if (!e || e.first)
            return 0.6;
        const d = Math.hypot(...e.eye.map((v, i) => v - e.target[i])), away = this.camera.mode === 'global' ? d : this.camera.zoom;
        return Math.min(3, Math.max(0.6, (20 * 2 * Math.tan(e.fov / 2) * away) / this.h));
    }
    // ------------------------------------------------------------------ where the finger is
    toScreen(x, y, z = 0.25) { return this.eye && toScreen(this.eye, this.w, this.h, x, y, z); }
    toWorld(px, py) {
        return this.eye && this.frame && pick(this.eye, (px / this.w) * 2 - 1, 1 - (py / this.h) * 2, this.frame.marks.map((k) => ({ x: k.x, y: k.y, r: k.a.radius, height: k.height })), this.builder.covers.filter((k) => k.opacity > 0.9).map((k) => k.rect)); // what is seen through is no obstacle
    }
    // ------------------------------------------------------------------ what lies over the picture
    over(c, v, me, now, top) {
        const eye = this.eye, f = this.frame, s = v.state, at = (x, y, z = 0) => toScreen(eye, this.w, this.h, x, y, z);
        const word = (t, x, y, colour, px = 11) => { c.font = `700 ${px}px system-ui, sans-serif`; c.textAlign = 'center'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,.8)'; c.strokeText(t, x, y); c.fillStyle = colour; c.fillText(t, x, y); };
        const ring = (x, y, r, colour, dash = []) => {
            c.beginPath();
            let open = false;
            for (let i = 0; i <= 24; i++) {
                const a = (i / 24) * Math.PI * 2, p = at(x + Math.cos(a) * r, y + Math.sin(a) * r, 0.03);
                if (!p) {
                    open = false;
                    continue;
                }
                if (open)
                    c.lineTo(p.x, p.y);
                else
                    c.moveTo(p.x, p.y);
                open = true;
            }
            c.strokeStyle = colour;
            c.lineWidth = 2;
            c.setLineDash(dash);
            c.stroke();
            c.setLineDash([]);
        };
        for (const [x, y, , age] of s.l) {
            const p = at(x, y, 0.4);
            if (p) {
                c.globalAlpha = 0.25 + 0.6 * (1 - age / VISION.lastKnown);
                word('?', p.x, p.y, TEAM[1 - this.side], 15);
                c.globalAlpha = 1;
            }
        }
        const q = s.s ? s.q[s.s - 1] : 0, picked = new Set(s.p);
        if (q) {
            if (q.to)
                ring(q.to[0], q.to[1], 0.9, TEAM[this.side], [5, 4]);
            if (q.ra)
                ring(q.ra[0], q.ra[1], 0.6, GOLD);
            const mark = q.ta ?? q.fo, m = mark === undefined ? undefined : this.units.get(mark);
            if (m)
                ring(m.x, m.y, m.radius + 0.3, GOLD);
        }
        for (const k of f.marks) {
            const a = k.a, p = at(k.x, k.y, k.height + 0.12), mine = a.team === this.side;
            if (mine && (picked.has(a.id) || (s.s && a.squadSlot === s.s)))
                ring(k.x, k.y, a.radius + 0.16, picked.has(a.id) ? GOLD : '#fff', picked.has(a.id) ? [] : [4, 3]);
            if (!p || p.x < -40 || p.x > this.w + 40)
                continue;
            const bw = Math.min(48, Math.max(12, p.ppm * a.radius * 1.9)), hp = a.hp / a.hpMax;
            c.fillStyle = 'rgba(0,0,0,.65)';
            c.fillRect(p.x - bw / 2 - 1, p.y - 7, bw + 2, 5);
            c.fillStyle = hp > 0.5 ? '#4ade80' : hp > 0.25 ? '#facc15' : '#f87171';
            c.fillRect(p.x - bw / 2, p.y - 6, bw * hp, 3);
            c.fillStyle = TEAM[a.team];
            c.beginPath();
            if (a.team === 0)
                c.arc(p.x - bw / 2 - 6, p.y - 4, 2.6, 0, Math.PI * 2);
            else {
                const x = p.x - bw / 2 - 6, y = p.y - 4;
                c.moveTo(x, y - 4);
                c.lineTo(x + 4, y);
                c.lineTo(x, y + 4);
                c.lineTo(x - 4, y);
            }
            c.fill();
            if (a.kind === 'main')
                word(mine ? 'YOUR MAIN' : 'ENEMY MAIN', p.x, p.y - 11, '#e6edf3');
            else if (mine && a.squadSlot && bw > 14)
                word(String(a.squadSlot), p.x, p.y - 10, TEAM[a.team], 10);
        }
        this.marks = this.marks.filter((k) => now - k.at < k.life);
        for (const { v: e, at: t, life } of this.marks) {
            const k = (now - t) / life;
            c.globalAlpha = 1 - k;
            if (e[0] === 'shot') {
                const mine = eye.first && Math.hypot(e[1] - me.x, e[2] - me.y) < 0.8, a = at(e[1] + (e[3] - e[1]) * 0.05, e[2] + (e[4] - e[2]) * 0.05, mine ? 0.5 : SHOT_HEIGHT), b = at(e[3], e[4], SHOT_HEIGHT);
                if (a && b) {
                    c.strokeStyle = e[6] === 'shield' ? BLOCK : e[6] === 'body' ? '#fff' : '#9aa7b5';
                    c.lineWidth = e[5] ? 2 : 1;
                    c.beginPath();
                    c.moveTo(a.x, a.y);
                    c.lineTo(b.x, b.y);
                    c.stroke();
                }
            }
            else if (e[0] === 'hit') {
                const self = eye.first && Math.hypot(e[1] - me.x, e[2] - me.y) < 0.9, p = self ? { x: this.w / 2, y: this.h * 0.62 } : at(e[1], e[2], 1);
                if (p)
                    word(e[4] ? 'BLOCK' : e[5] ? `-${e[5]}` : '✕', p.x, p.y - k * 18, e[4] ? BLOCK : '#ff8080', self ? 15 : 12);
            }
        }
        c.globalAlpha = 1;
        if (f.aim && eye.first) { // where the rifle points: not the middle of the picture while one looks aside
            const p = f.aim.point, m = at(p[0] + ARENA.width / 2, ARENA.height / 2 - p[1], p[2]);
            if (m) {
                c.strokeStyle = { enemy: '#ff6a5a', ally: '#ffb020', cover: '#d8f3ff', none: '#d8f3ff' }[f.aim.at];
                c.lineWidth = 2;
                c.beginPath();
                for (const [x, y] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
                    c.moveTo(m.x + x * 5, m.y + y * 5);
                    c.lineTo(m.x + x * 14, m.y + y * 14);
                }
                c.stroke();
            }
        }
        const main = v.own.find((u) => u[1]);
        if (main && !eye.first) { // as on the map: gold is where the stick sends the Main, white is its front where the picture does not turn with it
            const arrow = (a, from, to, colour) => {
                const cos = Math.cos(a), sin = Math.sin(a), p = [[from, -0.09], [to - 0.5, -0.09], [to - 0.5, -0.3], [to, 0], [to - 0.5, 0.3], [to - 0.5, 0.09], [from, 0.09]].map(([l, side]) => at(main[2] + cos * l * big - sin * side * big, main[3] + sin * l * big + cos * side * big, 0.05));
                if (p.some((q) => !q))
                    return;
                c.beginPath();
                p.forEach((q, i) => { if (i)
                    c.lineTo(q.x, q.y);
                else
                    c.moveTo(q.x, q.y); });
                c.closePath();
                c.strokeStyle = 'rgba(0,0,0,.7)';
                c.fillStyle = colour;
                c.lineWidth = 2;
                c.stroke();
                c.fill();
            };
            const big = Math.max(1, 26 / (at(main[2], main[3])?.ppm ?? 26)); // from far above it would be too small to see
            if (this.going !== null)
                arrow(this.going, 0.9, 2.6, GOLD);
            if (this.camera.mode !== 'follow')
                arrow(main[4], 0.75, 1.6, '#fff');
        }
        if (main && main[0] !== me.id) {
            const p = at(main[2], main[3], 0.6);
            if (!p || p.x < 20 || p.x > this.w - 20 || p.y < top || p.y > this.h) {
                const [ex, ey] = eye.eye, l = Math.hypot(eye.target[0] - ex, eye.target[1] - ey) || 1, fx = (eye.target[0] - ex) / l, fy = (eye.target[1] - ey) / l, [mx, my] = toWorld3(main[2], main[3]), dx = mx - ex, dy = my - ey;
                drawPointer(c, edgePoint(this.w, this.h, dx * fy - dy * fx, -(dx * fx + dy * fy), { x: 190, top: top + 26, bottom: 66 }), TEAM[this.side], 'MAIN', main[5] / 100);
            }
        }
    }
}
//# sourceMappingURL=first.js.map