export type Quality = 'low' | 'medium' | 'high' | 'phone';
export const QUALITIES: readonly Quality[] = ['low', 'medium', 'high'];
export const parseQuality = (v: unknown): Quality => (QUALITIES.includes(v as Quality) ? (v as Quality) : 'medium');
/** The lights themselves are never thinned out, since they show what the team sees; what changes is how finely they and the picture are drawn. */
export const QUALITY: Record<Quality, { pixels: number; light: number; soft: boolean; far: number; antialias: boolean }> = {
  phone: { pixels: 1, light: 8, soft: false, far: 5, antialias: false },         // the phone page's first person; not a choice in the menu
  low: { pixels: 0.75, light: 10, soft: false, far: 7, antialias: false },        // drawn at three quarters of the resolution
  medium: { pixels: 1, light: 16, soft: true, far: 14, antialias: true },        // `far`: metres from the camera at which the simple models take over
  high: { pixels: 2, light: 24, soft: true, far: 24, antialias: true },          // up to the screen's own pixel density
};
