/**
 * Headless match runner: scripted-vs-scripted or SLAI-vs-scripted self-play for balance, regression and
 * training-data collection (GDD 18.2).
 *
 *   tsx src/tools/headless.ts --matches 20 --max-sec 600 --mode baseline
 *   tsx src/tools/headless.ts --matches 10 --mode slai --url http://127.0.0.1:8765 --log data/obs.jsonl
 *
 * Modes: baseline (scripted vs scripted), slai (SLAI vs scripted, sides alternate), selfplay (SLAI vs SLAI; both teams are
 * separate episodes). `--url-green` / `--url-red` send a team to a different SLAI service (policy-vs-policy matches);
 * `--map` plays on another map (`all`: each in turn, `random`: by seed).
 * `--json file` appends one summary line per match (machine-readable, for the learning experiments).
 */
import { RULES, type Rules } from '../engine/constants.js';
import { AIDirector, recordControllers, type DecisionRecord } from '../ai/director.js';
import { newEpisodeId } from '../ai/episode.js';
import { DEFAULT_MAP, MAP_IDS, parseMap, randomMap, type MapId } from '../engine/arena.js';
import { Match } from '../engine/match.js';
import { NavGrid } from '../engine/pathfinding.js';
import type { Team } from '../engine/types.js';
import * as fs from 'node:fs';

function arg(name: string, def: string): string {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

export interface MatchSummary {
  seed: number;
  map: MapId;
  winner: Team | null;
  reason: string;
  seconds: number;
  timedOut: boolean;
  soldiers: [number, number];
  spawned: [number, number];
  mainHp: [number, number];
  streaks: [number, number];
  kills: [number, number];
}

export async function runMatch(opts: {
  seed: number;
  maxSec: number;
  modes: ['slai' | 'baseline', 'slai' | 'baseline'];
  url: string;
  /** per-team service override (policy-vs-policy matches); defaults to `url` */
  urls?: [string, string];
  difficulty: 'easy' | 'normal' | 'hard';
  onDecision?: (r: DecisionRecord) => void;
  swapped?: boolean;
  /** as the browser uses (400) to measure the real fallback rate; generous by default so that a busy machine does not change results */
  deadlineMs?: number;
  /** report the finished episode to SLAI so it learns from it (default true; --no-learn keeps its profile untouched, e.g. for benchmarks) */
  learn?: boolean;
  map?: MapId;
  /** older rules, to compare with (default: the present ones) */
  rules?: Rules;
}): Promise<{ summary: MatchSummary; match: Match; directors: AIDirector[] }> {
  const m = new Match({ seed: opts.seed, humanTeam: null, episodeId: newEpisodeId(), map: opts.map, rules: opts.rules });
  const directors = ([0, 1] as Team[]).map((t) => {
    const d = new AIDirector(t, { difficulty: opts.difficulty, mode: opts.modes[t], baseUrl: opts.urls?.[t] ?? opts.url, deadlineMs: opts.deadlineMs ?? 1500,
      stagger: t === 1 && opts.modes[0] === 'slai' && opts.modes[1] === 'slai' ? 0.5 : 0 });
    d.attach(m);
    if (opts.onDecision) d.onDecision = opts.onDecision;
    return d;
  });
  const maxTicks = Math.round(opts.maxSec * 60);
  while (!m.result.over && m.tick < maxTicks) {
    for (const d of directors) if (d.due(m)) await d.decideNow(m);
    m.step();
  }
  const timedOut = !m.result.over;
  recordControllers(m, directors);
  // finalize the episode for every SLAI-controlled team; a timed-out match has no winner and is reported as truncated
  if (opts.learn !== false) for (const d of directors) await d.finish(m, 4000, { truncated: timedOut });
  const kills: [number, number] = [0, 0];
  for (const a of m.actors.values()) if (a.kind === 'main') kills[a.team] = a.stats.kills;
  return {
    match: m,
    directors,
    summary: {
      seed: opts.seed,
      map: m.arena.id,
      winner: m.result.winner,
      reason: timedOut ? 'timeout' : m.result.reason,
      seconds: (timedOut ? m.tick : m.result.tick) / 60,
      timedOut,
      soldiers: [m.soldiers(0).length, m.soldiers(1).length],
      spawned: [m.teams[0].soldiersSpawned, m.teams[1].soldiersSpawned],
      mainHp: [Math.round(m.mainOf(0).hp), Math.round(m.mainOf(1).hp)],
      streaks: [m.teams[0].streak.activations, m.teams[1].streak.activations],
      kills,
    },
  };
}

async function main() {
  NavGrid.shareFields(3000);
  const n = Number(arg('matches', '10'));
  const maxSec = Number(arg('max-sec', '600'));
  const mode = arg('mode', 'baseline') as 'baseline' | 'slai' | 'selfplay';
  const url = arg('url', 'http://127.0.0.1:8765');
  const difficulty = arg('difficulty', 'hard') as 'easy' | 'normal' | 'hard';
  const logPath = arg('log', '');
  const jsonPath = arg('json', '');
  const urlG = arg('url-green', '');
  const urlR = arg('url-red', '');
  const seed0 = Number(arg('seed', '1'));
  const slaiTeam = Number(arg('slai-team', '1')) as Team;
  const learn = !process.argv.includes('--no-learn');
  const deadlineMs = Number(arg('deadline-ms', '1500'));
  const mapArg = arg('map', 'crossroads'); // a map, 'all' (each in turn) or 'random' (by seed)
  const rules = Number(arg('rules', String(RULES))) as Rules;
  const log = logPath ? logPath : null;
  const wins = [0, 0];
  let draws = 0;
  let timeouts = 0;
  let secs = 0;
  for (let i = 0; i < n; i++) {
    const seed = seed0 + i;
    // alternate sides each match so that spawn-side bias is measured separately from policy strength
    const swap = i % 2 === 1;
    const sl = (swap ? 1 - slaiTeam : slaiTeam) as Team;
    const modes: ['slai' | 'baseline', 'slai' | 'baseline'] =
      mode === 'selfplay' ? ['slai', 'slai'] : mode === 'slai' ? (sl === 0 ? ['slai', 'baseline'] : ['baseline', 'slai']) : ['baseline', 'baseline'];
    const urls: [string, string] | undefined = urlG || urlR ? [urlG || url, urlR || url] : undefined;
    const buf: DecisionRecord[] = [];
    const { summary, directors, match } = await runMatch({ rules, seed, maxSec, modes, url, urls, difficulty, learn, deadlineMs, map: mapArg === 'all' ? MAP_IDS[i % MAP_IDS.length] : mapArg === 'random' ? randomMap(seed) : parseMap(mapArg), onDecision: log ? (r) => buf.push(r) : undefined });
    if (jsonPath) {
      const dstat = directors.map((d) => ({ team: d.team, kind: d.cfg.mode, decisions: d.stats.decisions, answered: d.stats.ok, fallback: d.stats.fallbackDecisions, avgLatencyMs: d.stats.avgLatencyMs }));
      fs.appendFileSync(jsonPath, JSON.stringify({ ...summary, mode, slaiTeam: mode === 'slai' ? sl : null, directors: dstat }) + '\n');
    }
    if (log) {
      const outcome = summary.winner === null ? 'draw' : 'win';
      const lines: string[] = [];
      for (const r of buf) {
        // terrain is static public information: replaced by a reference to keep self-play logs small
        const obs = { ...r.observation, terrain: match.arena.id === DEFAULT_MAP ? { ref: 'arena-v1' } : r.observation.terrain };
        lines.push(JSON.stringify({ seed, team: r.team, tick: r.tick, source: r.source, obs, actions: r.actions, winner: summary.winner, outcome }));
      }
      fs.appendFileSync(log, lines.join('\n') + '\n'); // synchronous: baseline-only runs never yield to the event loop
    }
    if (summary.timedOut) timeouts++;
    else if (summary.winner === null) draws++;
    else wins[summary.winner]++;
    secs += summary.seconds;
    const slaiSide = mode === 'slai' ? ` slai=${sl === 0 ? 'G' : 'R'}` : '';
    console.log(`seed ${seed}${slaiSide} winner=${summary.winner === null ? (summary.timedOut ? 'timeout' : 'draw') : summary.winner === 0 ? 'Green' : 'Red'} t=${summary.seconds.toFixed(0)}s soldiers=${summary.soldiers} spawned=${summary.spawned} mainHP=${summary.mainHp} streaks=${summary.streaks} mainKills=${summary.kills} :: ${summary.reason}`);
    if (mode === 'slai' && (sl === 0 || sl === 1)) {
      // tally per policy
    }
  }
  console.log(`\nGreen ${wins[0]}  Red ${wins[1]}  draws ${draws}  timeouts ${timeouts}  avg ${(secs / n).toFixed(0)} s`);
}

if (process.argv[1] && process.argv[1].includes('headless')) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
