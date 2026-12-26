/** Where things are in 3D, and the little matrix arithmetic the 3D view needs. The game's plane is x to the right, y down, angles clockwise; the models' world has its
 *  origin in the middle of the arena, +Z up, and units that face -Y. Every conversion between the two is here, so no other file needs to know both. */
import { ARENA } from '../../engine/constants.js';

export type Vec3 = [number, number, number];
export type Mat4 = Float32Array; // column-major, as WebGL wants it
export type Quat = [number, number, number, number]; // x, y, z, w

export const toWorld3 = (x: number, y: number, z = 0): Vec3 => [x - ARENA.width / 2, ARENA.height / 2 - y, z];
export const toGame = (wx: number, wy: number): { x: number; y: number } => ({ x: wx + ARENA.width / 2, y: ARENA.height / 2 - wy });
/** The turn about +Z that makes a model, which faces -Y, look along the game angle `theta`. */
export const yawOf = (theta: number): number => Math.PI / 2 - theta;
/** The direction of the game angle `theta` on the ground of the 3D world. */
export const headingOf = (theta: number): [number, number] => [Math.cos(theta), -Math.sin(theta)];

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function normalise(a: Vec3): Vec3 { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
export function perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2), m = new Float32Array(16);
  m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = (2 * far * near) / (near - far);
  return m;
}
export function lookAt(eye: Vec3, target: Vec3, up: Vec3 = [0, 0, 1]): Mat4 {
  const f = normalise(sub(target, eye)), s = normalise(cross(f, up)), u = cross(s, f);
  return new Float32Array([s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0, -dot(s, eye), -dot(u, eye), dot(f, eye), 1]);
}
export function project(m: Mat4, p: Vec3): [number, number, number, number] {
  const g = (r: number): number => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r];
  return [g(0), g(1), g(2), g(3)];
}
/** Position and rotation to a matrix, with one scale for all axes. */
export function rigid(p: ArrayLike<number>, q: ArrayLike<number>, scale = 1): Mat4 {
  const [x, y, z, w] = [q[0], q[1], q[2], q[3]], k = scale;
  return new Float32Array([
    (1 - 2 * (y * y + z * z)) * k, 2 * (x * y + z * w) * k, 2 * (x * z - y * w) * k, 0,
    2 * (x * y - z * w) * k, (1 - 2 * (x * x + z * z)) * k, 2 * (y * z + x * w) * k, 0,
    2 * (x * z + y * w) * k, 2 * (y * z - x * w) * k, (1 - 2 * (x * x + y * y)) * k, 0,
    p[0], p[1], p[2], 1]);
}
/** The inverse of a matrix made of a turn, one scale and a move. */
export function invertRigid(m: Mat4): Mat4 {
  const k = 1 / (m[0] * m[0] + m[1] * m[1] + m[2] * m[2]), o = new Float32Array(16);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[c * 4 + r] = m[r * 4 + c] * k;
  for (let r = 0; r < 3; r++) o[12 + r] = -(o[r] * m[12] + o[4 + r] * m[13] + o[8 + r] * m[14]);
  o[15] = 1;
  return o;
}
export function qmul(a: Quat, b: Quat): Quat {
  return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}
export const about = (axis: 0 | 1 | 2, angle: number): Quat => { const q: Quat = [0, 0, 0, Math.cos(angle / 2)]; q[axis] = Math.sin(angle / 2); return q; };
export function slerp(a: Quat, b: Quat, k: number): Quat {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = d < 0 ? -1 : 1; d *= s;
  let u = 1 - k, v = k * s;
  if (d < 0.9995) { const t = Math.acos(d), n = Math.sin(t); u = Math.sin((1 - k) * t) / n; v = (Math.sin(k * t) / n) * s; }
  const q: Quat = [a[0] * u + b[0] * v, a[1] * u + b[1] * v, a[2] * u + b[2] * v, a[3] * u + b[3] * v];
  const l = Math.hypot(...q) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}
/** Whether a ball around `p` can be in the picture. */
export function inView(m: Mat4, p: Vec3, r: number): boolean {
  for (let i = 0; i < 3; i++) for (const s of [1, -1]) {
    if (i === 2 && s === -1) continue; // everything there is lies before the far plane
    const a = m[3] + s * m[i], b = m[7] + s * m[4 + i], c = m[11] + s * m[8 + i], d = m[15] + s * m[12 + i];
    if (a * p[0] + b * p[1] + c * p[2] + d < -r * Math.hypot(a, b, c)) return false;
  }
  return true;
}
