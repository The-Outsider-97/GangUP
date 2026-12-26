import { RULES } from './constants.js';
import { MAP_IDS, type MapId } from './arena.js';
import { Match, humansOf, type ReplayRecord } from './match.js';
import type { Command, Team } from './types.js';

/**
 * Reads the replays the game saves. Version 1 (one person, or none) and version 2 (two people) differ only in `config.humanTeams`. `config.rules`
 * says which rules were played by; a replay without it is played by the rules of its time.
 *
 * A replay holds what people did. A match between two people therefore plays again exactly, and so does one against the scripted opponent when the caller lets the same
 * scripted director decide again (`everyTick`). SLAI's answers are not recorded: such a match cannot be repeated from the file alone.
 */
export const REPLAY_VERSIONS: readonly number[] = [1, 2];
const ACTIONS = ['fire', 'swipe', 'thrust', 'reload', 'switch'] as const;
type Action = (typeof ACTIONS)[number];

const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTeam = (v: unknown): v is Team => v === 0 || v === 1;

/** Check a saved replay. Throws an Error that says what is wrong. */
export function readReplay(source: unknown): ReplayRecord {
  const r = typeof source === 'string' ? (JSON.parse(source) as unknown) : source;
  if (!object(r) || !REPLAY_VERSIONS.includes(r.version as number)) throw new Error('not a GangUP replay, or from a newer version');
  const c = r.config;
  if (!Number.isInteger(r.seed) || !object(c) || !(c.humanTeam === null || isTeam(c.humanTeam))) throw new Error('the replay has no valid settings');
  if (c.humanTeams !== undefined && !(Array.isArray(c.humanTeams) && c.humanTeams.every(isTeam))) throw new Error('the replay names an unknown team');
  if (c.map !== undefined && !MAP_IDS.includes(c.map as MapId)) throw new Error('the replay is of an unknown map');
  if (c.rules !== undefined && !(Number.isInteger(c.rules) && (c.rules as number) >= 1 && (c.rules as number) <= RULES)) throw new Error('the replay is from a newer version');
  if (!Array.isArray(r.inputs)) throw new Error('the replay has no inputs');
  const humans = humansOf(c as unknown as ReplayRecord['config']);
  let last = 0;
  for (const i of r.inputs as unknown[]) {
    if (!object(i) || !Number.isInteger(i.tick) || (i.tick as number) < last || !isTeam(i.team) || !humans.includes(i.team)) throw new Error('the replay holds an input that no player can have given');
    last = i.tick as number;
    if (!(i.kind === 'act' ? ACTIONS.includes(i.data as Action) : (i.kind === 'cmd' || i.kind === 'ctl') && object(i.data))) throw new Error('the replay holds an unknown input');
  }
  return r as unknown as ReplayRecord;
}

/** The match of a replay before its first tick. */
export function replayMatch(r: ReplayRecord): Match {
  return new Match({ seed: r.seed, humanTeam: r.config.humanTeam, humanTeams: r.config.humanTeams, episodeId: r.config.episodeId, map: r.config.map, rules: r.config.rules ?? 1 });
}

/** Play a replay to where it was saved, normally the end of the match (or up to `maxTicks`). `everyTick` runs before each tick: directors of teams that no person plays. */
export function playReplay(source: unknown, opts: { maxTicks?: number; everyTick?: (m: Match) => void; match?: Match } = {}): Match {
  const r = readReplay(source), m = opts.match ?? replayMatch(r);
  const end = r.events?.find((e) => e.type === 'end')?.tick ?? r.inputs[r.inputs.length - 1]?.tick ?? 0; // a replay saved before the end stops at its last input
  const max = opts.maxTicks ?? end + 1;
  let i = 0;
  while (!m.result.over && m.tick < max) {
    for (; i < r.inputs.length && r.inputs[i].tick <= m.tick; i++) {
      const { team, kind, data } = r.inputs[i];
      if (kind === 'ctl') { const d = data as { throttle: number; turn: number; sprint?: boolean }; m.setControls(team, d.throttle, d.turn, d.sprint === true); }
      else if (kind === 'act') m.mainAction(team, data as Action);
      else m.submit({ source: 'human', team, cmd: data as Command, issuedAt: m.tick });
    }
    opts.everyTick?.(m);
    m.step();
  }
  return m;
}
