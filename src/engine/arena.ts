import { ARENA } from './constants.js';
import { circleRectPush, pointInRect, type Rect } from './geom.js';

export interface Zone extends Rect {}

export interface Arena {
  id: MapId;
  width: number;
  height: number;
  /** Solid, opaque, bullet-blocking rectangles (no transparent cover exists in v0.3). */
  obstacles: Rect[];
  mainSpawn: [{ x: number; y: number; theta: number }, { x: number; y: number; theta: number }];
  /** Faction-owned reinforcement areas, placed away from the opposing spawn (GDD 8.3). */
  zones: [Zone, Zone];
  supply: { x: number; y: number };
}

const mirror = (r: Rect): Rect => ({ x0: ARENA.width - r.x1, y0: r.y0, x1: ARENA.width - r.x0, y1: r.y1 });

/** Every map is mirrored left to right (so neither side has the better ground) and top to bottom, keeps the arena's size, spawns and reinforcement zones, and
 *  has its supply point in the open at the centre. `half` is the left half; `centre` lies across the middle line. */
interface MapSpec { name: string; about: string; half: [number, number, number, number][]; centre?: [number, number, number, number][] }
const MAPS = {
  crossroads: {
    name: 'Crossroads', about: 'Two central blocks and three lanes. The original map.',
    half: [[16, 27, 18, 33], [22, 10, 26, 14], [22, 46, 26, 50], [30, 24, 33, 36], [38, 6, 41, 16], [38, 44, 41, 54]],
    centre: [[44, 12, 56, 21], [44, 39, 56, 48]],
  },
  plains: {
    name: 'Plains', about: 'Little cover, long lines of sight: numbers and spacing decide.',
    half: [[17, 28, 19, 32], [29, 14, 32, 17], [29, 43, 32, 46], [41, 27, 43, 33]],
    centre: [[48, 12, 52, 15], [48, 45, 52, 48]],
  },
  corridors: {
    name: 'Corridors', about: 'Three long lanes with few gaps between them: whoever changes lane surprises.',
    half: [[17, 27, 19, 33], [23, 19, 35, 21], [23, 39, 35, 41], [40, 19, 47, 21], [40, 39, 47, 41], [28, 7, 31, 11], [28, 49, 31, 53], [34, 28, 37, 32]],
  },
  courtyard: {
    name: 'Courtyard', about: 'The supply lies in a walled court with four gates.',
    half: [[16, 27, 18, 33], [24, 8, 28, 12], [24, 48, 28, 52], [28, 22, 30, 27], [28, 33, 30, 38], [38, 16, 40, 26], [38, 34, 40, 44], [40, 16, 46, 18], [40, 42, 46, 44]],
  },
  ruins: {
    name: 'Ruins', about: 'Many small blocks: cover everywhere, no clean line of fire.',
    half: [[17, 28, 19, 32], [18, 15, 21, 18], [18, 42, 21, 45], [27, 23, 30, 26], [27, 34, 30, 37], [27, 5, 30, 8], [27, 52, 30, 55], [35, 12, 38, 16], [35, 44, 38, 48], [38, 28, 40, 32],
      [44, 19, 47, 22], [44, 38, 47, 41], [44, 4, 47, 8], [44, 52, 47, 56]],
  },
  bastion: {
    name: 'Bastion', about: 'Strong walls around each base; the way in is narrow.',
    half: [[16, 19, 18, 26], [16, 34, 18, 41], [25, 28, 27, 32], [30, 9, 32, 22], [30, 38, 32, 51], [40, 24, 42, 36]],
    centre: [[46, 9, 54, 12], [46, 48, 54, 51]],
  },
} satisfies Record<string, MapSpec>;
export type MapId = keyof typeof MAPS;
export const MAP_IDS = Object.keys(MAPS) as MapId[];
export const DEFAULT_MAP: MapId = 'crossroads';
export const mapName = (id: MapId): string => MAPS[id].name;
export const mapAbout = (id: MapId): string => MAPS[id].about;
/** The map a menu choice, a file or a command line names; anything unknown is the default map. */
export const parseMap = (v: string | null | undefined): MapId => (MAP_IDS.includes(v as MapId) ? (v as MapId) : DEFAULT_MAP);
/** The map 'random' stands for: a function of the seed, so the same seed is the same match. */
export const randomMap = (seed: number): MapId => MAP_IDS[(Math.imul((seed >>> 0) ^ 0x9e3779b9, 0x85ebca6b) >>> 8) % MAP_IDS.length];

export function makeArena(id: MapId = DEFAULT_MAP): Arena {
  const spec: MapSpec = MAPS[id];
  const rect = ([x0, y0, x1, y1]: [number, number, number, number]): Rect => ({ x0, y0, x1, y1 });
  const half = spec.half.map(rect);
  const obstacles: Rect[] = [...half, ...half.map(mirror), ...(spec.centre ?? []).map(rect)];
  return {
    id,
    width: ARENA.width,
    height: ARENA.height,
    obstacles,
    mainSpawn: [
      { x: 8, y: 30, theta: 0 },
      { x: ARENA.width - 8, y: 30, theta: Math.PI },
    ],
    zones: [
      { x0: 3, y0: 6, x1: 13, y1: 54 },
      { x0: ARENA.width - 13, y0: 6, x1: ARENA.width - 3, y1: 54 },
    ],
    supply: { x: ARENA.width / 2, y: ARENA.height / 2 },
  };
}

/** True when a circle fits inside the arena without touching solid cover. */
export function isFree(arena: Arena, x: number, y: number, r: number): boolean {
  if (x < r || y < r || x > arena.width - r || y > arena.height - r) return false;
  for (const o of arena.obstacles) {
    if (circleRectPush(x, y, r, o)) return false;
  }
  return true;
}

export function inZone(z: Zone, x: number, y: number): boolean {
  return pointInRect(x, y, z);
}
