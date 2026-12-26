/** Choices of this browser (view, light, map ...). A private window may refuse storage: then the defaults hold and nothing is remembered. */
export const load = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
export const save = (k: string, v: string): void => { try { localStorage.setItem(k, v); } catch { /* not remembered */ } };
export const loadNumber = (k: string, fallback: number): number => { const v = load(k), n = v === null ? NaN : Number(v); return Number.isFinite(n) ? n : fallback; };
