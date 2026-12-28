import { applyHealing, tryFire, trySword, tryReload, switchMode, expireTimers, type DamageEvent } from './combat.js';
import { DEFAULT_MAP, makeArena, type Arena, type MapId } from './arena.js';
import {
  DT,
  LAST_STAND,
  LOCAL_AI,
  MAIN,
  RIFLE,
  RULES,
  SOLDIER,
  SQUAD,
  SQUAD_CONTROL_INTERVAL,
  START_SOLDIERS,
  SUPPLY,
  WAVE,
  type Rules,
} from './constants.js';
import { resolveCollisions } from './collision.js';
import { executeCommand } from './commands.js';
import { expireStreaks, processSupply, processWave, registerStreakKill } from './economy.js';
import { defaultMainGoal, thinkMain } from './mainAI.js';
import { SPRINT_BREATH, stepMovement, updateSprint } from './movement.js';
import { NavGrid } from './pathfinding.js';
import { Rng, deriveSeed } from './rng.js';
import { thinkSoldier } from './soldierAI.js';
import { newSquad, onActorDeath, squadControl } from './squads.js';
import { refreshVisibility } from './visibility.js';
import type {
  Actor,
  CommandEnvelope,
  CommandResult,
  GameEvent,
  MatchResult,
  Pickup,
  SoldierAI,
  Team,
  TeamState,
} from './types.js';

export interface MatchConfig {
  seed: number;
  /** Team controlled by a human; null makes both sides AI-controlled (headless/self-play). */
  humanTeam: Team | null;
  /** Two people against each other: both teams. Leave it out for the other modes; `humanTeam` then decides alone. */
  humanTeams?: readonly Team[];
  /** Identity of this game, assigned by the caller (never derived inside the deterministic core). Defaults to `seed-<seed>`. */
  episodeId?: string;
  /** The map (engine/arena.ts); public to both sides. Defaults to the original one. */
  map?: MapId;
  /** The rules (constants.ts); the present ones unless a replay asks for older ones. */
  rules?: Rules;
}

/** Who controlled a team and what served its decisions (written when the match ends; not part of the simulation). */
export interface ControllerRecord {
  team: Team;
  kind: 'human' | 'slai' | 'baseline';
  difficulty?: string;
  decisions?: number;
  slaiAnswered?: number;
  fallbackDecisions?: number;
  lastPolicy?: string;
  lastService?: string;
  lastDecisionId?: string;
}

export interface ReplayRecord {
  version: number;
  seed: number;
  config: { humanTeam: Team | null; /** version 2 only: every team played by a person */ humanTeams?: Team[]; episodeId: string; map?: MapId; /** missing: version 1 */ rules?: Rules; controllers?: ControllerRecord[] };
  inputs: { tick: number; team: Team; kind: string; data: unknown }[];
  events: GameEvent[];
}

/** The teams played by people, in order. */
export const humansOf = (c: { humanTeam: Team | null; humanTeams?: readonly Team[] }): Team[] =>
  ([0, 1] as Team[]).filter((t) => c.humanTeam === t || !!c.humanTeams?.includes(t));

const KEY_EVENTS = new Set(['kill', 'wave', 'streakStart', 'streakEnd', 'pickupSpawn', 'pickupTaken', 'end', 'stance', 'overload']);

function blankAI(): SoldierAI {
  return {
    task: 'Idle',
    targetId: -1,
    targetSince: 0,
    nextThink: 0,
    blocked: false,
    blockedUntil: 0,
    blockedFails: 0,
    engagementStart: -1,
    hitsInEngagement: 0,
    withdrawing: false,
    lastOpponentId: -1,
    lastRefillTick: -1_000_000,
    bodyguard: false,
    goalX: 0,
    goalY: 0,
    progressTick: 0,
    progressX: 0,
    progressY: 0,
  };
}

/**
 * The authoritative GangUP simulation. A fixed 60 Hz step; nothing outside tick() may advance physics or apply
 * damage. Tick order follows GDD 17.2 exactly.
 */
export class Match {
  readonly arena: Arena;
  readonly nav: NavGrid;
  readonly seed: number;
  readonly episodeId: string;
  readonly config: MatchConfig;
  readonly rngSpread: Rng;
  readonly rngSpawn: Rng;
  readonly rngSupply: Rng;
  readonly rules: Rules;
  tick = 0;
  actors = new Map<number, Actor>();
  /** living actors in stable ID order (dead actors stay reachable via `actors` for ID lookups) */
  live: Actor[] = [];
  teams: [TeamState, TeamState];
  damageLog: DamageEvent[] = [];
  contactPairs = new Map<number, { last: number; armed: boolean }>();
  pickup: Pickup | null = null;
  result: MatchResult = { over: false, winner: null, reason: '', tick: 0 };
  listeners: ((e: GameEvent) => void)[] = [];
  /** notified for every executed command with its validation result (used by the AI director for feedback) */
  commandListeners: ((env: CommandEnvelope, res: CommandResult) => void)[] = [];
  replay: ReplayRecord;
  private idCounter = 1;
  private seqCounter = 0;
  private queue: CommandEnvelope[] = [];
  commandLog: { tick: number; team: Team; source: string; cmd: string; ok: boolean; reason?: string }[] = [];

  constructor(config: MatchConfig) {
    this.config = config;
    this.seed = config.seed >>> 0;
    this.episodeId = config.episodeId ?? `seed-${this.seed}`;
    this.rngSpread = new Rng(deriveSeed(this.seed, 'spread'));
    this.rngSupply = new Rng(deriveSeed(this.seed, 'supply'));
    this.rules = config.rules ?? RULES;
    this.rngSpawn = new Rng(deriveSeed(this.seed, 'spawn'));
    this.arena = makeArena(config.map ?? DEFAULT_MAP);
    this.nav = new NavGrid(this.arena);
    const humans = humansOf(config), two = humans.length === 2; // a match with one person is still written as version 1, exactly as before
    this.replay = { version: two ? 2 : 1, seed: this.seed, config: { humanTeam: two ? null : humans[0] ?? null, ...(two ? { humanTeams: humans } : {}), episodeId: this.episodeId, map: this.arena.id, ...(this.rules > 1 ? { rules: this.rules } : {}) }, inputs: [], events: [] };
    const mkTeam = (id: Team): TeamState => ({
      id,
      mainId: -1,
      stance: 'defensive', // default stance is Defensive (14.1)
      squads: Array.from({ length: SQUAD.slots }, (_, i) => newSquad(i + 1)),
      bodyguards: [],
      bodyguardLockoutUntil: 0,
      streak: { active: false, kills: [], activatedAt: -1, activeUntil: -1, cooldownUntil: -1, activations: 0 },
      teamVisible: new Set(),
      lastKnown: new Map(),
      mainGoal: { kind: 'HoldNear', x: 0, y: 0, targetId: -1, issuedAt: 0, expiresAt: Number.MAX_SAFE_INTEGER },
      collapseStart: -1,
      surrendered: false,
      humanControlled: humans.includes(id),
      controls: { throttle: 0, turn: 0 },
      sprint: false,
      waves: [],
      aiGeneration: 0,
      soldiersSpawned: 0,
    });
    this.teams = [mkTeam(0), mkTeam(1)];
    for (const t of [0, 1] as Team[]) this.initTeam(t);
  }

  // ------------------------------------------------------------------ construction helpers
  nextSeq(): number {
    return ++this.seqCounter;
  }

  private blankActor(team: Team, kind: 'main' | 'soldier', x: number, y: number, theta: number): Actor {
    const base = kind === 'main' ? MAIN : SOLDIER;
    const spec = kind === 'main' ? RIFLE.main : RIFLE.soldier;
    const a: Actor = {
      id: this.idCounter++, // IDs are never recycled within a match
      team,
      kind,
      x,
      y,
      px: x,
      py: y,
      theta,
      speed: 0,
      radius: base.radius,
      hp: base.hp,
      hpMax: base.hp,
      shield: base.shield,
      shieldMax: base.shield,
      alive: true,
      deathTick: -1,
      mode: 'rifle',
      mag: spec.mag,
      reserve: spec.carry - spec.mag, // Main 10/40, soldier 6/18
      nextFireTick: 0,
      reloadEnd: -1,
      nextSwordTick: 0,
      strain: 0,
      lastSwordAttempt: -1_000_000,
      overloadEnd: -1,
      lastCombatTick: -1_000_000,
      lastHealTick: -1_000_000,
      throttle: 0,
      turn: 0,
      sprint: false,
      running: false,
      breath: SPRINT_BREATH,
      winded: false,
      wantFire: false,
      wantSwipe: false,
      wantThrust: false,
      wantReload: false,
      wantSwitch: false,
      squadSlot: 0,
      sees: [],
      eligibleHeal: 0,
      stats: { shots: 0, hits: 0, damageDealt: 0, kills: 0 },
      ai: blankAI(),
    };
    this.actors.set(a.id, a);
    this.live.push(a);
    return a;
  }

  createSoldier(team: Team, x: number, y: number, theta: number): Actor {
    const a = this.blankActor(team, 'soldier', x, y, theta);
    this.teams[team].soldiersSpawned++;
    this.emit('spawn', { actor: a.id, team });
    return a;
  }

  private initTeam(team: Team): void {
    const sp = this.arena.mainSpawn[team];
    const main = this.blankActor(team, 'main', sp.x, sp.y, sp.theta);
    this.teams[team].mainId = main.id;
    this.teams[team].mainGoal = defaultMainGoal(this, team);
    const dir = team === 0 ? 1 : -1;
    const offsets: [number, number][] = [[3.2, -3.4], [3.2, 3.4], [5.4, -1.7], [5.4, 1.7]];
    for (let i = 0; i < START_SOLDIERS; i++) {
      this.createSoldier(team, sp.x + dir * offsets[i][0], sp.y + offsets[i][1], sp.theta);
    }
  }

  // ------------------------------------------------------------------ queries
  getActor(id: number): Actor | undefined {
    return this.actors.get(id);
  }
  mainOf(team: Team): Actor {
    return this.actors.get(this.teams[team].mainId)!;
  }
  soldiers(team: Team): Actor[] {
    return this.live.filter((a) => a.alive && a.team === team && a.kind === 'soldier');
  }
  get timeSec(): number {
    return this.tick * DT;
  }

  emit(type: string, data: Record<string, any> = {}): void {
    const e: GameEvent = { tick: this.tick, type, ...data };
    for (const l of this.listeners) l(e);
    if (KEY_EVENTS.has(type)) this.replay.events.push(e);
  }

  // ------------------------------------------------------------------ input
  /** Queue a validated command; it is applied at tick step 2 in submission order. */
  submit(env: CommandEnvelope): void {
    this.queue.push(env);
    if (env.source === 'human') this.replay.inputs.push({ tick: this.tick, team: env.team, kind: 'cmd', data: env.cmd });
  }

  /** Held-key movement for a human Main: throttle -1..1 (S..W) and turn -1..1 (A..D). */
  setControls(team: Team, throttle: number, turn: number, sprint = false): void {
    const ts = this.teams[team], c = ts.controls;
    sprint &&= this.rules >= 2;
    if (c.throttle !== throttle || c.turn !== turn || ts.sprint !== sprint) {
      ts.sprint = sprint;
      c.throttle = throttle;
      c.turn = turn;
      this.replay.inputs.push({ tick: this.tick, team, kind: 'ctl', data: { throttle, turn, ...(sprint ? { sprint } : {}) } });
    }
  }

  /** One-shot Main action from the player (rifle fire / swipe / thrust / reload / mode switch). */
  mainAction(team: Team, action: 'fire' | 'swipe' | 'thrust' | 'reload' | 'switch'): void {
    const a = this.mainOf(team);
    if (!a.alive || !this.teams[team].humanControlled) return;
    this.replay.inputs.push({ tick: this.tick, team, kind: 'act', data: action });
    if (action === 'fire') a.wantFire = true;
    else if (action === 'swipe') a.wantSwipe = true;
    else if (action === 'thrust') a.wantThrust = true;
    else if (action === 'reload') a.wantReload = true;
    else a.wantSwitch = true;
  }

  // ------------------------------------------------------------------ the tick (GDD 17.2)
  step(): void {
    if (this.result.over) return;
    const t = this.tick;
    this.damageLog = [];

    // (1) expire buffs and cooldowns
    expireStreaks(this);
    for (const a of this.live) if (a.alive) expireTimers(this, a);

    // (2) validate commands and sample movement inputs; run controllers
    const pending = this.queue;
    this.queue = [];
    for (const env of pending) {
      if (env.issuedAt > t) {
        this.queue.push(env); // not due yet (reaction latency)
        continue;
      }
      const r: CommandResult = executeCommand(this, env);
      for (const l of this.commandListeners) l(env, r);
      if (this.commandLog.length < 4000) this.commandLog.push({ tick: t, team: env.team, source: env.source, cmd: env.cmd.t, ok: r.ok, reason: r.reason });
    }
    for (const ts of this.teams) {
      const main = this.actors.get(ts.mainId)!;
      if (!main.alive) continue;
      if (ts.humanControlled) {
        main.throttle = ts.controls.throttle;
        main.turn = ts.controls.turn;
        main.sprint = ts.sprint;
      } else if ((t + main.id) % LOCAL_AI.controllerInterval === 0) thinkMain(this, main);
    }
    for (const ts of this.teams) updateSprint(this, this.actors.get(ts.mainId)!);
    if (t % SQUAD_CONTROL_INTERVAL === 0) squadControl(this);
    for (const a of this.live) {
      if (a.alive && a.kind === 'soldier' && (a.id + t) % LOCAL_AI.controllerInterval === 0) thinkSoldier(this, a);
    }

    // (3) movement, rotation and collision
    for (const a of this.live) {
      if (!a.alive) continue;
      a.px = a.x;
      a.py = a.y;
      stepMovement(this, a);
    }
    resolveCollisions(this);

    // (4) refresh visibility and validate attacks against present geometry
    refreshVisibility(this);
    for (const a of this.live) {
      if (!a.alive) continue;
      if (a.wantSwitch) { switchMode(a); a.wantSwitch = false; }
      if (a.wantReload) { tryReload(this, a); a.wantReload = false; }
      // (5) damage and shield interception happen inside the attack calls, in stable actor-ID order
      if (a.wantFire) { tryFire(this, a); a.wantFire = false; }
      if (a.wantSwipe) { trySword(this, a, 'swipe'); a.wantSwipe = false; }
      if (a.wantThrust) { trySword(this, a, 'thrust'); a.wantThrust = false; }
    }

    // (6) mark deaths and determine kill attribution (all deaths this tick are simultaneous)
    const dying = this.live.filter((a) => a.alive && a.hp <= 0);
    const kills: { victim: Actor; killer: Actor | null }[] = [];
    for (const v of dying) {
      const contrib = new Map<number, { applied: number; seq: number }>();
      for (const e of this.damageLog) {
        if (e.victim !== v.id || e.kind === 'collision' || e.attacker < 0) continue;
        const cur = contrib.get(e.attacker);
        if (cur) cur.applied += e.applied;
        else contrib.set(e.attacker, { applied: e.applied, seq: e.seq });
      }
      let killer: Actor | null = null;
      let best = -1;
      let bestSeq = Infinity;
      for (const [id, c] of [...contrib.entries()].sort((p, q) => p[0] - q[0])) {
        // largest applied body damage; ties by damage-event sequence, then actor ID
        if (c.applied > best + 1e-9 || (Math.abs(c.applied - best) <= 1e-9 && c.seq < bestSeq)) {
          best = c.applied;
          bestSeq = c.seq;
          killer = this.actors.get(id) ?? null;
        }
      }
      kills.push({ victim: v, killer });
    }
    for (const { victim, killer } of kills) {
      victim.alive = false;
      victim.hp = 0;
      victim.deathTick = t;
      victim.sees = [];
      victim.throttle = victim.turn = 0;
      victim.wantFire = victim.wantSwipe = victim.wantThrust = victim.wantReload = victim.wantSwitch = false;
      victim.ai.task = 'Defeated';
      if (killer) killer.stats.kills++;
      onActorDeath(this, victim);
      this.emit('kill', { victim: victim.id, victimKind: victim.kind, team: victim.team, killer: killer ? killer.id : -1 });
    }
    // Main defeat is terminal immediately; both Mains in one tick is a draw (before any healing/wave) (14.5)
    const m0 = this.mainOf(0);
    const m1 = this.mainOf(1);
    if (!m0.alive && !m1.alive) this.finish(null, 'Both Mains were defeated on the same tick', t);
    else if (!m0.alive) this.finish(1, 'Green Main defeated', t);
    else if (!m1.alive) this.finish(0, 'Red Main defeated', t);

    if (!this.result.over) {
      // (7) eligible healing for surviving Mains (death determination already complete)
      for (const a of this.live) applyHealing(this, a);

      // (8) streak activation from valid credited soldier kills
      for (const { victim, killer } of kills) {
        if (victim.kind !== 'soldier' || !killer || killer.kind !== 'main' || !killer.alive || killer.team === victim.team) continue;
        registerStreakKill(this, killer);
      }

      // (9) reinforcement waves and supply
      if (t > 0 && t % WAVE.interval === 0) processWave(this);
      processSupply(this, t > 0 && t % SUPPLY.interval === 0);

      // (10) Last Stand Collapse and surrender
      this.evaluateTerminal(t);
    } else {
      for (const a of this.live) a.eligibleHeal = 0;
    }

    // (11) bookkeeping for the next tick
    this.live = this.live.filter((a) => a.alive);
    this.tick++;
  }

  private evaluateTerminal(t: number): void {
    const collapsed: boolean[] = [false, false];
    for (const ts of this.teams) {
      const main = this.actors.get(ts.mainId)!;
      const soldiers = this.live.filter((a) => a.alive && a.team === ts.id && a.kind === 'soldier').length;
      const cond = main.alive && main.hp < LAST_STAND.hpBelow && soldiers === 0;
      if (cond) {
        if (ts.collapseStart < 0) ts.collapseStart = t;
        if (t - ts.collapseStart >= LAST_STAND.duration) collapsed[ts.id] = true;
      } else ts.collapseStart = -1; // resets whenever either condition becomes false
    }
    const surrendered = [this.teams[0].surrendered, this.teams[1].surrendered];
    if (surrendered[0] && surrendered[1]) this.finish(null, 'Both sides surrendered', t);
    else if (surrendered[0]) this.finish(1, 'Green surrendered', t);
    else if (surrendered[1]) this.finish(0, 'Red surrendered', t);
    else if (collapsed[0] && collapsed[1]) this.finish(null, 'Both sides suffered Last Stand Collapse', t);
    else if (collapsed[0]) this.finish(1, 'Green suffered Last Stand Collapse', t);
    else if (collapsed[1]) this.finish(0, 'Red suffered Last Stand Collapse', t);
  }

  private finish(winner: Team | null, reason: string, t: number): void {
    this.result = { over: true, winner, reason, tick: t };
    this.queue = []; // terminal state cancels future commands and spawning
    this.emit('end', { winner, reason });
  }

  /** Run n ticks (convenience for headless use). */
  run(n: number): void {
    for (let i = 0; i < n && !this.result.over; i++) this.step();
  }
}

