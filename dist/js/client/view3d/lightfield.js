/** The light every living unit carries, as geometry on the ground: exactly the area the unit can see (range, 220 degrees forward, up to the first cover). Pure; `scene.ts` draws the
 *  outlines into a light map that every surface reads. Who may shine is not decided here: only units the viewer may see are ever passed in.
 *
 *  Visual only. The Main's light reaches 15 % further than its sight, and what lies beyond its sight is drawn in a fading band. */
import { MOVING_SPEED_THRESHOLD, VISION } from '../../engine/constants.js';
import { angleDiff, nearestObstacle } from '../../engine/geom.js';
export const LAMP = {
    minion: { range: VISION.range, power: 0.30 },
    main: { range: VISION.range * 1.15, power: 1.15 },
    fov: VISION.fov,
    /** the part of the sight range over which a minion's light fades out */
    edge: 0.8,
    /** metres at which a lamp has half its strength */
    reach: 5.5,
    /** metres of light that enter a cover, so that its face is lit and not its inside */
    intoCover: 0.12,
    /** a unit that backs up: a tenth less light ahead, a fifth more around its back; from the `speed` at which the engine calls it moving, `time` in seconds to change over */
    reverse: { front: 0.9, back: 1.2, speed: MOVING_SPEED_THRESHOLD, time: 0.12 },
    arcStep: (5 * Math.PI) / 180,
};
/** The outline of what a unit at (x, y) looking along `theta` lights, in order of angle; the unit itself is the apex. Rays go to every corner of the covers in range (and just past
 *  them), so the edges of the shadows are exact, and at regular steps in between for the round part. */
export function lampOutline(obstacles, x, y, theta, range) {
    const half = LAMP.fov / 2;
    const near = obstacles.filter((o) => Math.hypot(Math.max(o.x0 - x, 0, x - o.x1), Math.max(o.y0 - y, 0, y - o.y1)) < range);
    const angles = [];
    const steps = Math.ceil(LAMP.fov / LAMP.arcStep);
    for (let i = 0; i <= steps; i++)
        angles.push(-half + (LAMP.fov * i) / steps);
    for (const o of near)
        for (const [cx, cy] of [[o.x0, o.y0], [o.x1, o.y0], [o.x0, o.y1], [o.x1, o.y1]]) {
            const a = angleDiff(theta, Math.atan2(cy - y, cx - x));
            for (const b of [a - 2e-4, a + 2e-4])
                if (b > -half && b < half)
                    angles.push(b);
        }
    angles.sort((p, q) => p - q);
    return angles.map((a) => {
        const dx = Math.cos(theta + a), dy = Math.sin(theta + a);
        const t = nearestObstacle(near, x, y, dx, dy, range);
        const d = t === null ? range : Math.min(range, t + LAMP.intoCover);
        return { x: x + dx * d, y: y + dy * d };
    });
}
/** How bright the light is `d` metres from the unit (0..1), the same formula the light map uses. The Main's light beyond its sight is a band that is already dim where it begins. */
export function lampFalloff(d, range) {
    const near = 1 / (1 + (d / LAMP.reach) ** 2);
    const k = Math.min(1, Math.max(0, (range - d) / (range - LAMP.edge * VISION.range)));
    return near * k * k * (3 - 2 * k);
}
//# sourceMappingURL=lightfield.js.map