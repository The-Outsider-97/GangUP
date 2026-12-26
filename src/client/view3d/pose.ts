/** How a unit's parts stand at this moment: read from the unit's public state (weapon, speed, reload, last blow), never written back. The poses themselves come with the models. */
import { RIFLE, SWORD } from '../../engine/constants.js';
import type { Actor } from '../../engine/types.js';
import type { ModelDef, Trs } from './models.js';
import { Spring } from './spring.js';
import { about, multiply, qmul, rigid, slerp, toWorld3, yawOf, type Mat4, type Quat } from './space.js';

const SWING = Math.round(SWORD.cooldown * 0.6); // ticks a blow is seen
const ease = (k: number): number => k * k * (3 - 2 * k);
const clamp01 = (k: number): number => Math.min(1, Math.max(0, k));

/** How far a unit rocks, in radians: away from a hit, back from its own shot, into its own blow. */
export const ROCK = { hit: 0.085, recoil: 0.04, lunge: 0.05, most: 0.11 } as const;

/** What has to be remembered between frames of one unit. */
export class UnitMotion {
  private roll = 0;
  private sword = 0; // 0 rifle up, 1 swords drawn
  private kick = 0;
  private x: number | null = null; private y = 0;
  constructor(private readonly wheelRadius: number) {}

  private drop = 0;
  /** How far below level the barrel has to point for a mark at this height and distance: follows quickly, without a jump when something crosses the line. */
  lower(muzzle: number, z: number, distance: number, dt: number): number {
    this.drop += (Math.atan2(muzzle - z, Math.max(0.3, distance)) - this.drop) * (1 - Math.exp(-dt / 0.05));
    return this.drop;
  }

  readonly rock = new Spring(ROCK.most);
  /** 0..1: how far the rifle is still thrown back by the last shot. */
  get recoil(): number { return this.kick; }
  fired(): void { this.kick = 1; }

  step(a: Actor, dt: number): void {
    if (this.x !== null) {
      const along = (a.x - this.x) * Math.cos(a.theta) + (a.y - this.y) * Math.sin(a.theta);
      if (Math.abs(along) < 2) this.roll = (this.roll + along / this.wheelRadius) % (Math.PI * 2);
    }
    this.x = a.x; this.y = a.y;
    const want = a.mode === 'sword' ? 1 : 0;
    this.sword += Math.sign(want - this.sword) * Math.min(Math.abs(want - this.sword), dt / 0.25);
    this.rock.step(dt);
    this.kick = Math.max(0, this.kick - dt / 0.12);
  }

  /** One matrix per moving part, in the world; index 0 is the unit itself. `aim` is the turret's angle to the hull, `down` how far its barrel points below level; `room`
   *  (0..1) is how far the swords may stand out while they rest, so that they do not stick into whoever or whatever is close. A blow always goes all the way. `lean`:
   *  how far the unit rocks (radians) in the direction of `rock`. */
  matrices(def: ModelDef, a: Actor, tick: number, scale: number, room = 1, down = 0, aim = 0, lean = 0): Mat4[] {
    // the lean is a turn about a level axis across the push, at the point where the wheel stands
    const r = Math.hypot(this.rock.x, this.rock.y), s = Math.sin(lean / 2);
    const tilt: Quat = lean > 0 && r > 0 ? [(this.rock.y / r) * s, (this.rock.x / r) * s, 0, Math.cos(lean / 2)] : [0, 0, 0, 1];
    const root = rigid(toWorld3(a.x, a.y), qmul(tilt, about(2, yawOf(a.theta))), scale);
    const out: Mat4[] = [root];
    const age = tick - a.lastSwordAttempt;
    const swing = a.mode === 'sword' && age >= 0 && age < SWING ? Math.sin((Math.PI * age) / SWING) : 0;
    const reload = a.reloadEnd > tick ? clamp01(Math.min((a.reloadEnd - tick) / 12, (tick - (a.reloadEnd - RIFLE[a.kind].reload)) / 12)) : 0;
    const { gun, sword, swing: blow } = def.poses;
    def.nodes.forEach((n, i) => {
      let t: Trs = gun[i];
      const drawn = ease(this.sword) * (n.name.startsWith('gun') ? 1 : room);
      if (drawn > 0) t = mix(t, sword[i], drawn);
      if (swing > 0) t = mix(t, blow[i], swing);
      let q: Quat = [t[3], t[4], t[5], t[6]];
      let p: number[] = t;
      if (n.name === 'wheel') q = qmul(about(0, this.roll), q);
      else if (n.name === 'gun') q = qmul(about(2, aim * (1 - this.sword)), q);
      else if (n.name === 'gun_pitch') {
        q = qmul(q, about(0, reload * 0.5 + down * (1 - this.sword))); // the barrel drops while the magazine is changed
        if (this.kick > 0) p = [t[0], t[1] + 0.05 * this.kick, t[2]];
      }
      out.push(multiply(out[n.parent + 1], rigid(p, q)));
    });
    return out;
  }
}

function mix(a: Trs, b: Trs, k: number): Trs {
  const q = slerp([a[3], a[4], a[5], a[6]], [b[3], b[4], b[5], b[6]], k);
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, ...q];
}
