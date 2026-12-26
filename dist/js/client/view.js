import { clipShot, inSight } from './sight.js';
export const FOLLOWS = ['p1', 'p2', 'both'];
export const FOLLOW_LABEL = { p1: 'Follow P1 (Green)', p2: 'Follow P2 (Red)', both: 'Follow both' };
export const TEAM_NAME = { 0: 'P1 (Green)', 1: 'P2 (Red)' };
export const NEUTRALS = ['all', 'shared'];
export const NEUTRAL_LABEL = { all: 'Everything', shared: 'Shared sight' };
export const parseNeutral = (value) => (value === 'shared' ? 'shared' : 'all');
export const parseFollow = (value) => (FOLLOWS.includes(value) ? value : 'both');
/**
 * Whose eyes the screen shows. Fog, units, last-known markers, effects, sound, HUD and labels all ask this one object, so they cannot disagree.
 *
 * It only reads the match: changing it changes nothing about the simulation, the AI, their observations or the replay. A team's view is what
 * that team's units see now (`teamVisible`); "both" is the union of the two, never more.
 *
 * Two people playing against each other look at the same screen (`neutral`), fixed for the match:
 *  - 'all': every unit and the whole arena.
 *  - 'shared': the INTERSECTION. A unit is shown only while the other team sees it: its own team knows it anyway. A place counts as lit only where a shown unit of each team sees
 *    it. The whole overlap would be too much: its edges run towards the units that look, also towards hidden ones. No team is "followed", so nothing that only one team knows
 *    (orders, waves, streaks, last-known marks) has a way onto the screen, and `event` lets through only what both know.
 */
export class MatchView {
    m;
    player;
    choice;
    neutral;
    names;
    teams;
    listeners = [];
    /** `player` = the person's own team; null for a spectator, who may change what is followed at any time. */
    constructor(m, player, choice = 'both', neutral = null, names = []) {
        this.m = m;
        this.player = player;
        this.choice = choice;
        this.neutral = neutral;
        this.names = names;
        this.teams = neutral === 'shared' ? [] : neutral === 'all' ? [0, 1] : MatchView.teamsOf(player === null ? choice : player === 0 ? 'p1' : 'p2');
    }
    static teamsOf(f) {
        return f === 'both' ? [0, 1] : [f === 'p1' ? 0 : 1];
    }
    get spectating() { return this.player === null; }
    get follow() { return this.teams.length !== 1 ? 'both' : this.teams[0] === 0 ? 'p1' : 'p2'; }
    get both() { return this.teams.length === 2; }
    /** The followed teams (one, or two with "both"). */
    get followed() { return this.teams; }
    /** The one team followed, or null with "both". */
    get single() { return this.teams.length === 1 ? this.teams[0] : null; }
    set(f) {
        if (!this.spectating || this.neutral || f === this.follow)
            return; // a player's view is their own team's, always
        this.choice = f;
        this.teams = MatchView.teamsOf(f);
        for (const l of this.listeners)
            l();
    }
    onChange(l) { this.listeners.push(l); }
    follows(team) { return this.teams.includes(team); }
    /** Whether the viewer may know about this unit now: it belongs to a followed team, or a followed team currently sees it. */
    sees(id) {
        const a = this.m.actors.get(id);
        if (this.neutral)
            return !!a && (this.neutral === 'all' || this.m.teams[(1 - a.team)].teamVisible.has(id));
        return !!a && (this.follows(a.team) || this.teams.some((t) => this.m.teams[t].teamVisible.has(id)));
    }
    /** The Main whose health shakes the screen, colours its edges and beats in the ears: only when exactly one team is followed. */
    get ownMainId() { return this.single === null ? -1 : this.m.teams[this.single].mainId; }
    // ------------------------------------------------------------------ the shared screen of two players
    get shared() { return this.neutral === 'shared'; }
    /** The living units of a team that are shown. */
    shown(team) { return this.m.live.filter((a) => a.alive && a.team === team && this.sees(a.id)); }
    /** Whether the shared screen may show what happens at a place. Always true for the other views, which decide by unit. */
    lit(x, y) {
        if (!this.shared)
            return true;
        const o = this.m.arena.obstacles;
        return inSight(o, this.shown(0), x, y) && inSight(o, this.shown(1), x, y);
    }
    /** The supply crate, if the viewer may know that it is there. The place itself is always shown. */
    get pickup() { return this.m.pickup && this.lit(this.m.pickup.x, this.m.pickup.y) ? this.m.pickup : null; }
    asked = null;
    answer = null;
    /** What the viewer may be told about something that happened: the event itself, a reduced one, or null. Effects, light, sound and messages all begin here. Only the shared
     *  screen reduces anything; for the other views each of them decides by `sees` and `follows`, as before. */
    event(e) {
        if (!this.shared)
            return e;
        if (this.asked !== e) {
            this.asked = e;
            this.answer = this.reduced(e);
        }
        return this.answer;
    }
    reduced(e) {
        const { tick, type } = e, supply = this.m.arena.supply;
        switch (type) {
            case 'shot':
                if (!this.sees(e.actor))
                    return null;
                if (e.victim === undefined || !this.sees(e.victim))
                    return clipShot(this.m, e, (x, y) => this.lit(x, y));
                return { tick, type, actor: e.actor, x0: e.x0, y0: e.y0, x1: e.x1, y1: e.y1, result: e.result, victim: e.victim, ...(e.dmg === undefined ? {} : { dmg: e.dmg }) };
            case 'sword': return this.sees(e.actor) ? { tick, type, actor: e.actor, kind: e.kind, hits: (e.hits ?? []).filter((id) => this.sees(id)) } : null;
            case 'contact': return this.sees(e.a) && this.sees(e.b) ? { tick, type, a: e.a, b: e.b } : null;
            case 'overload': return this.sees(e.actor) ? { tick, type, actor: e.actor } : null;
            case 'kill': return this.sees(e.victim) ? { tick, type, victim: e.victim, victimKind: e.victimKind, team: e.team, killer: this.sees(e.killer) ? e.killer : -1 } : null;
            case 'pickupSpawn': return this.lit(supply.x, supply.y) ? { tick, type } : null;
            case 'pickupTaken': return this.sees(e.actor) && this.lit(supply.x, supply.y) ? { tick, type, actor: e.actor, team: e.team, gain: e.gain } : null;
            case 'end': return e;
            default: return null; // waves, streaks, stances, healing, reloading, new soldiers: known to one team only
        }
    }
    /** The name of a team: the player's, where people play against each other. */
    name(team) { return this.names[team] ?? TEAM_NAME[team]; }
    mainLabel(team) {
        if (this.neutral && this.names[team])
            return this.names[team];
        if (this.spectating)
            return team === 0 ? 'P1 MAIN' : 'P2 MAIN';
        return team === this.player ? 'YOU' : 'ENEMY MAIN';
    }
}
//# sourceMappingURL=view.js.map