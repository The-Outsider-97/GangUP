/** Everything one player's phone is told about the match, built field by field from what that player's team knows. This is the only way from the match to a phone: nothing is
 *  copied from the engine's objects as a whole, so a field that is not written here cannot get out.
 *
 *  Beyond "no hidden enemies" there are quieter ways to give something away, and each is closed here:
 *  - The engine numbers all units in one row; gaps would tell how many soldiers the enemy received. A phone gets numbers of its own, and an enemy a new one when it was forgotten.
 *  - The engine drops a last-seen mark when that enemy dies, seen or not. Here the mark stays for its three seconds.
 *  - A shot ends at what it hit. When that was not in sight, it is shown as if nothing had been there (`clipShot`).
 *  - A hit by somebody unseen says where it hurt, not where it came from.
 *  - Walls are sent when they are first seen, not with the map.
 *  - The enemy's streak, Last Stand, waves, stance and number of soldiers are not sent, and neither is who took an unseen supply. */
import { ARENA, VISION } from '../../engine/constants.js';
import { buildHudModel } from '../hudModel.js';
import { clipShot, inSight } from '../sight.js';
import { ACTIVITIES, DOCTRINES, FORMATIONS } from './protocol.js';
const cm = (v) => Math.round(v * 100) / 100;
const tenth = (v) => Math.round(v * 10) / 10;
const percent = (v, max) => (max > 0 ? Math.max(0, Math.min(100, Math.ceil((100 * v) / max))) : 0);
const bit = (v) => (v ? 1 : 0);
const rect = (r) => [r.x0, r.y0, r.x1, r.y1];
export class Feed {
    m;
    team;
    handles = new Map();
    ids = new Map();
    next = 1;
    memory = new Map();
    happened = [];
    seenWalls = [];
    unseen;
    newWalls = [];
    constructor(m, team) {
        this.m = m;
        this.team = team;
        this.unseen = m.arena.obstacles.map((r) => ({ r, edge: edgeOf(r) }));
        m.listeners.push((e) => this.onEvent(e));
        this.look(true);
    }
    // ------------------------------------------------------------------ who may be named
    visible(id) { return this.m.teams[this.team].teamVisible.has(id); }
    knows(id) { const a = this.m.actors.get(id); return !!a && (a.team === this.team || this.visible(id)); }
    get own() { return this.m.live.filter((a) => a.alive && a.team === this.team); }
    lit = (x, y) => inSight(this.m.arena.obstacles, this.own, x, y);
    handle(id) {
        let h = this.handles.get(id);
        if (h === undefined) {
            h = this.next++;
            this.handles.set(id, h);
            this.ids.set(h, id);
        }
        return h;
    }
    forget(id) { const h = this.handles.get(id); if (h !== undefined) {
        this.handles.delete(id);
        this.ids.delete(h);
    } this.memory.delete(id); }
    /** The unit a phone means, or -1: also for one that is not in sight any more. */
    unit(h) {
        const id = this.ids.get(h);
        return id !== undefined && this.m.actors.get(id)?.alive && this.knows(id) ? id : -1;
    }
    // ------------------------------------------------------------------ messages
    begin(match, controls) {
        const s = this.m.arena.supply;
        this.newWalls = [];
        this.happened = [];
        return [
            { t: 'begin', match, side: this.team, size: [ARENA.width, ARENA.height], zone: rect(this.m.arena.zones[this.team]), supply: [s.x, s.y], controls: { ...controls } },
            { t: 'walls', v: this.seenWalls.map(rect) },
        ];
    }
    /** After every tick. What it returns must arrive. */
    tick() {
        const m = this.m, out = [];
        for (const id of m.teams[this.team].teamVisible) {
            const a = m.actors.get(id), k = m.teams[this.team].lastKnown.get(id);
            if (a?.alive)
                this.memory.set(id, { x: k?.x ?? a.x, y: k?.y ?? a.y, main: bit(a.kind === 'main'), at: k?.observedAt ?? m.tick });
        }
        for (const [id, k] of this.memory)
            if (!this.visible(id) && m.tick - k.at > VISION.lastKnown)
                this.forget(id);
        this.look(false);
        if (this.newWalls.length) {
            out.push({ t: 'walls', v: this.newWalls.map(rect) });
            this.newWalls = [];
        }
        if (this.happened.length) {
            out.push({ t: 'events', v: this.happened });
            this.happened = [];
        }
        return out;
    }
    state(ctl, applied) {
        const m = this.m, ts = m.teams[this.team], h = buildHudModel(m, this.team), me = h.main, supply = m.arena.supply;
        const u = [], e = [], l = [];
        for (const a of m.live) {
            if (!a.alive)
                continue;
            if (a.team === this.team)
                u.push([this.handle(a.id), bit(a.kind === 'main'), cm(a.x), cm(a.y), cm(a.theta), percent(a.hp, a.hpMax), percent(a.shield, a.shieldMax), bit(a.mode === 'sword'), a.squadSlot]);
            else if (this.visible(a.id))
                e.push([this.handle(a.id), bit(a.kind === 'main'), cm(a.x), cm(a.y), cm(a.theta), percent(a.hp, a.hpMax), percent(a.shield, a.shieldMax), bit(a.mode === 'sword')]);
        }
        e.sort((p, q) => p[0] - q[0]); // the engine's order is that of its numbers
        for (const [id, k] of this.memory)
            if (!this.visible(id) && m.tick - k.at <= VISION.lastKnown)
                l.push([cm(k.x), cm(k.y), k.main, m.tick - k.at]);
        const main = {
            hp: Math.max(0, tenth(me.hp)), hpMax: me.hpMax, shield: tenth(me.shield), shieldMax: me.shieldMax, sword: bit(me.mode === 'sword'), mag: me.mag, reserve: me.reserve, reloading: bit(me.reloading),
            strain: Math.round(me.strain), overload: tenth(me.overloadLeft), offensive: bit(h.stance === 'offensive'), soldiers: h.soldiers, wave: tenth(h.nextWave), waveBase: h.nextWaveOwn,
            kills: h.streak.kills, streak: h.streak.active ? 1 : h.streak.cooldownLeft > 0 ? 2 : 0, streakLeft: tenth(h.streak.active ? h.streak.activeLeft : h.streak.cooldownLeft || h.streak.windowLeft), lastStand: h.lastStand.own === null ? -1 : tenth(h.lastStand.own),
            run: bit(me.sprint.running), breath: tenth(me.sprint.left), rest: tenth(me.sprint.rest),
        };
        const q = ts.squads.map((sq, i) => {
            const c = h.squads[i];
            if (!c.size)
                return 0;
            const s = { n: c.size, hp: c.hpPct, d: DOCTRINES.indexOf(sq.doctrine), f: FORMATIONS.indexOf(sq.formation), a: ACTIVITIES.indexOf(c.activity), b: bit(c.blocked), l: sq.leader >= 0 ? this.handle(sq.leader) : -1 };
            if (sq.move.kind === 'Move')
                s.to = [cm(sq.move.x), cm(sq.move.y)];
            else if (sq.move.kind === 'Hold')
                s.ho = 1;
            else if (sq.move.kind === 'Follow' && m.actors.get(sq.move.followId)?.team === this.team)
                s.fo = this.handle(sq.move.followId);
            if (sq.rally)
                s.ra = [cm(sq.rally.x), cm(sq.rally.y)];
            if (sq.target.kind === 'unit' && m.actors.get(sq.target.id)?.alive && this.visible(sq.target.id))
                s.ta = this.handle(sq.target.id);
            return s;
        });
        const selected = [...ctl.selection].filter((id) => { const a = m.actors.get(id); return !!a && a.alive && a.team === this.team; }).map((id) => this.handle(id));
        return { t: 's', k: m.tick, c: applied, m: main, u, e, l, q, s: ctl.selectedSquad, p: selected, w: ctl.targetMode === 'follow' ? 1 : ctl.targetMode === 'leader' ? 2 : 0, g: this.lit(supply.x, supply.y) ? bit(!!m.pickup) : -1, h: [ctl.drive.push, Math.round(ctl.drive.reference * 1000) / 1000] };
    }
    /** The result, told from this player's side. The match is over, but the other side's numbers are for the big screen. */
    end() {
        const m = this.m, r = m.result, main = m.mainOf(this.team);
        return {
            t: 'end', result: r.winner === null ? 'draw' : r.winner === this.team ? 'win' : 'lose', reason: r.reason, seconds: Math.floor(r.tick / 60),
            stats: [['Main health', Math.max(0, Math.ceil(main.hp))], ['Soldiers alive', m.soldiers(this.team).length], ['Soldiers received', m.teams[this.team].soldiersSpawned], ['Kills of your Main', main.stats.kills], ['Kill streaks', m.teams[this.team].streak.activations]],
        };
    }
    // ------------------------------------------------------------------ walls
    /** Walls come into sight: a tenth of a second's worth of units looks each tick, as in the engine. */
    look(all) {
        if (!this.unseen.length)
            return;
        const n = VISION.perceptionInterval, units = this.own.filter((a) => all || a.id % n === this.m.tick % n);
        if (!units.length)
            return;
        this.unseen = this.unseen.filter(({ r, edge }) => {
            const near = units.filter((a) => Math.hypot(Math.max(r.x0 - a.x, 0, a.x - r.x1), Math.max(r.y0 - a.y, 0, a.y - r.y1)) < VISION.range);
            if (!near.length || !edge.some((p) => inSight(this.m.arena.obstacles, near, p.x, p.y)))
                return true;
            this.seenWalls.push(r);
            this.newWalls.push(r);
            return false;
        });
    }
    // ------------------------------------------------------------------ what happens
    onEvent(e) {
        const A = (id) => this.m.actors.get(id), out = this.happened, mine = (a) => bit(a.team === this.team);
        if (out.length > 400)
            out.splice(0, 200); // nobody is reading (the player is away)
        switch (e.type) {
            case 'shot': {
                const s = A(e.actor), v = e.victim === undefined ? undefined : A(e.victim);
                if (!s)
                    return;
                const hit = !!v && this.knows(v.id);
                if (this.knows(s.id)) {
                    const shown = hit ? e : clipShot(this.m, e, this.lit);
                    out.push(['shot', cm(shown.x0), cm(shown.y0), cm(shown.x1), cm(shown.y1), bit(s.kind === 'main'), shown.result]);
                }
                if (v && hit && (e.result === 'body' || e.result === 'shield') && (mine(v) || this.knows(s.id)))
                    out.push(['hit', cm(v.x), cm(v.y), mine(v), bit(e.result === 'shield'), Math.round(e.dmg ?? 0), bit(v.kind === 'main')]);
                break;
            }
            case 'sword': {
                const a = A(e.actor);
                if (!a)
                    return;
                const known = this.knows(a.id);
                if (known)
                    out.push(['sword', cm(a.x), cm(a.y), cm(a.theta), bit(e.kind === 'thrust')]);
                for (const id of (e.hits ?? [])) {
                    const v = A(id);
                    if (v && (mine(v) || (known && this.knows(id))))
                        out.push(['hit', cm(v.x), cm(v.y), mine(v), 0, 0, bit(v.kind === 'main')]);
                }
                break;
            }
            case 'contact':
                for (const id of [e.a, e.b]) {
                    const a = A(id);
                    if (a && mine(a)) {
                        out.push(['bump', cm(a.x), cm(a.y)]);
                        break;
                    }
                }
                break;
            case 'kill': {
                const v = A(e.victim);
                if (!v || !this.knows(v.id))
                    return;
                out.push(['down', cm(v.x), cm(v.y), mine(v), bit(v.kind === 'main')]);
                this.forget(v.id);
                break;
            }
            case 'overload': {
                const a = A(e.actor);
                if (a && this.knows(a.id))
                    out.push(['overload', cm(a.x), cm(a.y), bit(a.id === this.m.teams[this.team].mainId)]);
                break;
            }
            case 'reloaded':
                if (e.actor === this.m.teams[this.team].mainId)
                    out.push(['reloaded']);
                break;
            case 'heal':
                if (e.actor === this.m.teams[this.team].mainId)
                    out.push(['heal', Math.round(e.amount)]);
                break;
            case 'wave':
                if (e.team === this.team)
                    out.push(['wave', e.spawned]);
                break;
            case 'streakStart':
            case 'streakEnd':
                if (e.team === this.team)
                    out.push(['streak', bit(e.type === 'streakStart')]);
                break;
            case 'pickupSpawn':
                if (this.lit(this.m.arena.supply.x, this.m.arena.supply.y))
                    out.push(['supply', 'there']);
                break;
            case 'pickupTaken':
                if (e.team === this.team)
                    out.push(['supply', 'mine', e.gain, e.soldiers ?? 0, e.percent ?? 0]);
                else if (this.visible(e.actor) && this.lit(this.m.arena.supply.x, this.m.arena.supply.y))
                    out.push(['supply', 'theirs']);
                break;
            default: break;
        }
    }
}
/** Places along the outside of a wall, a metre apart: seeing one of them is seeing the wall. */
function edgeOf(r) {
    const out = [], gap = 0.03;
    for (let x = r.x0; x <= r.x1 + 1e-9; x += 1)
        for (const y of [r.y0 - gap, r.y1 + gap])
            out.push({ x, y });
    for (let y = r.y0; y <= r.y1 + 1e-9; y += 1)
        for (const x of [r.x0 - gap, r.x1 + gap])
            out.push({ x, y });
    return out.filter((p) => p.x > 0 && p.y > 0 && p.x < ARENA.width && p.y < ARENA.height);
}
//# sourceMappingURL=feed.js.map