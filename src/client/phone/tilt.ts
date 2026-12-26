/** Looking around by turning and tipping the phone. It moves the camera and nothing else: the Main never hears of it.
 *
 *  Browsers give a page the motion sensors only over https, and an iPhone only after a tap and a question. So every reason why it cannot work has a sentence of its own, and dragging with
 *  two fingers does the same job. */
import { shortWay } from '../cameras.js';

const rad = (d: number): number => (d * Math.PI) / 180;
export const TILT = {
  /** the look starts to move beyond this */ dead: rad(1.5),
  sensitivity: { min: 0.4, max: 2.5, start: 1.2 },
  /** seconds until the look has made up about two thirds of a movement */ smooth: { min: 0, max: 0.3, start: 0.08 },
  yaw: rad(110), pitch: rad(48),
  /** a phone without the sensor sends nothing: wait this long, in milliseconds */ patience: 1200,
} as const;
const limit = (v: number, r: { min: number; max: number; start: number }): number => (Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : r.start);
export interface TiltSettings { on: boolean; sensitivity: number; smooth: number }
export function parseTilt(v: unknown): TiltSettings {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>, n = (x: unknown): number => (typeof x === 'number' ? x : NaN);
  return { on: o.on === true, sensitivity: limit(n(o.sensitivity), TILT.sensitivity), smooth: limit(n(o.smooth), TILT.smooth) };
}

/** Which way the phone is held: `yaw` clockwise as seen from above, `pitch` up, from the browser's three angles and how far the screen is turned (both in degrees).
 *  The heading comes from the back of the phone and the upper edge of the screen together: upright one of them points ahead, lying flat the other, and in between both do. So it is steady
 *  however the phone is held, and the same in both landscape directions. */
export function attitude(alpha: number, beta: number, gamma: number, screen: number): { yaw: number; pitch: number } {
  const a = rad(alpha), b = rad(beta), g = rad(gamma), s = rad(screen), ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  // the columns of Rz(alpha) Rx(beta) Ry(gamma): the phone's right side, its top and its front, in east, north, up
  const x = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg], y = [-sa * cb, ca * cb, sb], z = [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg];
  const up = [0, 1, 2].map((i) => x[i] * Math.sin(s) + y[i] * Math.cos(s)), east = up[0] - z[0], north = up[1] - z[1];
  return { yaw: Math.atan2(east, north), pitch: Math.asin(Math.max(-1, Math.min(1, -z[2]))) };
}

const soft = (v: number, dead: number): number => Math.sign(v) * Math.max(0, Math.abs(v) - dead);
/** Turns attitudes into how far the camera looks aside and down, from where the phone was when it was centred. */
export class Tilt {
  settings: TiltSettings = parseTilt(null);
  private zero: { yaw: number; pitch: number } | null = null;
  private now: { yaw: number; pitch: number } | null = null;
  private yaw = 0; private down = 0;

  feel(a: { yaw: number; pitch: number }): void { this.now = a; this.zero ??= a; }
  /** The way the phone is held now is straight ahead. */
  centre(): void { this.zero = this.now; this.yaw = this.down = 0; }
  stop(): void { this.zero = this.now = null; this.yaw = this.down = 0; }
  get felt(): boolean { return this.now !== null; }
  /** Once a picture. */
  look(dt: number): { yaw: number; down: number } {
    const n = this.now, z = this.zero;
    if (n && z) {
      const q = this.settings.sensitivity, most = (v: number, m: number): number => Math.min(m, Math.max(-m, v)), k = this.settings.smooth > 0 ? 1 - Math.exp(-dt / this.settings.smooth) : 1;
      this.yaw += (most(soft(shortWay(n.yaw - z.yaw), TILT.dead) * q, TILT.yaw) - this.yaw) * k;
      this.down += (most(-soft(n.pitch - z.pitch, TILT.dead) * q, TILT.pitch) - this.down) * k;
    }
    return { yaw: this.yaw, down: this.down };
  }
}

export type TiltState = 'off' | 'asking' | 'waiting' | 'on' | 'insecure' | 'missing' | 'refused' | 'silent';
export const TILT_TEXT: Record<TiltState, string> = {
  off: '', asking: 'Your browser asks for permission …', waiting: 'Waiting for the sensor …', on: '',
  insecure: 'Tilting needs a secure address (https), which this one is not. Drag with two fingers instead.', missing: 'This browser gives no motion sensor. Drag with two fingers instead.',
  refused: 'The motion sensor was not allowed. Drag with two fingers, or allow it in the browser\'s settings for this page and try again.', silent: 'This device sends no motion data. Drag with two fingers instead.',
};
interface Asking { requestPermission?: () => Promise<string> }

/** The browser's side of it. `start` must be called from a tap. */
export class TiltSensor {
  state: TiltState = 'off';
  onState: () => void = () => {};
  private timer = 0;
  constructor(private readonly tilt: Tilt, private readonly w: Window = window) {}

  /** Why it cannot work here, known without asking anybody; null when it may. */
  get hopeless(): 'insecure' | 'missing' | null { return !this.w.isSecureContext ? 'insecure' : 'DeviceOrientationEvent' in this.w ? null : 'missing'; }
  private say(s: TiltState): void { this.state = s; this.onState(); }
  async start(): Promise<void> {
    if (this.state === 'on' || this.state === 'asking' || this.state === 'waiting') return;
    const no = this.hopeless;
    if (no) { this.say(no); return; }
    const kind = (this.w as unknown as { DeviceOrientationEvent: Asking }).DeviceOrientationEvent;
    if (kind.requestPermission) {
      this.say('asking');
      let answer = 'denied';
      try { answer = await kind.requestPermission(); } catch { /* the same as no */ }
      if ((this.state as TiltState) !== 'asking') return; // switched off meanwhile
      if (answer !== 'granted') { this.say('refused'); return; }
    }
    this.say('waiting');
    this.w.addEventListener('deviceorientation', this.hear);
    this.timer = this.w.setTimeout(() => { if (this.state === 'waiting') { this.end(); this.say('silent'); } }, TILT.patience);
  }
  stop(): void { this.end(); this.say('off'); }
  private end(): void { this.w.clearTimeout(this.timer); this.w.removeEventListener('deviceorientation', this.hear); this.tilt.stop(); }
  private readonly hear = (e: DeviceOrientationEvent): void => {
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    const turned = this.w.screen.orientation?.angle ?? (this.w as unknown as { orientation?: number }).orientation ?? 0;
    this.tilt.feel(attitude(e.alpha, e.beta, e.gamma, turned));
    if (this.state === 'waiting') this.say('on');
  };
}
