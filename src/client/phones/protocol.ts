/** What a phone and the host page say to each other. Only formats: no rules, no state, and nothing about the match that a phone may not know. Shared by both pages. */

export type Side = 0 | 1;
export type PhoneMode = 'pvn' | 'pvs' | 'pvp';
export const MODE_NAME: Record<PhoneMode, string> = { pvn: 'Player v NPC', pvs: 'Player v SLAI', pvp: 'Player v Player' };
export const TEAM_LABEL: readonly string[] = ['Green', 'Red'];
export const VIEW_TEXT: Record<string, string> = {
  all: 'Everything: the big screen shows the whole arena and all units, also yours.',
  shared: 'Shared sight: the big screen shows only what both teams see at that moment.',
};

/** Set by the host for each player. */
export interface Controls { side: 'left' | 'right'; size: 's' | 'm' | 'l'; turn: number }
export const DEFAULT_CONTROLS: Controls = { side: 'left', size: 'm', turn: 1 };
/** How fast the Main turns to where the stick points: a part of what the rules allow. */
export const TURN_RANGE = { min: 0.3, max: 1 } as const;
export function parseControls(v: unknown): Controls {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>, turn = Number(o.turn);
  return { side: o.side === 'right' ? 'right' : 'left', size: o.size === 's' || o.size === 'l' ? o.size : 'm', turn: Number.isFinite(turn) ? Math.min(TURN_RANGE.max, Math.max(TURN_RANGE.min, turn)) : 1 };
}

export const DOCTRINES = ['Defend', 'Press', 'Harass', 'Disengage'] as const;
export const FORMATIONS = ['Compact', 'Line', 'Spread'] as const;
export const ACTIVITIES = ['idle', 'moving', 'engaged', 'retreating'] as const;

// ------------------------------------------------------------------ phone -> host
/** Held controls: the whole state each time, so a lost or repeated one does no harm. `p`: a new number each time the stick is touched. `s`: where it
 *  points, clockwise from up in radians, and how far (0..1); null when nobody touches it or it rests in its middle. `r`: sprint. `f`: 0 nothing, 1 fire or swipe, 2 thrust. */
export interface HeldMessage { t: 'c'; n: number; p: number; s: [angle: number, power: number] | null; r: 0 | 1; f: 0 | 1 | 2 }
/** Things done once. `id` makes a repeat harmless. */
export type Act =
  | { k: 'switch' } | { k: 'reload' } | { k: 'stance'; v: 0 | 1 } | { k: 'squad'; v: number } | { k: 'assign'; v: number }
  | { k: 'ground'; x: number; y: number; rally: boolean } | { k: 'unit'; u: number }
  | { k: 'pick'; u: number; add: boolean } | { k: 'units'; u: number[]; add: boolean } | { k: 'none' }
  | { k: 'doctrine'; v: number } | { k: 'formation'; v: number } | { k: 'hold' } | { k: 'follow' } | { k: 'leader' } | { k: 'cancel' } | { k: 'surrender' };
export type ActMessage = Act & { t: 'a'; id: string };

// ------------------------------------------------------------------ host -> phone, about thirty times a second: the newest counts
/** Units are named by a number of this phone's own (`h`), never by the engine's: those count both teams' soldiers. Metres and radians. Health and shield in percent. */
export type OwnUnit = [h: number, main: 0 | 1, x: number, y: number, theta: number, hp: number, shield: number, sword: 0 | 1, squad: number];
export type SeenUnit = [h: number, main: 0 | 1, x: number, y: number, theta: number, hp: number, shield: number, sword: 0 | 1];
/** Where an enemy was last seen, and how many ticks ago. */
export type LastSeen = [x: number, y: number, main: 0 | 1, age: number];
export interface SquadState {
  /** members */ n: number; /** percent */ hp: number; /** DOCTRINES */ d: number; /** FORMATIONS */ f: number; /** ACTIVITIES */ a: number; /** some are blocked */ b: 0 | 1; /** leader's h */ l: number;
  /** where it was told to go */ to?: [number, number]; /** whom it follows */ fo?: number; /** it holds its place */ ho?: 1; /** rally point */ ra?: [number, number]; /** its target, only while in sight */ ta?: number;
}
export interface MainState {
  hp: number; hpMax: number; shield: number; shieldMax: number; sword: 0 | 1; mag: number; reserve: number; reloading: 0 | 1; strain: number; overload: number; offensive: 0 | 1;
  soldiers: number; wave: number; /** soldiers it would bring, as far as this team can know */ waveBase: number; kills: number; streak: 0 | 1 | 2; streakLeft: number; lastStand: number;
  /** sprint: 0 no, 1 sprinting; seconds left; seconds until it can again (0 = it can) */ run: 0 | 1; breath: number; rest: number;
}
export interface StateMessage {
  t: 's'; /** tick */ k: number; /** the last held controls that count */ c: number; m: MainState; u: OwnUnit[]; e: SeenUnit[]; l: LastSeen[]; q: (SquadState | 0)[];
  /** selected squad, selected units, waiting for: 0 nothing, 1 an ally to follow, 2 a leader */ s: number; p: number[]; w: 0 | 1 | 2;
  /** the supply crate: 1 there, 0 not there, -1 its place is not in sight */ g: -1 | 0 | 1;
  /** the stick: the number of the push that counts, and the heading that is "up" for it */ h: [push: number, heading: number];
}

// ------------------------------------------------------------------ host -> phone, must arrive
/** What the player's team saw or felt happen. */
export type Happening =
  | ['shot', x0: number, y0: number, x1: number, y1: number, main: 0 | 1, result: 'miss' | 'cover' | 'body' | 'shield' | 'ally']
  | ['hit', x: number, y: number, own: 0 | 1, shield: 0 | 1, damage: number, main: 0 | 1]
  | ['sword', x: number, y: number, theta: number, thrust: 0 | 1]
  | ['down', x: number, y: number, own: 0 | 1, main: 0 | 1]
  | ['bump', x: number, y: number]
  | ['overload', x: number, y: number, own: 0 | 1]
  | ['reloaded'] | ['heal', amount: number] | ['wave', soldiers: number] | ['streak', on: 0 | 1] | ['supply', what: 'there' | 'theirs'] | ['supply', what: 'mine', ammunition: number, soldiers: number, percent: number];
export type Rectangle = [x0: number, y0: number, x1: number, y1: number];
export type HostMessage =
  | { t: 'begin'; match: number; side: Side; size: [number, number]; zone: Rectangle; supply: [number, number]; controls: Controls }
  | { t: 'walls'; v: Rectangle[] }
  | { t: 'events'; v: Happening[] }
  | { t: 'done'; id: string }
  | { t: 'note'; text: string; kind: 'info' | 'warn' | 'bad' }
  | { t: 'controls'; controls: Controls }
  | { t: 'pause'; why: string }
  | { t: 'resume'; in: number }
  | { t: 'end'; result: 'win' | 'lose' | 'draw'; reason: string; seconds: number; stats: [label: string, value: number][] };

// ------------------------------------------------------------------ server -> phone
export interface RoomMessage {
  t: 'room'; stage: 'lobby' | 'match' | 'over'; mode: PhoneMode | null; match: number; team: Side; leader: boolean;
  players: ({ name: string; ready: boolean; online: boolean; leader: boolean } | null)[]; info: { map: string; view?: string; difficulty?: string };
}
export type ServerMessage = RoomMessage | { t: 'gone'; why: string } | { t: 'refused'; what: string; text: string } | { t: 'h' };
export type ToPhone = HostMessage | ServerMessage | StateMessage;

export const RELEASE_MS = 300;   // a phone that says nothing for so long has let go of its controls
export const HEARTBEAT_MS = 100; // so it says something this often
