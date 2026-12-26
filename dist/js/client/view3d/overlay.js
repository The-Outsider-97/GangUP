/** What is drawn over the 3D picture on the 2D stage: bars, squad numbers, orders, last-known marks, hit feedback, the aiming mark and the small map. It is flat and bright, so it can
 *  be read in the dark. It shows what the 2D view shows and asks the same `MatchView`; the effects are the 2D renderer's own list. */
import { SUPPLY, VISION, auraRings, deg } from '../../engine/constants.js';
import { COL, teamColor } from '../renderer.js';
import { drawPointer, edgePoint } from '../cameras.js';
import { OverlapMask } from '../sight.js';
import { AIM_HEIGHT, SHOT_HEIGHT } from './aim.js';
import { toScreen } from './pick.js';
import { toWorld3 } from './space.js';
export class Overlay {
    m;
    view;
    eye;
    w = 0;
    h = 0;
    c;
    fog = null;
    fogAt = -1e9;
    overlap;
    constructor(m, view) {
        this.m = m;
        this.view = view;
        this.overlap = view.shared ? new OverlapMask() : null;
        if (typeof document !== 'undefined')
            this.fog = document.createElement('canvas');
    }
    /** The small map's place on a stage of this size. */
    mapBox(w, h) {
        const W = Math.round(Math.min(300, Math.max(170, w * 0.19))), H = Math.round((W * this.m.arena.height) / this.m.arena.width);
        return { x0: w - W - 12, y0: h - H - 12, x1: w - 12, y1: h - 12 };
    }
    at(x, y, z = 0) { return toScreen(this.eye, this.w, this.h, x, y, z); }
    draw(c, w, h, eye, f, fx, ctl, focusId, box, order, label) {
        this.c = c;
        this.w = w;
        this.h = h;
        this.eye = eye;
        c.lineJoin = 'round';
        this.supply();
        this.aura();
        this.stale();
        this.orders(ctl);
        for (const e of fx)
            this.effect(e, focusId);
        this.units(f, ctl);
        if (eye.first)
            this.aim(f, order);
        if (box) {
            c.strokeStyle = '#ffe066';
            c.fillStyle = 'rgba(255,224,102,0.10)';
            c.lineWidth = 1;
            c.setLineDash([4, 3]);
            c.beginPath();
            c.rect(Math.min(box.x0, box.x1), Math.min(box.y0, box.y1), Math.abs(box.x1 - box.x0), Math.abs(box.y1 - box.y0));
            c.fill();
            c.stroke();
            c.setLineDash([]);
        }
        this.map(f, ctl, focusId, label);
    }
    /** While a soldier is followed: where the Main is, when it is not in the picture. */
    pointer(main) {
        const p = this.at(main.x, main.y, 0.6), box = this.mapBox(this.w, this.h);
        if (p && p.x > 20 && p.x < this.w - 20 && p.y > 20 && p.y < this.h - 20 && !(p.x > box.x0 && p.y > box.y0))
            return;
        const [ex, ey] = this.eye.eye, [tx, ty] = this.eye.target, l = Math.hypot(tx - ex, ty - ey) || 1, fx = (tx - ex) / l, fy = (ty - ey) / l, [mx, my] = toWorld3(main.x, main.y), dx = mx - ex, dy = my - ey;
        const q = edgePoint(this.w, this.h, dx * fy - dy * fx, -(dx * fx + dy * fy), { x: 40, top: 60, bottom: 40 }); // to the right of the look, and ahead of it
        if (q.x > box.x0 - 30 && q.y > box.y0 - 30)
            q.y = box.y0 - 40;
        drawPointer(this.c, q, teamColor(main.team), 'MAIN', main.hp / main.hpMax);
    }
    // ------------------------------------------------------------------ shapes on the ground
    /** A line through points of the ground; parts behind the eye are left out. */
    path(points, z = 0.03) {
        let open = false, any = false;
        this.c.beginPath();
        for (const [x, y] of points) {
            const p = this.at(x, y, z);
            if (!p) {
                open = false;
                continue;
            }
            if (open)
                this.c.lineTo(p.x, p.y);
            else
                this.c.moveTo(p.x, p.y);
            open = any = true;
        }
        return any;
    }
    ring(x, y, r, z = 0.03, a0 = 0, a1 = Math.PI * 2) {
        const n = Math.max(6, Math.ceil((28 * (a1 - a0)) / (Math.PI * 2)));
        return this.path(Array.from({ length: n + 1 }, (_, i) => { const a = a0 + ((a1 - a0) * i) / n; return [x + Math.cos(a) * r, y + Math.sin(a) * r]; }), z);
    }
    diamond(x, y, r) { return this.path([[x, y - r], [x + r, y], [x, y + r], [x - r, y], [x, y - r]]); }
    text(s, x, y, z, colour, font = 'bold 12px system-ui, sans-serif', lift = 0) {
        const p = this.at(x, y, z);
        if (p)
            this.words(s, p.x, p.y - lift, colour, font);
    }
    words(s, x, y, colour, font = 'bold 12px system-ui, sans-serif') {
        const c = this.c;
        c.font = font;
        c.textAlign = 'center';
        c.lineWidth = 3;
        c.strokeStyle = 'rgba(0,0,0,0.75)';
        c.strokeText(s, x, y);
        c.fillStyle = colour;
        c.fillText(s, x, y);
    }
    // ------------------------------------------------------------------ marks
    supply() {
        const p = this.m.arena.supply;
        if (!this.ring(p.x, p.y, SUPPLY.pickupRadius))
            return;
        this.c.strokeStyle = this.view.pickup ? 'rgba(126,224,255,0.85)' : 'rgba(86,124,146,0.45)';
        this.c.lineWidth = this.view.pickup ? 2 : 1;
        this.c.stroke();
    }
    /** How far the Main's presence reaches, as in 2D. */
    aura() {
        for (const t of this.view.followed) {
            const a = this.m.mainOf(t);
            if (a.alive && !this.eye.first)
                auraRings(this.m.rules).forEach((r, i) => { if (this.ring(a.x, a.y, r.radius)) {
                    this.c.strokeStyle = t === 0 ? `rgba(61,220,132,${0.34 - i * 0.14})` : `rgba(255,93,93,${0.34 - i * 0.14})`;
                    this.c.lineWidth = 1;
                    this.c.stroke();
                } });
        }
    }
    stale() {
        const c = this.c;
        for (const s of this.lastKnown()) {
            c.globalAlpha = s.k;
            c.setLineDash([4, 3]);
            c.strokeStyle = teamColor(s.team);
            c.lineWidth = 2;
            if (s.team === 0 ? this.ring(s.x, s.y, s.main ? 0.7 : 0.45) : this.diamond(s.x, s.y, s.main ? 0.85 : 0.55))
                c.stroke();
            c.setLineDash([]);
            this.text('?', s.x, s.y, 0.35, teamColor(s.team), 'bold 15px system-ui, sans-serif');
            c.globalAlpha = 1;
        }
    }
    /** Where enemies were last seen, by the same rule as in 2D: for three seconds, and not while they are in sight. */
    lastKnown() {
        const out = [];
        for (const t of this.view.followed)
            for (const lk of this.m.teams[t].lastKnown.values()) {
                const age = this.m.tick - lk.observedAt, a = this.m.actors.get(lk.id);
                if (this.view.sees(lk.id) || age > VISION.lastKnown || !a || !a.alive)
                    continue;
                out.push({ x: lk.x, y: lk.y, team: a.team, main: a.kind === 'main', k: 0.35 + 0.6 * (1 - age / VISION.lastKnown) });
            }
        return out;
    }
    orders(ctl) {
        const own = this.view.player, c = this.c;
        if (!ctl || !ctl.selectedSquad || own === null)
            return;
        const sq = this.m.teams[own].squads[ctl.selectedSquad - 1];
        if (sq.move.kind === 'Move') {
            c.strokeStyle = 'rgba(61,220,132,0.95)';
            c.lineWidth = 2;
            c.setLineDash([5, 4]);
            if (this.ring(sq.move.x, sq.move.y, 0.9))
                c.stroke();
            c.setLineDash([]);
            this.text(String(sq.slot), sq.move.x, sq.move.y, 0.05, COL.green, 'bold 14px system-ui, sans-serif', -5);
        }
        if (sq.rally) {
            c.strokeStyle = '#ffe066';
            c.lineWidth = 2;
            if (this.diamond(sq.rally.x, sq.rally.y, 0.6))
                c.stroke();
            const a = this.at(sq.rally.x, sq.rally.y), b = this.at(sq.rally.x, sq.rally.y, 1.3);
            if (a && b) {
                c.beginPath();
                c.moveTo(a.x, a.y);
                c.lineTo(b.x, b.y);
                c.lineTo(b.x + 12, b.y + 5);
                c.lineTo(b.x, b.y + 10);
                c.stroke();
            } // a small flag
        }
        const t = sq.target.kind === 'unit' ? this.m.actors.get(sq.target.id) : undefined;
        if (t && t.alive && this.m.teams[own].teamVisible.has(t.id) && this.ring(t.x, t.y, t.radius + 0.3)) {
            c.strokeStyle = '#ffe066';
            c.lineWidth = 2.5;
            c.stroke();
        }
    }
    units(f, ctl) {
        const c = this.c, sel = ctl?.selectedSquad ?? 0;
        const list = f.marks.map((k) => ({ k, p: this.at(k.x, k.y, k.height + 0.12) })).filter((v) => v.p && v.p.x > -60 && v.p.x < this.w + 60 && v.p.y > -40 && v.p.y < this.h + 40).sort((a, b) => a.p.ppm - b.p.ppm);
        for (const { k, p } of list) {
            if (!p)
                continue;
            const a = k.a, main = a.kind === 'main', mine = this.view.follows(a.team);
            if (mine && !main) {
                const squad = a.squadSlot !== 0 && a.squadSlot === sel, unit = !!ctl?.selection.has(a.id);
                if ((squad || unit) && this.ring(k.x, k.y, a.radius + 0.16)) {
                    c.strokeStyle = unit ? '#ffe066' : '#ffffff';
                    c.lineWidth = unit ? 2.5 : 1.5;
                    c.setLineDash(unit ? [] : [4, 3]);
                    c.stroke();
                    c.setLineDash([]);
                }
            }
            const bw = Math.min(main ? 74 : 44, Math.max(main ? 26 : 13, p.ppm * a.radius * 1.9)), bh = bw > 30 ? 4 : 3, x = p.x - bw / 2, y = p.y - bh - 3;
            c.fillStyle = 'rgba(0,0,0,0.65)';
            c.fillRect(x - 1, y - 1, bw + 2, bh + 4);
            const hp = Math.max(0, a.hp / a.hpMax);
            c.fillStyle = hp > 0.5 ? '#4ade80' : hp > 0.25 ? '#facc15' : '#f87171';
            c.fillRect(x, y, bw * hp, bh);
            if (a.shield > 0) {
                c.fillStyle = COL.shield;
                c.fillRect(x, y + bh, bw * (a.shield / a.shieldMax), 2);
            }
            c.fillStyle = teamColor(a.team); // the side by shape as well as by colour: a dot for Green, a diamond for Red
            c.beginPath();
            if (a.team === 0)
                c.arc(x - 6, y + 2, 2.8, 0, Math.PI * 2);
            else {
                c.moveTo(x - 6, y - 2);
                c.lineTo(x - 2, y + 2);
                c.lineTo(x - 6, y + 6);
                c.lineTo(x - 10, y + 2);
            }
            c.fill();
            if (main)
                this.words(this.view.mainLabel(a.team), p.x, y - 5, COL.text, 'bold 11px system-ui, sans-serif');
            else if (mine && a.squadSlot && bw > 15) {
                const lead = a.squadSlot === sel && a.id === this.m.teams[a.team].squads[sel - 1].leader;
                this.words(`${a.squadSlot}${lead ? '★' : ''}`, p.x, y - 4, a.squadSlot === sel ? '#ffffff' : teamColor(a.team), `bold ${bw > 30 ? 12 : 10}px system-ui, sans-serif`);
            }
        }
    }
    aim(f, order) {
        const c = this.c;
        if (f.aim) {
            const p = f.aim.point, s = toScreen(this.eye, this.w, this.h, p[0] + this.m.arena.width / 2, this.m.arena.height / 2 - p[1], p[2]);
            if (s) {
                c.strokeStyle = { enemy: '#ff6a5a', ally: COL.warn, cover: '#d8f3ff', none: '#d8f3ff' }[f.aim.at];
                c.lineWidth = 2;
                c.beginPath();
                for (const [a, b] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
                    c.moveTo(s.x + a * 5, s.y + b * 5);
                    c.lineTo(s.x + a * 14, s.y + b * 14);
                }
                c.stroke();
            }
        }
        if (order) {
            c.strokeStyle = '#ffe066';
            c.lineWidth = 1.5;
            c.beginPath();
            c.arc(this.w / 2, this.h / 2, 4, 0, Math.PI * 2);
            c.stroke();
        } // where a right click gives its order
    }
    // ------------------------------------------------------------------ hit feedback
    effect(f, focusId) {
        const c = this.c, k = (this.m.tick - f.born) / f.life, me = this.m.actors.get(focusId);
        const atMe = this.eye.first && !!me && 'x' in f && Math.hypot(f.x - me.x, f.y - me.y) < 2.4; // first person: what happens to oneself has no place in the picture
        c.globalAlpha = Math.max(0, 1 - k);
        switch (f.kind) {
            case 'tracer': {
                const mine = this.eye.first && !!me && Math.hypot(f.x0 - me.x, f.y0 - me.y) < 0.6, dx = f.x1 - f.x0, dy = f.y1 - f.y0, l = Math.hypot(dx, dy) || 1;
                const s = mine ? 0.75 : 0.35; // it begins at the muzzle
                const a = this.at(f.x0 + (dx / l) * s - (mine ? (dy / l) * 0.17 : 0), f.y0 + (dy / l) * s + (mine ? (dx / l) * 0.17 : 0), mine ? 0.62 : SHOT_HEIGHT + 0.08), b = this.at(f.x1, f.y1, SHOT_HEIGHT);
                if (!a || !b)
                    break;
                c.globalAlpha *= 0.55;
                c.strokeStyle = f.color;
                c.lineWidth = f.width;
                c.setLineDash(f.dashed ? [6, 6] : []);
                c.beginPath();
                c.moveTo(a.x, a.y);
                c.lineTo(b.x, b.y);
                c.stroke();
                c.setLineDash([]);
                break;
            }
            case 'ring':
                if (!atMe && this.ring(f.x, f.y, f.r + k * (f.grow ?? 0.8))) {
                    c.strokeStyle = f.color;
                    c.lineWidth = f.width;
                    c.stroke();
                }
                break;
            case 'arc':
                if (!atMe && this.ring(f.x, f.y, f.r + k * 0.4, 0.3, f.a0, f.a1)) {
                    c.strokeStyle = f.color;
                    c.lineWidth = f.width + 1;
                    c.stroke();
                }
                break;
            case 'text':
                if (atMe)
                    this.words(f.text, this.w / 2, this.h * 0.64 - k * 24, f.color, 'bold 17px system-ui, sans-serif');
                else
                    this.text(f.text, f.x, f.y + 1.2, 1.0, f.color, 'bold 13px system-ui, sans-serif', 10 + k * 22);
                break;
            case 'cross': {
                const p = this.at(f.x, f.y, AIM_HEIGHT.soldier);
                if (p) {
                    c.strokeStyle = f.color;
                    c.lineWidth = 2.5;
                    c.beginPath();
                    c.moveTo(p.x - 7, p.y - 7);
                    c.lineTo(p.x + 7, p.y + 7);
                    c.moveTo(p.x + 7, p.y - 7);
                    c.lineTo(p.x - 7, p.y + 7);
                    c.stroke();
                }
                break;
            }
            case 'spark': {
                const age = this.m.tick - f.born, z = Math.max(0.04, 0.4 + age * 0.03 - age * age * 0.0024);
                const p = this.at(f.x + f.vx * age, f.y + f.vy * age, z), q = this.at(f.x + f.vx * (age - f.len * 0.9), f.y + f.vy * (age - f.len * 0.9), z);
                if (p && q && !(atMe && age < 3)) {
                    c.strokeStyle = f.color;
                    c.lineWidth = Math.min(3, Math.max(1.5, p.ppm * 0.02));
                    c.beginPath();
                    c.moveTo(p.x, p.y);
                    c.lineTo(q.x, q.y);
                    c.stroke();
                }
                break;
            }
            case 'glow': { // the flash itself; the light it throws is the light map's
                const p = atMe ? null : this.at(f.x, f.y, SHOT_HEIGHT + 0.1), r = p ? Math.max(2, f.r * 0.3 * p.ppm) : 0;
                if (p) {
                    c.globalAlpha *= 0.7;
                    c.fillStyle = f.color;
                    c.beginPath();
                    c.arc(p.x, p.y, r, 0, Math.PI * 2);
                    c.fill();
                }
                break;
            }
            case 'zone':
                if (this.path([[f.x0, f.y0], [f.x1, f.y0], [f.x1, f.y1], [f.x0, f.y1], [f.x0, f.y0]])) {
                    c.strokeStyle = f.color;
                    c.lineWidth = 3;
                    c.stroke();
                }
                break;
            case 'sector': {
                const n = 14, p = [[f.x, f.y]];
                for (let i = 0; i <= n; i++) {
                    const a = f.theta - f.spread / 2 + (f.spread * i) / n;
                    p.push([f.x + Math.cos(a) * f.reach, f.y + Math.sin(a) * f.reach]);
                }
                if (this.eye.first && atMe)
                    p.shift();
                else
                    p.push(p[0]);
                if (this.path(p, 0.25)) {
                    c.globalAlpha *= 0.5;
                    if (this.eye.first && atMe) {
                        c.strokeStyle = f.color;
                        c.lineWidth = 6;
                        c.stroke();
                    }
                    else {
                        c.fillStyle = f.color;
                        c.fill();
                    }
                }
                break;
            }
        }
        c.globalAlpha = 1;
    }
    // ------------------------------------------------------------------ the small map
    map(f, ctl, focusId, label) {
        const c = this.c, b = this.mapBox(this.w, this.h), W = b.x1 - b.x0, H = b.y1 - b.y0, s = W / this.m.arena.width, X = (x) => b.x0 + x * s, Y = (y) => b.y0 + y * s;
        c.fillStyle = 'rgba(7,10,14,0.86)';
        c.fillRect(b.x0, b.y0, W, H);
        this.m.arena.zones.forEach((z, t) => { c.fillStyle = t === 0 ? 'rgba(61,220,132,0.13)' : 'rgba(255,93,93,0.13)'; c.fillRect(X(z.x0), Y(z.y0), (z.x1 - z.x0) * s, (z.y1 - z.y0) * s); });
        this.sight(f, W, H, s);
        if (this.fog)
            c.drawImage(this.fog, b.x0, b.y0, W, H);
        c.fillStyle = '#5b6879';
        for (const o of this.m.arena.obstacles)
            c.fillRect(X(o.x0), Y(o.y0), (o.x1 - o.x0) * s, (o.y1 - o.y0) * s);
        const p = this.m.arena.supply;
        const crate = this.view.pickup;
        c.strokeStyle = crate ? '#7ee0ff' : '#3b5566';
        c.lineWidth = 1;
        c.beginPath();
        c.arc(X(p.x), Y(p.y), 3, 0, Math.PI * 2);
        c.stroke();
        if (crate) {
            c.fillStyle = '#7ee0ff';
            c.fill();
        }
        const dot = (x, y, team, r, fill) => {
            c.beginPath();
            if (team === 0)
                c.arc(X(x), Y(y), r, 0, Math.PI * 2);
            else {
                const d = r * 1.3;
                c.moveTo(X(x), Y(y) - d);
                c.lineTo(X(x) + d, Y(y));
                c.lineTo(X(x), Y(y) + d);
                c.lineTo(X(x) - d, Y(y));
                c.closePath();
            }
            if (fill) {
                c.fillStyle = teamColor(team);
                c.fill();
            }
            else {
                c.strokeStyle = teamColor(team);
                c.lineWidth = 1;
                c.stroke();
            }
        };
        for (const k of this.lastKnown()) {
            c.globalAlpha = k.k;
            dot(k.x, k.y, k.team, k.main ? 3.5 : 2, false);
            c.globalAlpha = 1;
        }
        const own = this.view.player, sq = ctl && ctl.selectedSquad && own !== null ? this.m.teams[own].squads[ctl.selectedSquad - 1] : null;
        for (const k of f.marks)
            if (k.a.kind === 'soldier') {
                dot(k.x, k.y, k.a.team, 2, true);
                if ((sq && k.a.team === own && k.a.squadSlot === sq.slot) || ctl?.selection.has(k.a.id)) {
                    c.strokeStyle = '#ffffff';
                    c.lineWidth = 1;
                    c.beginPath();
                    c.arc(X(k.x), Y(k.y), 3.2, 0, Math.PI * 2);
                    c.stroke();
                }
            }
        if (sq?.move.kind === 'Move') {
            c.strokeStyle = COL.green;
            c.setLineDash([2, 2]);
            c.beginPath();
            c.arc(X(sq.move.x), Y(sq.move.y), 4.5, 0, Math.PI * 2);
            c.stroke();
            c.setLineDash([]);
        }
        if (sq?.rally) {
            c.strokeStyle = '#ffe066';
            c.strokeRect(X(sq.rally.x) - 2.5, Y(sq.rally.y) - 2.5, 5, 5);
        }
        for (const l of f.lamps) { // Mains last, with the direction they face
            const a = this.m.mainOf(l.team);
            if (!l.main || !this.view.sees(a.id))
                continue;
            c.fillStyle = a.id === focusId ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.14)';
            c.beginPath();
            c.moveTo(X(l.x), Y(l.y));
            c.arc(X(l.x), Y(l.y), 13, l.theta - deg(30), l.theta + deg(30));
            c.fill();
            dot(l.x, l.y, l.team, 4, true);
            c.strokeStyle = '#ffffff';
            c.lineWidth = 1;
            c.stroke();
        }
        c.strokeStyle = '#3a4654';
        c.lineWidth = 1;
        c.strokeRect(b.x0 + 0.5, b.y0 + 0.5, W - 1, H - 1);
        c.font = '10px system-ui, sans-serif';
        c.textAlign = 'right';
        c.fillStyle = '#8b98a7';
        c.fillText(label, b.x1, b.y0 - 5);
    }
    /** The ground the followed teams see, redrawn ten times a second. It holds no units. */
    sight(f, W, H, s) {
        const now = typeof performance === 'undefined' ? 0 : performance.now(), g = this.fog?.getContext('2d');
        if (!this.fog || !g || (now - this.fogAt < 100 && this.fog.width === W))
            return;
        this.fogAt = now;
        this.fog.width = W;
        this.fog.height = H;
        g.fillStyle = 'rgb(44,54,66)';
        if (this.view.neutral === 'all') {
            g.fillRect(0, 0, W, H);
            return;
        }
        if (this.overlap) {
            const lit = this.overlap.paint(W, H, s, 0, 0, this.m.arena.obstacles, [this.view.shown(0), this.view.shown(1)], 'rgb(44,54,66)');
            if (lit)
                g.drawImage(lit, 0, 0);
            return;
        }
        g.beginPath();
        for (const l of f.lamps)
            if (this.view.follows(l.team)) {
                g.moveTo(l.x * s, l.y * s);
                for (const p of l.outline)
                    g.lineTo(p.x * s, p.y * s);
                g.closePath();
            }
        g.fill();
    }
    /** Another team is followed. */
    clear() { this.fogAt = -1e9; }
}
//# sourceMappingURL=overlay.js.map