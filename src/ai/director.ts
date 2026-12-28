import type { ControllerRecord, Match } from '../engine/match.js';
import type { Team } from '../engine/types.js';
import { translateAction, toEnvelope } from './actions.js';
import { buildObservation, type Difficulty } from './observation.js';
import { scriptedPolicy } from './scripted.js';
import { ACT_SCHEMA, type AIAction, type DecideResponse, type Observation } from './schema.js';

/**
 * Difficulty changes planning cadence and reaction latency only (GDD 13.4). It never changes damage, accuracy, vision,
 * spawning, health or information — SLAI always plays under the same laws as the player.
 */
export const DIFFICULTY: Record<Difficulty, { interval: number; latency: number }> = {
  easy: { interval: 120, latency: 66 }, // 0.5 Hz, 1.1 s reaction
  normal: { interval: 60, latency: 24 }, // 1 Hz, 0.4 s
  hard: { interval: 30, latency: 9 }, // 2 Hz, 0.15 s
};

export interface DirectorConfig {
  difficulty: Difficulty;
  /** 'slai' uses the Python service with automatic fallback; 'baseline' uses only the scripted policy */
  mode: 'slai' | 'baseline';
  baseUrl: string;
  deadlineMs: number;
  /** Share of a decision interval (0..1) by which this side's first decision is delayed. Two SLAI sides use 0 and 0.5: the service decides one at a time. */
  stagger?: number;
}

export interface DirectorStats {
  decisions: number;
  requests: number;
  ok: number;
  timeouts: number;
  errors: number;
  invalid: number;
  stale: number;
  fallbackDecisions: number;
  actionsApplied: number;
  actionsRejected: number;
  lastLatencyMs: number;
  avgLatencyMs: number;
  lastPolicy: string;
  lastService: string;
  lastDecisionId: string;
  lastAgents: string[];
  online: boolean;
  degraded: boolean;
}

export interface DecisionRecord {
  team: Team;
  tick: number;
  observation: Observation;
  actions: AIAction[];
  source: 'slai' | 'baseline';
  latencyMs: number;
  meta?: DecideResponse['meta'];
}

/** Drives one AI-controlled team: builds observations, asks SLAI (asynchronously) and applies validated actions. */
export class AIDirector {
  stats: DirectorStats = {
    decisions: 0, requests: 0, ok: 0, timeouts: 0, errors: 0, invalid: 0, stale: 0, fallbackDecisions: 0,
    actionsApplied: 0, actionsRejected: 0, lastLatencyMs: 0, avgLatencyMs: 0, lastPolicy: 'baseline', lastService: '', lastDecisionId: '', lastAgents: [], online: false, degraded: false,
  };
  onDecision?: (r: DecisionRecord) => void;
  private nextDecision = 0;
  private inflight = false;
  private probeCountdown = 0;
  private latencySum = 0;
  private feedback: { command: string; reason: string }[] = [];
  private lastRejects = new Map<string, number>();
  private finished = false;

  constructor(readonly team: Team, public cfg: DirectorConfig) {
    this.nextDecision = Math.round((cfg.stagger ?? 0) * DIFFICULTY[cfg.difficulty].interval);
  }

  attach(m: Match): void {
    m.commandListeners.push((env, res) => {
      if (env.team !== this.team || env.source === 'human') return;
      if (res.ok) this.stats.actionsApplied++;
      else {
        this.stats.actionsRejected++;
        if (this.feedback.length < 64) this.feedback.push({ command: env.cmd.t, reason: res.reason ?? 'unknown' });
        this.lastRejects.set(res.reason ?? 'unknown', (this.lastRejects.get(res.reason ?? 'unknown') ?? 0) + 1);
      }
    });
  }

  /** Identity and provenance of this controller for the replay / result screen: who played, and which path served its decisions. */
  describe(): ControllerRecord {
    const s = this.stats;
    return {
      team: this.team, kind: this.cfg.mode, difficulty: this.cfg.difficulty, decisions: s.decisions, slaiAnswered: s.ok,
      fallbackDecisions: s.fallbackDecisions, lastPolicy: s.lastPolicy, lastService: s.lastService || undefined, lastDecisionId: s.lastDecisionId || undefined,
    };
  }

  /**
   * Report the finished match to SLAI so its Learning agent can adapt, exactly once per episode. Only when SLAI actually answered at
   * least one decision (a match played entirely by the fallback teaches SLAI nothing). Safe to call repeatedly; resolves to the service's
   * answer, or null when nothing was sent.
   */
  async finish(m: Match, timeoutMs = 4000, opts: { truncated?: boolean } = {}): Promise<Record<string, unknown> | null> {
    // A game that ran out of time has no winner: it is reported only when the caller says so (truncated), and SLAI's learner then
    // accounts for it as a cut-off episode instead of leaving it to be swept as abandoned.
    const truncated = opts.truncated === true && !m.result.over;
    if (this.finished || this.cfg.mode !== 'slai' || (!m.result.over && !truncated) || this.stats.ok === 0) return null;
    this.finished = true;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(this.cfg.baseUrl + '/v1/match_end', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctl.signal,
        body: JSON.stringify({ seed: m.seed, team: this.team, winner: truncated ? null : m.result.winner, episode: m.episodeId, ...(truncated ? { truncated: true } : {}) }),
      });
      return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  due(m: Match): boolean {
    return !m.result.over && m.tick >= this.nextDecision && !this.inflight;
  }

  /** Real-time use: never blocks the simulation. Call once per frame/tick. */
  poll(m: Match): void {
    if (!this.due(m)) return;
    void this.decide(m, false);
  }

  /** Headless use: await a full decision (build → request → apply). */
  async decideNow(m: Match): Promise<void> {
    if (m.result.over) return;
    await this.decide(m, true);
  }

  private async decide(m: Match, awaitIt: boolean): Promise<void> {
    const dcfg = DIFFICULTY[this.cfg.difficulty];
    this.nextDecision = m.tick + dcfg.interval;
    const obs = buildObservation(m, this.team, this.cfg.difficulty, this.cfg.deadlineMs);
    this.stats.decisions++;
    const useSlai = this.cfg.mode === 'slai' && (!this.stats.degraded || this.probeCountdown <= 0);
    if (this.stats.degraded) this.probeCountdown = this.probeCountdown <= 0 ? 4 : this.probeCountdown - 1;
    if (!useSlai) {
      this.applyBaseline(m, obs);
      return;
    }
    this.inflight = true;
    this.stats.requests++;
    const t0 = performance.now();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.cfg.deadlineMs);
    const fb = this.feedback.splice(0);
    const work = (async () => {
      try {
        const res = await fetch(this.cfg.baseUrl + '/v1/decide', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ observation: obs, feedback: fb }),
          signal: ctl.signal,
        });
        if (!res.ok) throw new Error('http ' + res.status);
        const body = (await res.json()) as DecideResponse;
        const latency = performance.now() - t0;
        clearTimeout(timer);
        this.inflight = false;
        if (m.result.over) return;
        if (!body || body.schema !== ACT_SCHEMA || !Array.isArray(body.actions)) {
          this.stats.invalid++;
          this.fail(m, obs);
          return;
        }
        if (body.generation !== obs.generation || m.teams[this.team].aiGeneration !== obs.generation) {
          this.stats.stale++; // a slow answer to an old observation is discarded
          return;
        }
        this.stats.ok++;
        this.stats.online = true;
        this.stats.degraded = false;
        this.stats.lastLatencyMs = latency;
        this.latencySum += latency;
        this.stats.avgLatencyMs = this.latencySum / this.stats.ok;
        this.stats.lastPolicy = body.meta?.policy ?? 'slai';
        this.stats.lastService = body.meta?.service ?? '';
        this.stats.lastDecisionId = body.meta?.decisionId ?? '';
        this.stats.lastAgents = body.meta?.agents ?? [];
        const actions = body.actions.slice(0, obs.budget.maxActions);
        this.apply(m, obs, actions, 'slai');
        this.onDecision?.({ team: this.team, tick: obs.tick, observation: obs, actions, source: 'slai', latencyMs: latency, meta: body.meta });
      } catch (e) {
        clearTimeout(timer);
        this.inflight = false;
        if ((e as Error)?.name === 'AbortError') this.stats.timeouts++;
        else this.stats.errors++;
        this.stats.online = false;
        if (!m.result.over) this.fail(m, obs);
      }
    })();
    if (awaitIt) await work;
  }

  /** Timeout / malformed / outage: switch to the deterministic baseline immediately for this observation. */
  private fail(m: Match, obs: Observation): void {
    this.stats.degraded = true;
    if (m.teams[this.team].aiGeneration === obs.generation) this.applyBaseline(m, obs);
  }

  private applyBaseline(m: Match, obs: Observation): void {
    this.stats.fallbackDecisions++;
    if (this.cfg.mode === 'baseline') {
      this.stats.lastPolicy = 'scripted-baseline';
      this.stats.lastAgents = [];
    } else this.stats.lastPolicy = 'scripted-fallback';
    const actions = scriptedPolicy(obs);
    this.apply(m, obs, actions, 'baseline');
    this.onDecision?.({ team: this.team, tick: obs.tick, observation: obs, actions, source: 'baseline', latencyMs: 0 });
  }

  private apply(m: Match, obs: Observation, actions: AIAction[], source: 'slai' | 'baseline'): void {
    const latency = DIFFICULTY[this.cfg.difficulty].latency; // controlled reaction latency
    const mainId = m.teams[this.team].mainId;
    for (const a of actions) {
      const t = translateAction(a, mainId);
      if (!t.ok) {
        this.stats.invalid++;
        this.stats.actionsRejected++;
        if (this.feedback.length < 64) this.feedback.push({ command: String(a?.command), reason: t.reason });
        continue;
      }
      m.submit(toEnvelope(a, this.team, t.cmd, source, Math.max(m.tick, obs.tick + latency)));
    }
  }
}

/** Write who controlled each team (and the AI provenance) into the replay. Human teams are those without a director. */
export function recordControllers(m: Match, directors: AIDirector[]): void {
  const out: ControllerRecord[] = [];
  for (const team of [0, 1] as Team[]) {
    const d = directors.find((x) => x.team === team);
    out.push(d ? d.describe() : { team, kind: 'human' });
  }
  m.replay.config.controllers = out;
}
