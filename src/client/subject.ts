/** Whom the computer's cameras are with: the Main of the followed team, or one of the player's own living soldiers. Reading only: the soldier keeps its orders, and the player keeps driving the Main. */
import type { Match } from '../engine/match.js';
import type { Actor, Team } from '../engine/types.js';
import { Tail } from './cameras.js';
import type { MatchView } from './view.js';

export class Subject {
  private readonly tail = new Tail();
  /** with both teams followed: whose Main */
  private side: Team = 0;
  /** The camera goes to somebody else now. */
  onChange: () => void = () => {};

  constructor(private readonly m: Match, private readonly view: MatchView) { view.onChange(() => { this.tail.home(); }); }

  get team(): Team { return this.view.single ?? this.side; }
  get main(): Actor { return this.m.mainOf(this.team); }
  get soldier(): Actor | null { const id = this.tail.soldier; return id === null ? null : this.m.actors.get(id) ?? null; }
  get unit(): Actor { return this.soldier ?? this.main; }
  /** The soldiers that may be followed: the player's own, alive. A spectator and the shared screen of two players have none. */
  own(): number[] { const t = this.view.player; return t === null || this.view.neutral ? [] : this.m.soldiers(t).map((a) => a.id); }
  /** Which one of them it is, from 1. */
  get place(): { at: number; of: number } | null { const s = this.tail.soldier, own = this.own(); return s === null ? null : { at: own.indexOf(s) + 1, of: own.length }; }

  private changed(yes: boolean): boolean { if (yes) this.onChange(); return yes; }
  follow(id?: number): boolean { return this.changed(this.tail.follow(this.own(), id)); }
  step(by: 1 | -1): boolean { return this.changed(this.tail.step(this.own(), by)); }
  home(): boolean { return this.changed(this.tail.home()); }
  /** Before every picture: true when the followed soldier has just fallen. */
  check(): boolean { return this.changed(this.tail.lost(this.own())); }
  /** The other team's Main, for a spectator of both. */
  switchMain(): void { if (this.view.both && !this.view.neutral) { this.side = (1 - this.side) as Team; this.onChange(); } }
}
