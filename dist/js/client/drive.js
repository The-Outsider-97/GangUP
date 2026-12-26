/** Direct movement with one stick: the Main turns to where the stick points and drives there. Pure numbers; the phone uses the same file to draw its arrow.
 *
 *  The stick is read from the Main: up is the way it faces, right its right side, down behind it. "The way it faces" is taken when the stick is pushed and holds
 *  while the stick stays there. So holding right means turning right once and driving on, not turning in circles. But the stick never turns the Main to the other side than the one it points
 *  to: slid from the right to up, the Main goes straight on from the way it faces by then, and slid on to the left it turns left from there. No camera has a say in it.
 *
 *  Pulled almost straight down the Main backs up without turning. There is a gap between the angle at which that begins and the one at which it ends, so a thumb on the border does not
 *  make it swing about. What comes out are the engine's ordinary controls, never more than the keys give. */
import { DT, MAIN } from '../engine/constants.js';
const rad = (d) => (d * Math.PI) / 180;
export const DRIVE = {
    /** backing up begins within this angle of straight down, and ends outside the second one */
    back: { begin: rad(25), end: rad(40) },
    /** it drives on while it turns, the slower the more is left to turn, and only turns beyond this */
    alongside: rad(75),
    /** a thumb may waver this much without the way it faces being taken anew: otherwise the Main would creep round */
    slack: rad(15),
};
/** The angle from one heading to another, -PI..PI, clockwise as seen from above. */
export const turnTo = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
const step = (v) => Math.round(v * 32) / 32 + 0; // a replay does not fill with noise
export class Drive {
    /** the heading that counts as "up" */
    reference = 0;
    /** which push it belongs to */
    push = 0;
    angle = null;
    power = 0;
    sprint = false;
    fresh = true; // it was in its middle, or backed up: the next direction counts from the way the Main faces then
    backing = false;
    /** `push`: a new number for every time the stick is touched. `angle`: clockwise from up, null while it rests in its middle. `power` 0..1. `heading`: the way the Main faces now. */
    set(push, angle, power, sprint, heading) {
        if (angle !== null && push !== this.push) {
            this.push = push;
            this.fresh = true;
            this.backing = false;
        }
        this.angle = angle;
        this.power = power;
        this.sprint = sprint;
        if (angle === null)
            this.backing = false;
        else {
            const off = Math.PI - Math.abs(turnTo(0, angle));
            this.backing = off < (this.backing ? DRIVE.back.end : DRIVE.back.begin);
        }
        if (angle === null || this.backing) {
            this.fresh = true;
            return;
        }
        const side = angle < 0 ? -1 : 1, turned = turnTo(this.reference, heading) * side; // how far it has turned to that side already
        if (this.fresh || turned < -DRIVE.slack)
            this.reference = heading;
        else if (turned > Math.abs(angle) + DRIVE.slack)
            this.reference = heading - angle; // further than is asked for now: straight on
        this.fresh = false;
    }
    /** Nothing is asked for any more. The push is remembered: when the same one goes on (after a pause, or a gap in the Wi-Fi), "up" still means the same. */
    rest() { this.angle = null; this.power = 0; this.sprint = false; this.backing = false; }
    get active() { return this.angle !== null; }
    /** The direction it is told to go, for the arrow on the map; null when it stands. */
    direction(heading) { return this.angle === null ? null : this.backing ? heading + Math.PI : this.reference + this.angle; }
    /** The controls for the next tick of a Main that faces `heading`. `limit`: the part of its turning speed it may use. */
    controls(heading, limit = 1) {
        if (this.angle === null)
            return { throttle: 0, turn: 0, sprint: false };
        if (this.backing)
            return { throttle: step(-this.power), turn: 0, sprint: false };
        const left = turnTo(heading, this.reference + this.angle); // always to the side the stick points to: `set` sees to it
        const most = Math.min(1, Math.max(0, limit)), turn = Math.max(-most, Math.min(most, left / (MAIN.turnRate * DT)));
        return { throttle: Math.abs(left) > DRIVE.alongside ? 0 : step(this.power * Math.cos(left)), turn: Math.abs(turn) < 1e-9 ? 0 : turn, sprint: this.sprint };
    }
}
//# sourceMappingURL=drive.js.map