import { DT, MAIN } from '../engine/constants.js';
import { Drive } from './drive.js';
/** The same hints for the two ways to play: with mouse and keyboard, and by touch on a phone. */
export const HINTS = {
    keys: {
        follow: 'Follow: right-click an ally', leader: 'Leader: right-click a squad member', squad: 'Select a squad first (keys 1–9)', none: 'Shift+number needs selected soldiers (Ctrl+click or Ctrl+drag)',
    },
    touch: {
        follow: 'Follow: tap an ally', leader: 'Leader: tap a squad member', squad: 'Tap a squad number first', none: 'Select soldiers first: tap them or draw a box',
    },
};
const GONE = 'That unit is not in sight any more';
const FORMATIONS = ['Compact', 'Line', 'Spread'];
const DOCTRINE_KEYS = { KeyZ: 'Defend', KeyX: 'Press', KeyC: 'Harass', KeyV: 'Disengage' };
/**
 * Translates player input into engine commands following the conflict-free map of GDD 15.1.
 * Pure logic: no DOM access, so it is driven identically by the browser layer and by tests.
 *
 *   W/S/A/D      move / rotate           Left click        rifle fire or Wide Swipe (held = repeat)
 *   Shift (held) sprint forward
 *   Shift+click  Focused Thrust (sword)  Tab / R           switch mode / reload
 *   Q / E        Defensive / Offensive   1–9               select squad
 *   Shift+1–9    create/replace squad from the selection
 *   Ctrl(or Cmd)+click / drag   select soldier units
 *   Right click  terrain: move · visible enemy: target · (Shift+right = set rally point)
 *   F + right    follow ally             L + right         set leader (ally in the selected squad)
 *   Z X C V      Defend Press Harass Disengage             H hold · G cycle formation
 *   Esc          cancel targeting (else open menu)         Space pause
 */
export class HumanController {
    m;
    team;
    notify;
    hints;
    selection = new Set();
    selectedSquad = 0;
    targetMode = 'none';
    held = { w: false, a: false, s: false, d: false };
    run = false; // Shift is held
    /** a touch stick, on top of the keys */
    drive = new Drive();
    tilt = { throttle: 0, turn: 0, sprint: false }; // what the stick asks for in this tick
    turning = 1;
    steered = false;
    steering = 0; // radians the mouse still asks the Main to turn
    fireHeld = 'none';
    constructor(m, team, notify = () => { }, hints = HINTS.keys) {
        this.m = m;
        this.team = team;
        this.notify = notify;
        this.hints = hints;
    }
    // ------------------------------------------------------------------ helpers
    send(cmd) {
        this.m.submit({ source: 'human', team: this.team, cmd, issuedAt: this.m.tick });
    }
    get main() {
        return this.m.mainOf(this.team);
    }
    /** An actor the player may interact with at a point: allies always, enemies only while currently visible (15.3). */
    actorAt(x, y, slack = 0.6) {
        let best = null;
        let bd = Infinity;
        const vis = this.m.teams[this.team].teamVisible;
        for (const a of this.m.live) {
            if (!a.alive)
                continue;
            if (a.team !== this.team && !vis.has(a.id))
                continue;
            const d = Math.hypot(a.x - x, a.y - y);
            if (d <= a.radius + slack && d < bd) {
                bd = d;
                best = a;
            }
        }
        return best;
    }
    // ------------------------------------------------------------------ held-key movement
    get throttle() { return Math.max(-1, Math.min(1, (this.held.w ? 1 : 0) - (this.held.s ? 1 : 0) + this.tilt.throttle)); }
    /** Only when driving forward: Shift alone, or with a click or a number, is no sprint. */
    get sprint() { return (this.run || this.tilt.sprint) && this.throttle > 0; }
    /** The stick of a phone (see drive.ts): `push` numbers its touches, `angle` is clockwise from the way the Main faced when it was pushed (null: in its middle), `power` 0..1,
     *  `turning` 0..1 the part of the turning speed that may be used. */
    stick(push, angle, power, sprint = false, turning = 1) {
        this.drive.set(push, angle, power, sprint, this.main.theta);
        this.turning = turning;
        this.followStick();
    }
    followStick() {
        const to = this.drive.controls(this.main.theta, this.turning), was = this.tilt;
        if (to.throttle === was.throttle && to.turn === was.turn && to.sprint === was.sprint)
            return;
        this.tilt = to;
        this.applyControls();
    }
    applyControls() {
        const throttle = this.throttle;
        const turn = Math.max(-1, Math.min(1, (this.held.d ? 1 : 0) - (this.held.a ? 1 : 0) + this.tilt.turn)); // +1 = clockwise on screen (y-down)
        this.m.setControls(this.team, throttle, turn, this.sprint);
    }
    /** First person: turn the Main by this many radians (positive = clockwise from above). It turns no faster than with the keys, so a wide sweep is made up over the next ticks. */
    steer(angle) {
        this.steering = Math.max(-1, Math.min(1, this.steering + angle));
    }
    applySteering() {
        if (this.steering === 0)
            return;
        const step = MAIN.turnRate * DT, turn = Math.max(-1, Math.min(1, this.steering / step));
        this.m.setControls(this.team, this.throttle, turn, this.sprint);
        this.steering -= turn * step;
        this.steered = true;
        if (Math.abs(this.steering) < 1e-9)
            this.steering = 0;
    }
    // ------------------------------------------------------------------ keyboard
    /** Returns true when the key was consumed (caller should preventDefault). `code` is KeyboardEvent.code. */
    keyDown(code, mods, repeat = false) {
        if (code === 'KeyW' || code === 'KeyA' || code === 'KeyS' || code === 'KeyD') {
            const k = code.slice(3).toLowerCase();
            if (!this.held[k]) {
                this.held[k] = true;
                this.applyControls();
            }
            return true;
        }
        if (code === 'ShiftLeft' || code === 'ShiftRight') {
            this.run = true;
            this.applyControls();
            return true;
        }
        if (repeat)
            return code === 'Tab';
        switch (code) {
            case 'Tab':
                this.m.mainAction(this.team, 'switch');
                return true;
            case 'KeyR':
                this.m.mainAction(this.team, 'reload');
                return true;
            case 'KeyQ':
                this.send({ t: 'Stance', stance: 'defensive' });
                return true;
            case 'KeyE':
                this.send({ t: 'Stance', stance: 'offensive' });
                return true;
            case 'KeyF':
                if (!this.requireSquad())
                    return true;
                this.targetMode = this.targetMode === 'follow' ? 'none' : 'follow';
                this.notify(this.targetMode === 'follow' ? this.hints.follow : 'Targeting cancelled', 'info');
                return true;
            case 'KeyL':
                if (!this.requireSquad())
                    return true;
                this.targetMode = this.targetMode === 'leader' ? 'none' : 'leader';
                this.notify(this.targetMode === 'leader' ? this.hints.leader : 'Targeting cancelled', 'info');
                return true;
            case 'KeyH':
                if (this.requireSquad())
                    this.send({ t: 'SquadHold', slot: this.selectedSquad });
                return true;
            case 'KeyG':
                if (this.selectedSquad)
                    this.formation(FORMATIONS[(FORMATIONS.indexOf(this.m.teams[this.team].squads[this.selectedSquad - 1].formation) + 1) % FORMATIONS.length]);
                else
                    this.requireSquad();
                return true;
            default:
                break;
        }
        if (DOCTRINE_KEYS[code]) {
            if (this.requireSquad())
                this.send({ t: 'SquadDoctrine', slot: this.selectedSquad, doctrine: DOCTRINE_KEYS[code] });
            return true;
        }
        const digit = /^Digit([1-9])$/.exec(code);
        if (digit) {
            const slot = Number(digit[1]);
            if (mods.shift)
                this.assignSquad(slot);
            else {
                this.selectedSquad = slot;
                this.selection.clear();
                this.targetMode = 'none';
            }
            return true;
        }
        return false;
    }
    keyUp(code) {
        if (code === 'ShiftLeft' || code === 'ShiftRight') {
            this.run = false;
            this.applyControls();
        }
        if (code === 'KeyW' || code === 'KeyA' || code === 'KeyS' || code === 'KeyD') {
            this.held[code.slice(3).toLowerCase()] = false;
            this.applyControls();
        }
    }
    /** Esc cancels targeting mode (GDD 15.1). Returns false when there was nothing to cancel, so the UI opens the menu instead. */
    cancel() {
        if (this.targetMode !== 'none') {
            this.targetMode = 'none';
            this.notify('Targeting cancelled', 'info');
            return true;
        }
        return false;
    }
    /** Release every held input (window blur, pause, match end). */
    releaseAll() {
        this.held = { w: false, a: false, s: false, d: false };
        this.drive.rest();
        this.tilt = { throttle: 0, turn: 0, sprint: false };
        this.run = false;
        this.fireHeld = 'none';
        this.steering = 0;
        this.applyControls();
    }
    requireSquad() {
        if (!this.selectedSquad) {
            this.notify(this.hints.squad, 'warn');
            return false;
        }
        return true;
    }
    /** Give the selected squad this formation. */
    formation(formation) {
        if (this.requireSquad())
            this.send({ t: 'SquadFormation', slot: this.selectedSquad, formation });
    }
    assignSquad(slot) {
        const ids = [...this.selection].filter((id) => {
            const a = this.m.actors.get(id);
            return a && a.alive && a.team === this.team && a.kind === 'soldier';
        });
        if (!ids.length) {
            this.notify(this.hints.none, 'warn');
            return;
        }
        if (ids.length > 10) {
            this.notify('A squad holds at most 10 soldiers', 'bad');
            return;
        }
        this.send({ t: 'CreateSquad', slot, members: ids });
        this.selectedSquad = slot;
        this.selection.clear();
    }
    // ------------------------------------------------------------------ mouse
    /** `world` is in metres. button: 0 left, 2 right. */
    mouseDown(wx, wy, button, mods) {
        if (button === 0) {
            if (mods.ctrl) {
                this.pick(this.actorAt(wx, wy, 0.8), mods.shift);
                return;
            }
            // normal combat click: never selects (15.1)
            const sword = this.main.mode === 'sword';
            if (sword && mods.shift) {
                this.fireHeld = 'thrust';
                this.m.mainAction(this.team, 'thrust');
            }
            else {
                this.fireHeld = 'primary';
                this.m.mainAction(this.team, sword ? 'swipe' : 'fire');
            }
            return;
        }
        if (button === 2)
            this.rightClick(wx, wy, mods);
    }
    /** Select one own soldier; `additive` adds it to the selection or takes it out. */
    pick(a, additive) {
        if (!additive)
            this.selection.clear();
        if (a && a.team === this.team && a.kind === 'soldier') {
            if (this.selection.has(a.id) && additive)
                this.selection.delete(a.id);
            else
                this.selection.add(a.id);
            this.selectedSquad = 0;
        }
    }
    // ------------------------------------------------------------------ touch: the finger's own page has already decided what it is on
    /** A unit the player may name: an own one, or an enemy in sight. For everything else the answer is the same, whether it is hidden, dead or never existed. */
    known(id) {
        const a = this.m.actors.get(id);
        return a && a.alive && (a.team === this.team || this.m.teams[this.team].teamVisible.has(id)) ? a : null;
    }
    tapSelect(id, additive) {
        this.pick(this.known(id), additive);
    }
    /** What a right click on this unit does. */
    tapUnit(id) {
        const a = this.known(id);
        if (a)
            this.orderAt(a, a.x, a.y, { shift: false, ctrl: false });
        else
            this.notify(GONE, 'warn');
    }
    /** What a right click on this open ground does; `rally` = with Shift. */
    tapGround(x, y, rally) {
        this.orderAt(null, x, y, { shift: rally, ctrl: false });
    }
    mouseUp(button) {
        if (button === 0)
            this.fireHeld = 'none';
    }
    /** Ctrl+drag: select every own living soldier whose centre is inside the rectangle (metres). */
    dragSelect(x0, y0, x1, y1, additive) {
        const lx = Math.min(x0, x1), hx = Math.max(x0, x1), ly = Math.min(y0, y1), hy = Math.max(y0, y1);
        if (!additive)
            this.selection.clear();
        for (const a of this.m.live) {
            if (a.alive && a.team === this.team && a.kind === 'soldier' && a.x >= lx && a.x <= hx && a.y >= ly && a.y <= hy)
                this.selection.add(a.id);
        }
        if (this.selection.size)
            this.selectedSquad = 0;
    }
    /** The 3D view's selection box: the soldiers inside it on the screen. */
    selectUnits(ids, additive) {
        if (!additive)
            this.selection.clear();
        for (const id of ids) {
            const a = this.m.actors.get(id);
            if (a && a.alive && a.team === this.team && a.kind === 'soldier')
                this.selection.add(id);
        }
        if (this.selection.size)
            this.selectedSquad = 0;
    }
    /** Called once per simulation tick: held primary button repeats the attack at the weapon's own cadence. */
    onTick() {
        if (this.steered && this.steering === 0) {
            this.steered = false;
            this.applyControls();
        } // the mouse stands still: back to what the keys say
        this.applySteering();
        if (this.drive.active)
            this.followStick();
        if (this.fireHeld === 'none' || !this.main.alive)
            return;
        const sword = this.main.mode === 'sword';
        if (this.fireHeld === 'thrust') {
            if (sword)
                this.m.mainAction(this.team, 'thrust');
        }
        else
            this.m.mainAction(this.team, sword ? 'swipe' : 'fire');
    }
    rightClick(wx, wy, mods) {
        this.orderAt(this.actorAt(wx, wy), wx, wy, mods);
    }
    orderAt(hit, wx, wy, mods) {
        if (!this.requireSquad())
            return;
        const slot = this.selectedSquad;
        const sq = this.m.teams[this.team].squads[slot - 1];
        if (!sq.members.length) {
            this.notify(`Squad ${slot} is empty`, 'warn');
            this.targetMode = 'none';
            return;
        }
        if (this.targetMode === 'follow') {
            if (hit && hit.team === this.team && !sq.members.includes(hit.id)) {
                this.send({ t: 'SquadFollow', slot, targetId: hit.id });
                this.targetMode = 'none';
            }
            else
                this.notify('Follow needs an allied unit outside the squad', 'bad');
            return;
        }
        if (this.targetMode === 'leader') {
            if (hit && hit.team === this.team && sq.members.includes(hit.id)) {
                this.send({ t: 'SquadLeader', slot, soldierId: hit.id });
                this.targetMode = 'none';
            }
            else
                this.notify('Leader must be a living member of the selected squad', 'bad');
            return;
        }
        if (hit && hit.team !== this.team) {
            this.send({ t: 'SquadTarget', slot, kind: 'unit', id: hit.id });
            return;
        }
        if (hit)
            return; // right-click on an ally without a targeting mode does nothing
        if (mods.shift)
            this.send({ t: 'SquadRally', slot, x: wx, y: wy });
        else
            this.send({ t: 'SquadMove', slot, x: wx, y: wy });
    }
}
//# sourceMappingURL=controller.js.map