import { Tail } from './cameras.js';
export class Subject {
    m;
    view;
    tail = new Tail();
    /** with both teams followed: whose Main */
    side = 0;
    /** The camera goes to somebody else now. */
    onChange = () => { };
    constructor(m, view) {
        this.m = m;
        this.view = view;
        view.onChange(() => { this.tail.home(); });
    }
    get team() { return this.view.single ?? this.side; }
    get main() { return this.m.mainOf(this.team); }
    get soldier() { const id = this.tail.soldier; return id === null ? null : this.m.actors.get(id) ?? null; }
    get unit() { return this.soldier ?? this.main; }
    /** The soldiers that may be followed: the player's own, alive. A spectator and the shared screen of two players have none. */
    own() { const t = this.view.player; return t === null || this.view.neutral ? [] : this.m.soldiers(t).map((a) => a.id); }
    /** Which one of them it is, from 1. */
    get place() { const s = this.tail.soldier, own = this.own(); return s === null ? null : { at: own.indexOf(s) + 1, of: own.length }; }
    changed(yes) { if (yes)
        this.onChange(); return yes; }
    follow(id) { return this.changed(this.tail.follow(this.own(), id)); }
    step(by) { return this.changed(this.tail.step(this.own(), by)); }
    home() { return this.changed(this.tail.home()); }
    /** Before every picture: true when the followed soldier has just fallen. */
    check() { return this.changed(this.tail.lost(this.own())); }
    /** The other team's Main, for a spectator of both. */
    switchMain() { if (this.view.both && !this.view.neutral) {
        this.side = (1 - this.side);
        this.onChange();
    } }
}
//# sourceMappingURL=subject.js.map