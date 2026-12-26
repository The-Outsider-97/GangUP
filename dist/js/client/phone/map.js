/** The phone's map: the arena from above, as far as the player's team knows it. It is drawn only from what the host sent, and the lit ground is what the shown units can see past the
 *  walls that are known. */
import { AURA, MAIN, SHIELD as REAR, SOLDIER, SUPPLY, SWORD, VISION } from '../../engine/constants.js';
import { drawPointer, edgePoint } from '../cameras.js';
import { FlatCamera } from '../flatCamera.js';
import { lampOutline } from '../view3d/lightfield.js';
const TEAM = ['#3ddc84', '#ff5d5d'], DARK = ['#145a37', '#6b1f1f'], SHIELD = '#5cc8ff', GOLD = '#ffe066';
const LEFT = Math.PI * 2, ARC = Math.PI - Math.acos(REAR.arcDot);
const LIFE = { shot: 150, hit: 450, sword: 200, down: 500, bump: 200, overload: 900, reloaded: 0, heal: 0, wave: 0, streak: 0, supply: 0 };
export class PhoneMap {
    canvas;
    c;
    size = [100, 60];
    zone = [0, 0, 0, 0];
    supply = [50, 30];
    side = 0;
    /** what covers the map at the top, in pixels: the Main is held in the middle of the rest */
    top = 0;
    box = null;
    walls = [];
    effects = [];
    /** Which way the stick sends the Main, as a heading; null while it is let go. */
    going = null;
    camera = new FlatCamera({ arena: [100, 60], metres: 30, lead: 0.14, pad: 4, most: 44 });
    w = 1;
    h = 1;
    dpr = 1;
    outlines = new Map();
    hurt = -1e9;
    constructor(canvas, c = canvas.getContext('2d')) {
        this.canvas = canvas;
        this.c = c;
    }
    reset() { this.walls = []; this.effects = []; this.outlines.clear(); this.box = null; this.going = null; this.camera.cut(); }
    resize(w, h, dpr) {
        this.w = w;
        this.h = h;
        this.dpr = Math.min(2, dpr);
        this.canvas.width = Math.round(w * this.dpr);
        this.canvas.height = Math.round(h * this.dpr);
    }
    get density() { return this.dpr; }
    get size2d() { return [this.w, this.h]; }
    get context() { return this.c; }
    addWalls(v) { for (const [x0, y0, x1, y1] of v)
        if (!this.walls.some((o) => o.x0 === x0 && o.y0 === y0))
            this.walls.push({ x0, y0, x1, y1 }); }
    get known() { return this.walls.length; }
    happen(v, now) {
        for (const e of v) {
            if (LIFE[e[0]])
                this.effects.push({ v: e, at: now, life: LIFE[e[0]] });
            if (e[0] === 'hit' && e[3] && e[6])
                this.hurt = now;
        }
        if (this.effects.length > 300)
            this.effects.splice(0, this.effects.length - 300);
    }
    // ------------------------------------------------------------------ where the finger is
    /** The map was moved away from whom it follows: a button brings it back. */
    get away() { return this.camera.away; }
    look(dx, dy, zoom, px, py) { this.camera.look(dx, dy, zoom, px, py); }
    toWorld(px, py) { return this.camera.toWorld(px, py); }
    toScreen(x, y) { return this.camera.toScreen(x, y); }
    get scale() { return this.camera.scale; }
    // before the arena is turned: every drawing below is, by `camera.turn`
    X(x) { return this.camera.ox + x * this.scale; }
    Y(y) { return this.camera.oy + y * this.scale; }
    /** Metres a finger may miss by. */
    get reach() { return Math.min(3, 20 / this.scale); }
    // ------------------------------------------------------------------ the picture
    /** An empty flat canvas over the 3D picture. */
    clear() { const c = this.c; c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); c.clearRect(0, 0, this.w, this.h); c.lineJoin = 'round'; return c; }
    /** `with_`: the soldier the camera follows, by this phone's number; otherwise the Main. */
    draw(now, dt, own, seen, s, with_ = null) {
        const c = this.c, main = own.find((u) => u[1]), unit = own.find((u) => u[0] === with_) ?? main;
        this.camera.area(this.w, this.h, this.top);
        this.camera.update(dt, unit ? { x: unit[2], y: unit[3], theta: unit[4] } : null);
        const k = this.scale;
        c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        c.fillStyle = '#000';
        c.fillRect(0, 0, this.w, this.h);
        c.lineJoin = 'round';
        this.camera.turn(c);
        // the edge of the arena, and the walls seen so far: a faint outline
        c.strokeStyle = '#1c232b';
        c.lineWidth = 1;
        c.strokeRect(this.X(0), this.Y(0), this.size[0] * k, this.size[1] * k);
        // the ground the team sees now
        c.save();
        c.beginPath();
        for (const u of own) {
            const p = this.outline(u, now);
            c.moveTo(this.X(u[2]), this.Y(u[3]));
            for (const q of p)
                c.lineTo(this.X(q.x), this.Y(q.y));
            c.closePath();
            const r = 1.5 * k; // its nearest surroundings, also behind it
            c.moveTo(this.X(u[2]) + r, this.Y(u[3]));
            c.arc(this.X(u[2]), this.Y(u[3]), r, 0, LEFT);
        }
        c.clip('nonzero');
        c.fillStyle = '#1a2129';
        c.fillRect(this.X(0), this.Y(0), this.size[0] * k, this.size[1] * k);
        c.strokeStyle = '#232c36';
        c.beginPath();
        for (let x = 0; x <= this.size[0]; x += 5) {
            c.moveTo(this.X(x), this.Y(0));
            c.lineTo(this.X(x), this.Y(this.size[1]));
        }
        for (let y = 0; y <= this.size[1]; y += 5) {
            c.moveTo(this.X(0), this.Y(y));
            c.lineTo(this.X(this.size[0]), this.Y(y));
        }
        c.stroke();
        c.restore();
        const [zx0, zy0, zx1, zy1] = this.zone;
        c.setLineDash([5, 6]);
        c.strokeStyle = this.side ? 'rgba(255,93,93,.3)' : 'rgba(61,220,132,.3)';
        c.strokeRect(this.X(zx0), this.Y(zy0), (zx1 - zx0) * k, (zy1 - zy0) * k);
        c.setLineDash([]);
        for (const o of this.walls) {
            const near = own.some((u) => Math.hypot(Math.max(o.x0 - u[2], 0, u[2] - o.x1), Math.max(o.y0 - u[3], 0, u[3] - o.y1)) < VISION.range && this.touches(u, o));
            c.fillStyle = near ? '#4a5666' : '#0a0d11';
            c.fillRect(this.X(o.x0), this.Y(o.y0), (o.x1 - o.x0) * k, (o.y1 - o.y0) * k);
            c.strokeStyle = near ? '#98a8bd' : '#333d49';
            c.lineWidth = near ? 1.5 : 1;
            c.strokeRect(this.X(o.x0), this.Y(o.y0), (o.x1 - o.x0) * k, (o.y1 - o.y0) * k);
        }
        this.drawSupply(s, now);
        if (main)
            for (const r of AURA) {
                c.strokeStyle = this.side ? 'rgba(255,93,93,.22)' : 'rgba(61,220,132,.22)';
                c.lineWidth = 1;
                c.beginPath();
                c.arc(this.X(main[2]), this.Y(main[3]), r.radius * k, 0, LEFT);
                c.stroke();
            }
        for (const [x, y, big, age] of s.l)
            this.drawLast(x, y, !!big, age);
        this.drawOrders(s, own, seen);
        for (const u of seen)
            this.drawUnit(u, (1 - this.side), 0, false, false, false);
        const squad = s.s, lead = squad ? s.q[squad - 1] : 0, picked = new Set(s.p);
        for (const u of [...own].sort((a, b) => a[1] - b[1]))
            this.drawUnit(u, this.side, u[8], !!squad && u[8] === squad, picked.has(u[0]), lead !== 0 && lead.l === u[0]);
        this.effects = this.effects.filter((e) => now - e.at < e.life);
        for (const e of this.effects)
            this.drawEffect(e, (now - e.at) / e.life);
        c.globalAlpha = 1;
        if (main)
            this.drawWay(main);
        c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); // from here on in pixels of the screen
        if (main && unit !== main)
            this.drawPointer(main);
        this.drawBox();
        this.pain(now);
    }
    drawBox() {
        const c = this.c;
        if (this.box) {
            const b = this.box;
            c.strokeStyle = GOLD;
            c.fillStyle = 'rgba(255,224,102,.12)';
            c.lineWidth = 1.5;
            c.beginPath();
            c.rect(Math.min(b.x0, b.x1), Math.min(b.y0, b.y1), Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0));
            c.fill();
            c.stroke();
        }
    }
    /** Red edges when the own Main is hurt. */
    pain(now) {
        const c = this.c, pain = Math.max(0, 1 - (now - this.hurt) / 260) * 0.4;
        if (pain > 0) {
            c.fillStyle = `rgba(255,30,30,${pain})`;
            for (const [x, y, w, h] of [[0, 0, this.w, 14], [0, this.h - 14, this.w, 14], [0, 0, 14, this.h], [this.w - 14, 0, 14, this.h]])
                c.fillRect(x, y, w, h);
        }
    }
    /** Two arrows on the Main: white is its front, gold is where the stick sends it. In the pictures that do not turn its front may be anywhere. */
    drawWay(main) {
        const c = this.c, x = this.X(main[2]), y = this.Y(main[3]), r = Math.max(8, MAIN.radius * this.scale), still = this.camera.mode !== 'follow';
        const arrow = (a, from, to, head, colour) => {
            const cos = Math.cos(a), sin = Math.sin(a), at = (l, w) => [x + cos * l - sin * w, y + sin * l + cos * w];
            c.strokeStyle = 'rgba(0,0,0,.7)';
            c.fillStyle = colour;
            c.lineWidth = 2;
            c.beginPath();
            c.moveTo(...at(from, 2));
            c.lineTo(...at(to - head, 2));
            c.lineTo(...at(to - head, head * 0.7));
            c.lineTo(...at(to, 0));
            c.lineTo(...at(to - head, -head * 0.7));
            c.lineTo(...at(to - head, -2));
            c.lineTo(...at(from, -2));
            c.closePath();
            c.stroke();
            c.fill();
        };
        if (this.going !== null)
            arrow(this.going, r + 6, r + 54, 14, GOLD);
        if (still)
            arrow(main[4], r + 2, r + 26, 11, '#fff');
    }
    drawPointer(main) {
        const p = this.camera.toScreen(main[2], main[3]);
        if (p.x > 12 && p.x < this.w - 12 && p.y > this.top + 8 && p.y < this.h - 8)
            return;
        drawPointer(this.c, edgePoint(this.w, this.h, p.x - this.w / 2, p.y - (this.top + this.h) / 2, { x: 190, top: this.top + 26, bottom: 66 }), TEAM[this.side], 'MAIN', main[5] / 100);
    }
    /** Draw something upright beside a point, however the arena is turned. */
    upright(x, y, f) { const c = this.c; c.save(); c.translate(x, y); if (this.camera.angle)
        c.rotate(-this.camera.angle); f(); c.restore(); }
    /** What a unit sees, worked out again when it has moved, but for one unit no more than ten times a second: that is most of what a phone has to do for a picture. */
    outline(u, now) {
        const o = this.outlines.get(u[0]);
        if (o && o.walls === this.walls.length && ((o.x === u[2] && o.y === u[3] && o.a === u[4]) || now - o.t < (u[1] ? 0 : 90 + (u[0] % 5) * 8)))
            return o.p;
        const p = lampOutline(this.walls, u[2], u[3], u[4], VISION.range);
        this.outlines.set(u[0], { x: u[2], y: u[3], a: u[4], t: now, walls: this.walls.length, p });
        if (this.outlines.size > 160)
            this.outlines.clear();
        return p;
    }
    /** Whether a unit's sight ends on this wall. */
    touches(u, o) {
        const p = this.outlines.get(u[0])?.p;
        return !!p && p.some((q) => q.x >= o.x0 && q.x <= o.x1 && q.y >= o.y0 && q.y <= o.y1);
    }
    drawSupply(s, now) {
        const c = this.c, x = this.X(this.supply[0]), y = this.Y(this.supply[1]);
        c.strokeStyle = '#3b5566';
        c.lineWidth = 1;
        c.setLineDash([3, 4]);
        c.beginPath();
        c.arc(x, y, SUPPLY.pickupRadius * this.scale, 0, LEFT);
        c.stroke();
        c.setLineDash([]);
        if (s.g !== 1)
            return;
        c.fillStyle = `rgba(126,224,255,${0.45 + 0.3 * Math.sin(now / 160)})`;
        c.strokeStyle = '#7ee0ff';
        c.lineWidth = 2;
        c.beginPath();
        c.rect(x - 7, y - 7, 14, 14);
        c.fill();
        c.stroke();
    }
    shape(team, x, y, r) {
        const c = this.c;
        c.beginPath();
        if (team === 0)
            c.arc(x, y, r, 0, LEFT);
        else {
            const d = r * 1.2;
            c.moveTo(x, y - d);
            c.lineTo(x + d, y);
            c.lineTo(x, y + d);
            c.lineTo(x - d, y);
            c.closePath();
        }
    }
    drawLast(px, py, big, age) {
        const c = this.c, foe = (1 - this.side), x = this.X(px), y = this.Y(py);
        c.globalAlpha = 0.25 + 0.6 * (1 - age / VISION.lastKnown);
        c.setLineDash([3, 3]);
        c.strokeStyle = TEAM[foe];
        c.lineWidth = 1.5;
        this.shape(foe, x, y, Math.max(8, (big ? 0.7 : 0.45) * this.scale));
        c.stroke();
        c.setLineDash([]);
        this.word('?', x, y, TEAM[foe], 13, 5);
        c.globalAlpha = 1;
    }
    drawOrders(s, own, seen) {
        const c = this.c, q = s.s ? s.q[s.s - 1] : 0;
        if (!q)
            return;
        c.lineWidth = 2;
        if (q.to) {
            c.strokeStyle = TEAM[this.side];
            c.setLineDash([4, 3]);
            c.beginPath();
            c.arc(this.X(q.to[0]), this.Y(q.to[1]), Math.max(9, 0.9 * this.scale), 0, LEFT);
            c.stroke();
            c.setLineDash([]);
            this.word(String(s.s), this.X(q.to[0]), this.Y(q.to[1]), TEAM[this.side], 13, 5);
        }
        if (q.ra) {
            c.strokeStyle = GOLD;
            const x = this.X(q.ra[0]), y = this.Y(q.ra[1]);
            c.beginPath();
            c.moveTo(x, y - 9);
            c.lineTo(x + 9, y);
            c.lineTo(x, y + 9);
            c.lineTo(x - 9, y);
            c.closePath();
            c.stroke();
        }
        const mark = q.ta !== undefined ? seen.find((u) => u[0] === q.ta) : q.fo !== undefined ? own.find((u) => u[0] === q.fo) : undefined;
        if (mark) {
            c.strokeStyle = GOLD;
            c.beginPath();
            c.arc(this.X(mark[2]), this.Y(mark[3]), Math.max(13, this.scale), 0, LEFT);
            c.stroke();
        }
    }
    drawUnit(u, team, squad, inSquad, picked, leader) {
        const c = this.c, big = !!u[1], x = this.X(u[2]), y = this.Y(u[3]), a = u[4], r = Math.max(big ? 8 : 5, (big ? MAIN.radius : SOLDIER.radius) * this.scale);
        const seen = this.camera.toScreen(u[2], u[3]);
        if (seen.x < -30 || seen.y < -30 || seen.x > this.w + 30 || seen.y > this.h + 30)
            return;
        if (u[6] > 0) {
            c.strokeStyle = SHIELD;
            c.globalAlpha = 0.35 + 0.0065 * u[6];
            c.lineWidth = big ? 3 : 2;
            c.beginPath();
            c.arc(x, y, r + 3, a + Math.PI - ARC, a + Math.PI + ARC);
            c.stroke();
            c.globalAlpha = 1;
        }
        this.shape(team, x, y, r);
        c.fillStyle = DARK[team];
        c.fill();
        c.strokeStyle = TEAM[team];
        c.lineWidth = big ? 3 : 2;
        c.stroke();
        c.strokeStyle = '#fff';
        c.lineWidth = big ? 2.5 : 1.5;
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(x + Math.cos(a) * (r + (big ? 8 : 4)), y + Math.sin(a) * (r + (big ? 8 : 4)));
        c.stroke();
        if (big && u[7]) {
            c.strokeStyle = '#ffd24d';
            c.lineWidth = 2;
            c.beginPath();
            c.arc(x, y, r + 8, a - 0.5, a + 0.5);
            c.stroke();
        }
        if (inSquad || picked) {
            c.strokeStyle = picked ? GOLD : '#fff';
            c.lineWidth = 1.5;
            c.setLineDash(picked ? [] : [2, 2]);
            c.beginPath();
            c.arc(x, y, r + 6, 0, LEFT);
            c.stroke();
            c.setLineDash([]);
        }
        if (squad)
            this.word(leader ? `${squad}★` : String(squad), x, y, inSquad ? '#fff' : TEAM[team], inSquad ? 12 : 10, r + 12);
        const w = big ? 34 : 18, hp = u[5] / 100;
        this.upright(x, y, () => {
            c.fillStyle = 'rgba(0,0,0,.6)';
            c.fillRect(-w / 2 - 1, -r - 11, w + 2, 5);
            c.fillStyle = hp > 0.5 ? '#4ade80' : hp > 0.25 ? '#facc15' : '#f87171';
            c.fillRect(-w / 2, -r - 10, w * hp, 3);
        });
        if (big && team !== this.side)
            this.word('ENEMY MAIN', x, y, '#e6edf3', 10, r + 14);
    }
    drawEffect(e, k) {
        const c = this.c, v = e.v;
        c.globalAlpha = 1 - k;
        switch (v[0]) {
            case 'shot':
                c.strokeStyle = v[6] === 'body' ? '#fff' : v[6] === 'shield' ? SHIELD : v[6] === 'ally' ? '#ffb020' : '#7d8a99';
                c.lineWidth = v[5] ? 2 : 1;
                c.setLineDash(v[6] === 'miss' ? [4, 4] : []);
                c.beginPath();
                c.moveTo(this.X(v[1]), this.Y(v[2]));
                c.lineTo(this.X(v[3]), this.Y(v[4]));
                c.stroke();
                c.setLineDash([]);
                break;
            case 'hit': {
                const x = this.X(v[1]), y = this.Y(v[2]);
                c.strokeStyle = v[4] ? SHIELD : '#ff4d4d';
                c.lineWidth = 2;
                c.beginPath();
                c.arc(x, y, (0.7 + k * 0.6) * this.scale, 0, LEFT);
                c.stroke();
                if (v[4])
                    this.word('BLOCK', x, y, SHIELD, 11, -14 - k * 14);
                else if (v[5] && (v[6] || v[3]))
                    this.word(`-${v[5]}`, x, y, '#ff8080', 11, -14 - k * 14);
                break;
            }
            case 'sword': {
                const { reach, sector } = v[4] ? SWORD.thrust : SWORD.swipe, half = sector / 2;
                c.fillStyle = v[4] ? '#ffd24d' : '#fff';
                c.globalAlpha *= 0.45;
                c.beginPath();
                c.moveTo(this.X(v[1]), this.Y(v[2]));
                c.arc(this.X(v[1]), this.Y(v[2]), reach * this.scale, v[3] - half, v[3] + half);
                c.closePath();
                c.fill();
                break;
            }
            case 'down':
                c.strokeStyle = TEAM[v[3] ? this.side : 1 - this.side];
                c.lineWidth = 2.5;
                c.beginPath();
                c.arc(this.X(v[1]), this.Y(v[2]), (0.6 + k * (v[4] ? 3 : 1.4)) * this.scale, 0, LEFT);
                c.stroke();
                break;
            case 'bump':
                c.strokeStyle = '#ffa94d';
                c.lineWidth = 2;
                c.beginPath();
                c.arc(this.X(v[1]), this.Y(v[2]), 0.8 * this.scale, 0, LEFT);
                c.stroke();
                break;
            case 'overload':
                c.strokeStyle = '#ffb020';
                c.lineWidth = 3;
                c.beginPath();
                c.arc(this.X(v[1]), this.Y(v[2]), 1.6 * this.scale, 0, LEFT);
                c.stroke();
                break;
            default: break;
        }
    }
    word(s, x, y, colour, px, down) {
        const c = this.c;
        c.font = `700 ${px}px system-ui, sans-serif`;
        c.textAlign = 'center';
        c.lineWidth = 3;
        c.strokeStyle = 'rgba(0,0,0,.8)';
        this.upright(x, y, () => { c.strokeText(s, 0, down); c.fillStyle = colour; c.fillText(s, 0, down); });
    }
}
//# sourceMappingURL=map.js.map