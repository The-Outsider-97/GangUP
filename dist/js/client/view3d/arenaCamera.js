/** The camera of the shared screen when two people play against each other. It belongs to nobody: it frames what is shown. Pure numbers; no DOM and no WebGL.
 *
 *  Everything: it frames all units and the places of the last shots and blows. The host may come closer, but both Mains always stay in the picture.
 *  Shared sight: only units that are shown move it, and for a moment the places where they were last shown; with none it shows the whole arena. It is given nothing else, so its
 *  movement cannot give a hidden unit away. */
import { ARENA } from '../../engine/constants.js';
import { distanceFor } from './camera.js';
import { lookAt, multiply, perspective, toWorld3 } from './space.js';
const rad = (d) => (d * Math.PI) / 180;
export const ARENA_CAMERA = {
    tilt: { min: rad(25), max: rad(85), start: rad(58) }, turn: rad(60),
    zoom: { min: 0.45, max: 1.6 },
    fov: rad(46), near: 1, far: 260,
    /** seconds until about two thirds of a movement are made up */
    follow: 0.9, hand: 0.08,
    /** metres shown at least from side to side, and the part of the picture that is filled */
    least: 22, fill: 0.84, edge: 0.95,
    /** seconds the place of a shot, or of a unit that is no longer shown, still counts */
    remember: 2.5,
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export class ArenaCamera {
    m;
    view;
    holding = false;
    time = 0;
    places = new Map(); // by unit, or below zero for the place of a shot
    shots = 0;
    x = ARENA.width / 2;
    y = ARENA.height / 2;
    distance = 0;
    zoomTo = 1;
    zoomed = 1;
    tiltTo = ARENA_CAMERA.tilt.start;
    tilted = ARENA_CAMERA.tilt.start;
    turnTo = 0;
    turned = 0;
    constructor(m, view) {
        this.m = m;
        this.view = view;
        m.listeners.push((raw) => { const e = view.event(raw); if (e)
            this.happened(e); });
    }
    zoomBy(steps) { this.zoomTo = clamp(this.zoomTo * 1.12 ** steps, ARENA_CAMERA.zoom.min, ARENA_CAMERA.zoom.max); }
    tiltBy(angle) { this.tiltTo = clamp(this.tiltTo + angle, ARENA_CAMERA.tilt.min, ARENA_CAMERA.tilt.max); }
    turnBy(angle) { this.turnTo = clamp(this.turnTo + angle, -ARENA_CAMERA.turn, ARENA_CAMERA.turn); }
    happened(e) {
        if (this.view.shared || (e.type !== 'shot' && e.type !== 'sword' && e.type !== 'contact'))
            return; // in shared sight the units themselves say enough
        const a = this.m.actors.get(e.type === 'contact' ? e.a : e.actor);
        if (a)
            this.places.set(-1 - (this.shots++ % 24), { x: a.x, y: a.y, at: this.time });
    }
    /** The places that have to be in the picture. */
    points() {
        for (const t of [0, 1]) {
            for (const a of this.view.shown(t))
                this.places.set(a.id, { x: a.x, y: a.y, at: this.time });
            if (!this.view.shared) {
                const a = this.m.mainOf(t);
                this.places.set(a.id, { x: a.x, y: a.y, at: this.time });
            } // also after it has fallen
        }
        for (const [k, p] of this.places)
            if (this.time - p.at > ARENA_CAMERA.remember)
                this.places.delete(k);
        return this.places.size ? [...this.places.values()] : [[0, 0], [ARENA.width, 0], [0, ARENA.height], [ARENA.width, ARENA.height]].map(([x, y]) => ({ x, y }));
    }
    /** How far back the camera has to stand, looking at (cx, cy), for these places to lie within `fill` of the picture. */
    needed(points, cx, cy, aspect, fill) {
        return distanceFor(points, cx, cy, this.forward(), ARENA_CAMERA.fov, aspect, fill);
    }
    forward() {
        const flat = Math.cos(this.tilted);
        return [Math.sin(this.turned) * flat, Math.cos(this.turned) * flat, -Math.sin(this.tilted)];
    }
    at(dt, aspect) {
        const C = ARENA_CAMERA, first = this.distance === 0, k = (time) => (first ? 1 : 1 - Math.exp(-dt / time));
        this.time += dt;
        this.zoomed += (this.zoomTo - this.zoomed) * k(C.hand);
        this.tilted += (this.tiltTo - this.tilted) * k(C.hand);
        this.turned += (this.turnTo - this.turned) * k(C.hand);
        const p = this.points(), xs = p.map((q) => q.x), ys = p.map((q) => q.y);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        this.x += (cx - this.x) * k(C.follow);
        this.y += (cy - this.y) * k(C.follow);
        const least = C.least / 2 / Math.tan(C.fov / 2);
        const want = Math.max(least, this.needed(p, cx, cy, aspect, C.fill));
        this.distance += (want - this.distance) * k(C.follow);
        let d = this.distance / this.zoomed;
        if (!this.view.shared)
            d = Math.max(d, this.needed([this.m.mainOf(0), this.m.mainOf(1)], this.x, this.y, aspect, C.edge)); // whatever the host does, both Mains stay in the picture
        const f = this.forward(), target = toWorld3(this.x, this.y), eye = [target[0] - f[0] * d, target[1] - f[1] * d, target[2] - f[2] * d];
        return { eye, target, viewProjection: multiply(perspective(C.fov, aspect, C.near, C.far), lookAt(eye, target)), first: false, pitch: 0, fov: C.fov, aspect };
    }
}
//# sourceMappingURL=arenaCamera.js.map