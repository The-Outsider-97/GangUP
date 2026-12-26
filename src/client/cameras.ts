/** The cameras a player can choose, and whom they follow. Pure; the computer and the phone use the same file. A camera only decides from where the picture is drawn: what may be in it is
 *  decided elsewhere (`MatchView` on the computer, `feed.ts` for a phone), so none of them can show more than another. */
export type CameraView = 'global' | 'follow' | 'fixed' | 'first';
export const CAMERA_VIEWS: readonly CameraView[] = ['global', 'follow', 'fixed', 'first'];
export const CAMERA_LABEL: Record<CameraView, string> = { global: 'Whole arena', follow: 'Follow and turn', fixed: 'Follow, no turning', first: 'First person' };
export const parseCamera = (v: unknown, otherwise: CameraView = 'follow'): CameraView => (CAMERA_VIEWS.includes(v as CameraView) ? (v as CameraView) : otherwise);
/** In a flat picture there is no first person: it follows and turns instead. */
export const flatView = (v: CameraView): Exclude<CameraView, 'first'> => (v === 'first' ? 'follow' : v);

/** Seconds a camera takes from one view, or one unit, to the next. */
export const GLIDE = 0.55;
export const ease = (k: number): number => k * k * (3 - 2 * k);
export const shortWay = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** Which soldier the camera is with; none means the Main. It holds a number and nothing else: no order is given, and the units it is asked to choose from are the player's own. */
export class Tail {
  private id: number | null = null;
  get soldier(): number | null { return this.id; }

  /** Follow one of these soldiers: the wanted one, or the first of them. False when there is none. */
  follow(own: readonly number[], wanted?: number): boolean {
    if (!own.length || (wanted !== undefined && !own.includes(wanted))) return false;
    this.id = wanted ?? own[0];
    return true;
  }
  /** The next (1) or previous (-1) living soldier. */
  step(own: readonly number[], by: 1 | -1): boolean {
    if (!own.length) return false;
    const at = this.id === null ? -1 : own.indexOf(this.id);
    this.id = at < 0 ? own[by > 0 ? 0 : own.length - 1] : own[(at + by + own.length) % own.length];
    return true;
  }
  /** Back to the Main; false when it was there already. */
  home(): boolean { const was = this.id !== null; this.id = null; return was; }
  /** To be asked before every picture: true when the soldier has just fallen, and the camera goes back to the Main. */
  lost(own: readonly number[]): boolean { return this.id !== null && !own.includes(this.id) && this.home(); }
}

/** Where on the edge of a picture an arrow has to stand to point in the direction (dx, dy) from its middle. */
export function edgePoint(w: number, h: number, dx: number, dy: number, inset: { x: number; top: number; bottom: number }): { x: number; y: number; angle: number } {
  const cx = w / 2, cy = (inset.top + h - inset.bottom) / 2, rx = Math.max(1, w / 2 - inset.x), ry = Math.max(1, (h - inset.top - inset.bottom) / 2), l = Math.hypot(dx, dy) || 1;
  const k = Math.min(rx / Math.max(1e-6, Math.abs(dx / l)), ry / Math.max(1e-6, Math.abs(dy / l)));
  return { x: cx + (dx / l) * k, y: cy + (dy / l) * k, angle: Math.atan2(dy, dx) };
}
/** An arrow at the edge of a picture, with a word beside it: where the player's Main is. */
export function drawPointer(c: CanvasRenderingContext2D, p: { x: number; y: number; angle: number }, colour: string, words: string, hp: number): void {
  c.save();
  c.translate(p.x, p.y);
  c.save();
  c.rotate(p.angle);
  c.fillStyle = colour; c.strokeStyle = 'rgba(0,0,0,.8)'; c.lineWidth = 3;
  c.beginPath(); c.moveTo(13, 0); c.lineTo(-6, -9); c.lineTo(-2, 0); c.lineTo(-6, 9); c.closePath(); c.stroke(); c.fill();
  c.restore();
  const x = -Math.cos(p.angle) * 30, y = -Math.sin(p.angle) * 22;
  c.font = '700 11px system-ui, sans-serif'; c.textAlign = 'center'; c.lineWidth = 3;
  c.strokeText(words, x, y + 4); c.fillText(words, x, y + 4);
  c.fillStyle = 'rgba(0,0,0,.7)'; c.fillRect(x - 17, y + 8, 34, 5);
  c.fillStyle = hp > 0.5 ? '#4ade80' : hp > 0.25 ? '#facc15' : '#f87171'; c.fillRect(x - 16, y + 9, 32 * Math.max(0, Math.min(1, hp)), 3);
  c.restore();
}
