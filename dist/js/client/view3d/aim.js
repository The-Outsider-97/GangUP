/** Where a rifle points. The rules are flat: a shot hits the first unit or cover on its line, whatever its height. So the picture tilts the turret to the height of what is on that
 *  line. Only units the viewer may see count: a hidden enemy in the line moves neither the turret nor the mark, and so cannot be felt out with it. */
import { RIFLE } from '../../engine/constants.js';
import { nearestObstacle, rayCircle } from '../../engine/geom.js';
/** Metres above the ground: the middle of each body, and where a shot is drawn. */
export const AIM_HEIGHT = { main: 0.45, soldier: 0.28, cover: 0.45, none: 0.28 };
export const SHOT_HEIGHT = 0.36;
export function aimOf(m, view, a) {
    const dx = Math.cos(a.theta), dy = Math.sin(a.theta);
    const wall = nearestObstacle(m.arena.obstacles, a.x, a.y, dx, dy, RIFLE.range);
    let best = wall === null ? { distance: RIFLE.range, z: AIM_HEIGHT.none, at: 'none' } : { distance: wall, z: AIM_HEIGHT.cover, at: 'cover' };
    for (const b of m.live) {
        if (b.id === a.id || !b.alive || !view.sees(b.id))
            continue;
        const t = rayCircle(a.x, a.y, dx, dy, b.x, b.y, b.radius, best.distance);
        if (t !== null)
            best = { distance: t, z: AIM_HEIGHT[b.kind], at: b.team === a.team ? 'ally' : 'enemy' };
    }
    return best;
}
/** The right mouse button does two things in 3D: a click gives an order, holding it and moving turns the camera around the Main (sideways) and
 *  tilts it (up and down). It is a click while the mouse has hardly moved. */
export class RightButton {
    static slack = 5; // pixels
    static perPixel = 0.005; // radians
    moved = 0;
    held = false;
    get pressed() { return this.held; }
    get dragging() { return this.held && this.moved > RightButton.slack; }
    down() { this.held = true; this.moved = 0; }
    /** The change of tilt and direction for this movement: down looks further down, right further to the right. Null while it can still be a click. */
    move(dx, dy) {
        if (!this.held)
            return null;
        this.moved += Math.hypot(dx, dy);
        return this.dragging ? { tilt: dy * RightButton.perPixel, turn: dx * RightButton.perPixel } : null;
    }
    /** True when it was a click, and the order should be given where the button went down. */
    up() { const click = this.held && !this.dragging; this.held = false; return click; }
}
//# sourceMappingURL=aim.js.map