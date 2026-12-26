/** Looking around by turning and tipping the phone. It moves the camera and nothing else: the Main never hears of it.
 *
 *  Browsers give a page the motion sensors only over https, and an iPhone only after a tap and a question. So every reason why it cannot work has a sentence of its own, and dragging with
 *  two fingers does the same job. */
import { shortWay } from '../cameras.js';
const rad = (d) => (d * Math.PI) / 180;
export const TILT = {
    /** the look starts to move beyond this */ dead: rad(1.5),
    sensitivity: { min: 0.4, max: 2.5, start: 1.2 },
    /** seconds until the look has made up about two thirds of a movement */ smooth: { min: 0, max: 0.3, start: 0.08 },
    yaw: rad(110), pitch: rad(48),
    /** a phone without the sensor sends nothing: wait this long, in milliseconds */ patience: 1200,
};
const limit = (v, r) => (Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : r.start);
export function parseTilt(v) {
    const o = (typeof v === 'object' && v !== null ? v : {}), n = (x) => (typeof x === 'number' ? x : NaN);
    return { on: o.on === true, sensitivity: limit(n(o.sensitivity), TILT.sensitivity), smooth: limit(n(o.smooth), TILT.smooth) };
}
/** Which way the phone is held: `yaw` clockwise as seen from above, `pitch` up, from the browser's three angles and how far the screen is turned (both in degrees).
 *  The heading comes from the back of the phone and the upper edge of the screen together: upright one of them points ahead, lying flat the other, and in between both do. So it is steady
 *  however the phone is held, and the same in both landscape directions. */
export function attitude(alpha, beta, gamma, screen) {
    const a = rad(alpha), b = rad(beta), g = rad(gamma), s = rad(screen), ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
    // the columns of Rz(alpha) Rx(beta) Ry(gamma): the phone's right side, its top and its front, in east, north, up
    const x = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg], y = [-sa * cb, ca * cb, sb], z = [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg];
    const up = [0, 1, 2].map((i) => x[i] * Math.sin(s) + y[i] * Math.cos(s)), east = up[0] - z[0], north = up[1] - z[1];
    return { yaw: Math.atan2(east, north), pitch: Math.asin(Math.max(-1, Math.min(1, -z[2]))) };
}
const soft = (v, dead) => Math.sign(v) * Math.max(0, Math.abs(v) - dead);
/** Turns attitudes into how far the camera looks aside and down, from where the phone was when it was centred. */
export class Tilt {
    settings = parseTilt(null);
    zero = null;
    now = null;
    yaw = 0;
    down = 0;
    feel(a) { this.now = a; this.zero ??= a; }
    /** The way the phone is held now is straight ahead. */
    centre() { this.zero = this.now; this.yaw = this.down = 0; }
    stop() { this.zero = this.now = null; this.yaw = this.down = 0; }
    get felt() { return this.now !== null; }
    /** Once a picture. */
    look(dt) {
        const n = this.now, z = this.zero;
        if (n && z) {
            const q = this.settings.sensitivity, most = (v, m) => Math.min(m, Math.max(-m, v)), k = this.settings.smooth > 0 ? 1 - Math.exp(-dt / this.settings.smooth) : 1;
            this.yaw += (most(soft(shortWay(n.yaw - z.yaw), TILT.dead) * q, TILT.yaw) - this.yaw) * k;
            this.down += (most(-soft(n.pitch - z.pitch, TILT.dead) * q, TILT.pitch) - this.down) * k;
        }
        return { yaw: this.yaw, down: this.down };
    }
}
export const TILT_TEXT = {
    off: '', asking: 'Your browser asks for permission …', waiting: 'Waiting for the sensor …', on: '',
    insecure: 'Tilting needs a secure address (https), which this one is not. Drag with two fingers instead.', missing: 'This browser gives no motion sensor. Drag with two fingers instead.',
    refused: 'The motion sensor was not allowed. Drag with two fingers, or allow it in the browser\'s settings for this page and try again.', silent: 'This device sends no motion data. Drag with two fingers instead.',
};
/** The browser's side of it. `start` must be called from a tap. */
export class TiltSensor {
    tilt;
    w;
    state = 'off';
    onState = () => { };
    timer = 0;
    constructor(tilt, w = window) {
        this.tilt = tilt;
        this.w = w;
    }
    /** Why it cannot work here, known without asking anybody; null when it may. */
    get hopeless() { return !this.w.isSecureContext ? 'insecure' : 'DeviceOrientationEvent' in this.w ? null : 'missing'; }
    say(s) { this.state = s; this.onState(); }
    async start() {
        if (this.state === 'on' || this.state === 'asking' || this.state === 'waiting')
            return;
        const no = this.hopeless;
        if (no) {
            this.say(no);
            return;
        }
        const kind = this.w.DeviceOrientationEvent;
        if (kind.requestPermission) {
            this.say('asking');
            let answer = 'denied';
            try {
                answer = await kind.requestPermission();
            }
            catch { /* the same as no */ }
            if (this.state !== 'asking')
                return; // switched off meanwhile
            if (answer !== 'granted') {
                this.say('refused');
                return;
            }
        }
        this.say('waiting');
        this.w.addEventListener('deviceorientation', this.hear);
        this.timer = this.w.setTimeout(() => { if (this.state === 'waiting') {
            this.end();
            this.say('silent');
        } }, TILT.patience);
    }
    stop() { this.end(); this.say('off'); }
    end() { this.w.clearTimeout(this.timer); this.w.removeEventListener('deviceorientation', this.hear); this.tilt.stop(); }
    hear = (e) => {
        if (e.alpha === null || e.beta === null || e.gamma === null)
            return;
        const turned = this.w.screen.orientation?.angle ?? this.w.orientation ?? 0;
        this.tilt.feel(attitude(e.alpha, e.beta, e.gamma, turned));
        if (this.state === 'waiting')
            this.say('on');
    };
}
//# sourceMappingURL=tilt.js.map