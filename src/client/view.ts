import type { Match } from '../engine/match.js';
import type { Actor, GameEvent, Pickup, Team } from '../engine/types.js';
import { clipShot, inSight } from './sight.js';

/** What a spectator follows: P1 (Green), P2 (Red) or both. */
export type Follow = 'p1' | 'p2' | 'both';
export const FOLLOWS: readonly Follow[] = ['p1', 'p2', 'both'];
export const FOLLOW_LABEL: Record<Follow, string> = { p1: 'Follow P1 (Green)', p2: 'Follow P2 (Red)', both: 'Follow both' };
export const TEAM_NAME: Record<Team, string> = { 0: 'P1 (Green)', 1: 'P2 (Red)' };
/** What the host's screen shows while two people play against each other: the whole arena, or only what both teams see. Nobody is followed. */
export type Neutral = 'all' | 'shared';
export const NEUTRALS: readonly Neutral[] = ['all', 'shared'];
export const NEUTRAL_LABEL: Record<Neutral, string> = { all: 'Everything', shared: 'Shared sight' };
export const parseNeutral = (value: unknown): Neutral => (value === 'shared' ? 'shared' : 'all');
export const parseFollow = (value: unknown): Follow => (FOLLOWS.includes(value as Follow) ? (value as Follow) : 'both');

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
  private teams: readonly Team[];
  private listeners: (() => void)[] = [];

  /** `player` = the person's own team; null for a spectator, who may change what is followed at any time. */
  constructor(private m: Match, readonly player: Team | null, private choice: Follow = 'both', readonly neutral: Neutral | null = null, private names: readonly (string | null)[] = []) {
    this.teams = neutral === 'shared' ? [] : neutral === 'all' ? [0, 1] : MatchView.teamsOf(player === null ? choice : player === 0 ? 'p1' : 'p2');
  }

  private static teamsOf(f: Follow): readonly Team[] {
    return f === 'both' ? [0, 1] : [f === 'p1' ? 0 : 1];
  }

  get spectating(): boolean { return this.player === null; }
  get follow(): Follow { return this.teams.length !== 1 ? 'both' : this.teams[0] === 0 ? 'p1' : 'p2'; }
  get both(): boolean { return this.teams.length === 2; }
  /** The followed teams (one, or two with "both"). */
  get followed(): readonly Team[] { return this.teams; }
  /** The one team followed, or null with "both". */
  get single(): Team | null { return this.teams.length === 1 ? this.teams[0] : null; }

  set(f: Follow): void {
    if (!this.spectating || this.neutral || f === this.follow) return; // a player's view is their own team's, always
    this.choice = f;
    this.teams = MatchView.teamsOf(f);
    for (const l of this.listeners) l();
  }
  onChange(l: () => void): void { this.listeners.push(l); }

  follows(team: Team): boolean { return this.teams.includes(team); }

  /** Whether the viewer may know about this unit now: it belongs to a followed team, or a followed team currently sees it. */
  sees(id: number): boolean {
    const a = this.m.actors.get(id);
    if (this.neutral) return !!a && (this.neutral === 'all' || this.m.teams[(1 - a.team) as Team].teamVisible.has(id));
    return !!a && (this.follows(a.team) || this.teams.some((t) => this.m.teams[t].teamVisible.has(id)));
  }

  /** The Main whose health shakes the screen, colours its edges and beats in the ears: only when exactly one team is followed. */
  get ownMainId(): number { return this.single === null ? -1 : this.m.teams[this.single].mainId; }

  // ------------------------------------------------------------------ the shared screen of two players
  get shared(): boolean { return this.neutral === 'shared'; }
  /** The living units of a team that are shown. */
  shown(team: Team): Actor[] { return this.m.live.filter((a) => a.alive && a.team === team && this.sees(a.id)); }
  /** Whether the shared screen may show what happens at a place. Always true for the other views, which decide by unit. */
  lit(x: number, y: number): boolean {
    if (!this.shared) return true;
    const o = this.m.arena.obstacles;
    return inSight(o, this.shown(0), x, y) && inSight(o, this.shown(1), x, y);
  }
  /** The supply crate, if the viewer may know that it is there. The place itself is always shown. */
  get pickup(): Pickup | null { return this.m.pickup && this.lit(this.m.pickup.x, this.m.pickup.y) ? this.m.pickup : null; }

  private asked: GameEvent | null = null;
  private answer: GameEvent | null = null;
  /** What the viewer may be told about something that happened: the event itself, a reduced one, or null. Effects, light, sound and messages all begin here. Only the shared
   *  screen reduces anything; for the other views each of them decides by `sees` and `follows`, as before. */
  event(e: GameEvent): GameEvent | null {
    if (!this.shared) return e;
    if (this.asked !== e) { this.asked = e; this.answer = this.reduced(e); }
    return this.answer;
  }
  private reduced(e: GameEvent): GameEvent | null {
    const { tick, type } = e, supply = this.m.arena.supply;
    switch (type) {
      case 'shot':
        if (!this.sees(e.actor)) return null;
        if (e.victim === undefined || !this.sees(e.victim)) return clipShot(this.m, e, (x, y) => this.lit(x, y));
        return { tick, type, actor: e.actor, x0: e.x0, y0: e.y0, x1: e.x1, y1: e.y1, result: e.result, victim: e.victim, ...(e.dmg === undefined ? {} : { dmg: e.dmg }) };
      case 'sword': return this.sees(e.actor) ? { tick, type, actor: e.actor, kind: e.kind, hits: ((e.hits ?? []) as number[]).filter((id) => this.sees(id)) } : null;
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
  name(team: Team): string { return this.names[team] ?? TEAM_NAME[team]; }

  mainLabel(team: Team): string {
    if (this.neutral && this.names[team]) return this.names[team] as string;
    if (this.spectating) return team === 0 ? 'P1 MAIN' : 'P2 MAIN';
    return team === this.player ? 'YOU' : 'ENEMY MAIN';
  }
}
