/** Which containers fill a map's cover rectangles. The models are never stretched: a rectangle is split into footprints of the sizes there are, exactly, or the caller is told that
 *  it cannot be done. */
import type { Rect } from '../../engine/geom.js';

export interface Size { w: number; l: number }
/** One container: its size, the middle of its footprint in game coordinates, and whether it lies across (turned a quarter). */
export interface Placed extends Size { x: number; y: number; across: boolean }

export function containerSizes(models: Record<string, unknown>): Size[] {
  return Object.keys(models).flatMap((k) => { const m = /^container_(\d+)x(\d+)$/.exec(k); return m ? [{ w: Number(m[1]), l: Number(m[2]) }] : []; });
}

/** Lengths that add up to `total`, longest first, or null. */
function split(total: number, lengths: number[]): number[] | null {
  if (total === 0) return [];
  for (const l of lengths) if (l <= total) { const rest = split(total - l, lengths); if (rest) return [l, ...rest]; }
  return null;
}

/** Rows of containers side by side that fill the rectangle, or null when these sizes cannot. */
export function fill(r: Rect, sizes: readonly Size[]): Placed[] | null {
  const W = r.x1 - r.x0, H = r.y1 - r.y0;
  let best: Placed[] | null = null;
  for (const across of H >= W ? [false, true] : [true, false]) {
    const deep = across ? H : W, long = across ? W : H;
    for (const w of [...new Set(sizes.map((s) => s.w))].sort((a, b) => b - a)) {
      if (deep % w) continue;
      const run = split(long, sizes.filter((s) => s.w === w).map((s) => s.l).sort((a, b) => b - a));
      if (!run || (best && best.length <= run.length * (deep / w))) continue;
      best = [];
      for (let row = 0; row < deep / w; row++) {
        let at = 0;
        for (const l of run) {
          const u = at + l / 2, v = (row + 0.5) * w;
          best.push({ w, l, across, x: r.x0 + (across ? u : v), y: r.y0 + (across ? v : u) });
          at += l;
        }
      }
    }
    if (best) return best;
  }
  return best;
}
