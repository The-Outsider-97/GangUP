import { AIDirector, recordControllers } from '../ai/director.js';
import { newEpisodeId } from '../ai/episode.js';
import { AudioManager } from './audio/manager.js';
import { GameAudio } from './audio/gameAudio.js';
import type { Difficulty } from '../ai/observation.js';
import { MAP_IDS, mapAbout, mapName, parseMap, randomMap, type MapId } from '../engine/arena.js';
import { DT, STREAK, SWORD, ticksToSec } from '../engine/constants.js';
import { Match } from '../engine/match.js';
import type { GameEvent, Team } from '../engine/types.js';
import { CAMERA_LABEL, CAMERA_VIEWS, flatView, parseCamera, type CameraView } from './cameras.js';
import { HumanController } from './controller.js';
import { Hud, fillKeyTables, text } from './hud.js';
import { buildHudModel, formatWaveArithmetic } from './hudModel.js';
import { LIGHT_LEVELS, type LightLevel } from './lighting.js';
import { Renderer } from './renderer.js';
import { load, loadNumber, save } from './prefs.js';
import { RightButton } from './view3d/aim.js';
import { CAMERA } from './view3d/camera.js';
import { parseQuality, type Quality } from './view3d/quality.js';
import { View3D, prepare3D } from './view3d/view3d.js';
import { HostLink, type Started } from './phones/link.js';
import { Lobby, controlSettings, make } from './phones/lobby.js';
import { PhonePlayer } from './phones/player.js';
import { REASONS } from './reasons.js';
import { Subject } from './subject.js';
import { FOLLOWS, MatchView, TEAM_NAME, parseFollow, type Follow, type Neutral } from './view.js';

type Mode = 'slai' | 'baseline' | 'spectate' | 'selfplay' | 'pvp';
/** The match is played from phones: who plays, and the connection to them. */
interface PhoneMatch { link: HostLink; match: number; names: (string | null)[]; view: Neutral }
interface Options { mode: Mode; difficulty: Difficulty; url: string; seed: number; fog: boolean; follow: Follow; light: LightLevel; map: MapId; view: '2d' | '3d'; quality: Quality; phones?: PhoneMatch }
const watching = (mode: Mode): boolean => mode === 'spectate' || mode === 'selfplay';

const HUMAN: Team = 0; // Green
const AI_TEAM: Team = 1; // Red = SLAI
const $ = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error('missing #' + id);
  return e as T;
};

/** One running match: engine + AI directors + input + renderer, advanced by a fixed 60 Hz accumulator. */
/** One mixer for the whole page (menu music continues across screens; settings are remembered). */
export const audio = new AudioManager();

export class Game {
  readonly m: Match;
  /** The one player's controller: driven by this page's keyboard and mouse, or by a phone. Null when nobody plays, or two do. */
  readonly ctl: HumanController | null;
  /** Players on phones. */
  readonly players: PhonePlayer[] = [];
  readonly view: MatchView;
  readonly renderer: Renderer;
  /** Whom the camera is with. */
  readonly subject: Subject;
  /** The chosen camera, for 2D and 3D alike; the shared screen of two players has its own. */
  camera: CameraView;
  readonly directors: AIDirector[] = [];
  readonly sound: GameAudio;
  paused = false;
  private acc = 0;
  private lastFrame = 0;
  private raf = 0;
  private hudClock = 0;
  private ended = false;
  private disposers: (() => void)[] = [];
  private drag: { px: number; py: number; wx: number; wy: number; moved: boolean; additive: boolean; map: boolean } | null = null;
  /** The 3D view once it was asked for; `in3d` says whether it is the one on the screen. */
  private three: View3D | null = null;
  private in3d = false;
  private loading = false;
  private gone = false;
  private readonly right = new RightButton();
  private order: { x: number; y: number } | null = null; // where the right button went down
  private wheel = 0;

  constructor(readonly opts: Options, readonly hud: Hud, readonly canvas: HTMLCanvasElement, private onEnd: (g: Game) => void, private onMenu: () => void) {
    const two = opts.mode === 'pvp', spectate = watching(opts.mode) || two, phones = opts.phones;
    this.m = new Match({ seed: opts.seed, humanTeam: spectate ? null : HUMAN, ...(two ? { humanTeams: [0, 1] as Team[] } : {}), episodeId: newEpisodeId(), map: opts.map });
    this.view = new MatchView(this.m, spectate ? null : HUMAN, opts.follow, two ? phones?.view ?? 'all' : null, phones?.names);
    this.subject = new Subject(this.m, this.view);
    this.renderer = new Renderer(canvas, this.m, this.view, this.subject);
    this.camera = parseCamera(load(this.cameraKey), spectate ? (opts.view === '3d' ? 'follow' : 'global') : load('gangup.person') === 'first' ? 'first' : 'follow');
    this.renderer.look(this.camera);
    this.renderer.camera.cut();
    this.subject.onChange = () => { this.renderer.camera.glide(); this.three?.camera.glide(); if (this.steersByMouse) this.lock(); else this.unlock(); this.showButtons(); };
    this.renderer.setFog(opts.fog);
    this.renderer.setLighting(opts.light);
    for (const team of (phones ? (two ? [0, 1] : [HUMAN]) : []) as Team[]) {
      const p = new PhonePlayer(this.m, team, { must: (msg) => phones!.link.must(team, msg), latest: (json) => phones!.link.latest(team, json) }, phones!.link.controls[team]);
      p.onSurrender = () => this.surrender(team);
      this.players.push(p);
    }
    this.ctl = spectate ? null : phones ? this.players[0].ctl : new HumanController(this.m, HUMAN, (msg, kind) => this.hud.toast(msg, kind === 'bad' ? 'bad' : kind === 'warn' ? 'warn' : 'info'));

    const mk = (team: Team, mode: 'slai' | 'baseline', stagger = 0) => {
      const d = new AIDirector(team, { difficulty: opts.difficulty, mode, baseUrl: opts.url.replace(/\/$/, ''), deadlineMs: 400, stagger });
      d.attach(this.m);
      this.directors.push(d);
    };
    // The service answers one decision at a time, so two SLAI sides ask half an interval apart instead of queueing behind each other.
    if (opts.mode === 'selfplay') { mk(0, 'slai'); mk(1, 'slai', 0.5); }
    else if (opts.mode === 'spectate') { mk(0, 'baseline'); mk(1, 'slai'); }
    else if (!two) mk(AI_TEAM, opts.mode === 'slai' ? 'slai' : 'baseline');

    this.sound = new GameAudio(this.m, this.view, audio);
    audio.setMusic('game');
    this.m.commandListeners.push((env, res) => {
      if (env.source !== 'human' || res.ok || phones) return; // a phone's player reads it on the phone
      this.hud.toast(REASONS[res.reason ?? ''] ?? `Order rejected: ${res.reason}`, 'bad');
    });
    this.m.listeners.push((e) => { const known = this.view.event(e); if (known) this.onEvent(known); });
    this.bind();
    this.hud.reset();
    this.view.onChange(() => { this.hud.following(this.view); this.hudClock = 1e3; this.showButtons(); });
    this.hud.following(this.view);
    this.show(false);
    if (opts.view === '3d') void this.enter3D();
    this.lastFrame = performance.now();
    if (phones) for (const p of this.players) { p.arrive(phones.match); if (!phones.link.room?.players[p.team]?.online) this.online(p.team, false); }
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  /** The controller this page's own keyboard and mouse drive: none when the players are on phones. */
  private get hand(): HumanController | null { return this.opts.phones ? null : this.ctl; }

  // ------------------------------------------------------------------ players on phones
  /** Why the match stands still. It goes on when nothing is left here. */
  private readonly holds = new Set<'host' | 'hidden' | 'missing'>();
  private resumeAt = 0;
  private told = '';

  input(team: Team, message: unknown): void {
    if (!this.ended) this.players.find((p) => p.team === team)?.receive(message, performance.now(), !this.paused);
  }
  /** A phone came back, or is gone. */
  online(team: Team, on: boolean): void {
    const p = this.players.find((q) => q.team === team);
    if (!p || !this.opts.phones || this.gone) return;
    if (on) { p.arrive(this.opts.phones.match); this.told = ''; if (this.ended && this.m.result.over) this.opts.phones.link.must(team, p.feed.end()); } else p.leave();
    if (this.ended) return;
    this.hold('missing', this.players.some((q) => !q.connected));
    this.tellPause();
  }
  private hold(why: 'host' | 'hidden' | 'missing', on: boolean): void {
    if (this.ended || on === this.holds.has(why)) return;
    if (on) this.holds.add(why); else this.holds.delete(why);
    if (this.holds.size) { this.resumeAt = 0; this.setPaused(true); }
    else if (why === 'missing') { this.resumeAt = performance.now() + 3000; for (const p of this.players) this.opts.phones?.link.must(p.team, { t: 'resume', in: 3 }); } // give everybody a moment to pick the phone up
    else this.resume();
    this.tellPause();
  }
  private resume(): void {
    this.resumeAt = 0;
    for (const p of this.players) this.opts.phones?.link.must(p.team, { t: 'resume', in: 0 });
    this.setPaused(false);
  }
  /** The host pauses or goes on. A player who is missing still keeps the match waiting. */
  hostPause(on: boolean): void {
    if (!on) this.holds.delete('hidden');
    if (!on && this.resumeAt) { this.resume(); return; }
    this.hold('host', on);
    if (!on && !this.holds.size && this.paused && !this.resumeAt) this.resume();
    this.tellPause();
  }
  private get missing(): PhonePlayer[] { return this.players.filter((p) => !p.connected); }
  private tellPause(): void {
    if (!this.holds.size) { this.told = ''; return; }
    const names = this.missing.map((p) => this.view.name(p.team)).join(' and ');
    const why = names ? `${names} lost the connection. The match waits.` : this.holds.has('hidden') ? 'The big screen is not visible: its window is hidden or the computer is asleep. The match waits for the host.' : 'The host paused the match.';
    if (why === this.told) return;
    this.told = why;
    for (const p of this.players) if (p.connected) this.opts.phones?.link.must(p.team, { t: 'pause', why });
  }
  /** The host's pause screen: who is missing, for how long, and what can be done about it. */
  private showPause(): void {
    const link = this.opts.phones?.link;
    if (!link || !this.paused) return;
    const missing = this.missing, away = missing.length ? Math.floor(Math.max(...missing.map((p) => link.away(p.team)))) : 0;
    const late = missing.filter((p) => link.away(p.team) >= 60);
    $('p-why').textContent = missing.length ? `${missing.map((p) => this.view.name(p.team)).join(' and ')} lost the connection ${away} s ago. ${late.length ? 'You can go on waiting, end the match, or give the seat to a new phone.' : `The seat is kept; after 60 seconds you can give it to a new phone.`}`
      : this.resumeAt ? `Everybody is back. The match goes on in ${Math.max(1, Math.ceil((this.resumeAt - performance.now()) / 1000))} …` : this.holds.has('hidden') ? 'This window was hidden, so the match stopped.' : 'The players see that you paused.';
    $('p-free').classList.toggle('hidden', !late.length);
    ($('p-resume') as HTMLButtonElement).disabled = missing.length > 0;
    const code = missing.some((p) => !link.room?.players[p.team]) ? link.room : null; // a seat was given away: how to get it
    $('p-title').textContent = code ? `Code ${code.code}` : 'Paused';
    if (code) $('p-why').textContent = `The seat of ${missing.map((p) => ['Green', 'Red'][p.team]).join(' and ')} is free. Open ${code.url ?? ''} on a phone and enter the code above.`;
  }
  freeSeats(): void { const link = this.opts.phones?.link; if (link) for (const p of this.missing) if (link.away(p.team) >= 60) link.say({ t: 'free', team: p.team }); }
  rename(names: (string | null)[]): void { if (this.opts.phones) { this.opts.phones.names.splice(0, 2, ...names); this.hud.following(this.view); } }

  // ------------------------------------------------------------------ 2D or 3D: two pictures of the same match
  get is3D(): boolean { return this.in3d; }
  get view3d(): View3D | null { return this.three; }
  private get locked(): boolean { return typeof document !== 'undefined' && document.pointerLockElement === this.canvas; }
  /** The player's change is remembered for the next match; a fallback to 2D is not. */
  toggle3D(): void {
    if (this.in3d) this.show(false); else void this.enter3D();
    this.opts.view = this.in3d || this.loading ? '3d' : '2d';
    save(this.view.neutral ? 'gangup.phones.look' : 'gangup.view', this.opts.view);
  }
  private async enter3D(): Promise<void> {
    if (this.in3d || this.loading) return;
    this.loading = true;
    try {
      const stage = await prepare3D(this.opts.quality);
      if (this.gone || !this.loading) return;
      if (!this.three || this.three.lost) {
        this.three?.dispose();
        this.three = new View3D(stage, this.m, this.view, this.renderer, this.subject);
        const c = this.three.camera;
        c.zoom = loadNumber('gangup.zoom', CAMERA.zoom.start);
        c.tilt = loadNumber('gangup.tilt', CAMERA.tilt.start);
      }
      this.three.enter(this.camera);
      this.show(true);
    } catch (e) { if (!this.gone) this.leave3D(e); } finally { this.loading = false; }
  }
  /** 3D is not possible here: say why and go on in 2D. The match is not touched. */
  private leave3D(e: unknown): void {
    console.error('3D view:', e);
    this.show(false);
    if (this.camera === 'first') this.choose('follow', false);
    this.hud.toast(`3D is not available: ${(e as Error)?.message ?? e}. The match goes on in 2D.`, 'bad');
  }
  private show(three: boolean): void {
    this.in3d = three;
    this.drag = null;
    this.renderer.dragRect = null;
    if (this.three) { this.three.box = null; this.three.camera.holding = false; }
    this.right.up();
    this.order = null;
    $('stagewrap').classList.remove('turning');
    $('stage3d').classList.toggle('hidden', !three);
    $('stagewrap').classList.toggle('three', three);
    if (!three) this.unlock();
    this.showButtons();
  }
  /** A spectator's choice is kept apart from a player's. */
  private get cameraKey(): string { return this.view.spectating ? 'gangup.camera.watch' : 'gangup.camera'; }
  /** Another camera. It only changes from where the picture is drawn. First person needs 3D and switches it on. */
  choose(v: CameraView, remember = true): void {
    if (this.view.neutral) return; // the shared screen belongs to nobody
    this.camera = v;
    if (remember) save(this.cameraKey, v);
    if (this.in3d && this.three?.camera.mode === v) this.three.camera.centre(); // chosen again: back to how it stood at first
    this.renderer.look(v);
    this.three?.camera.go(v);
    if (v === 'first' && !this.in3d) { this.opts.view = '3d'; save('gangup.view', '3d'); void this.enter3D(); }
    if (this.steersByMouse) this.lock(); else this.unlock();
    this.showButtons();
  }
  /** P: into the unit's place, and back to the view there was before. */
  togglePerson(): void {
    if (this.camera === 'first' && this.in3d) this.choose(this.outside); else { if (this.camera !== 'first') this.outside = this.camera; this.choose('first'); }
  }
  private outside: CameraView = 'follow';
  nextCamera(): void { this.choose(CAMERA_VIEWS[(CAMERA_VIEWS.indexOf(this.camera) + 1) % CAMERA_VIEWS.length]); }
  /** Follow a soldier: the selected one, or the next. Only the camera goes there. */
  followSoldier(by: 1 | -1 = 1): void {
    const s = this.subject, picked = s.soldier ? undefined : s.own().find((id) => this.ctl?.selection.has(id));
    if (picked !== undefined ? !s.follow(picked) : !s.step(by)) { if (this.view.player !== null) this.hud.toast('You have no soldiers to follow', 'warn'); return; }
    if (this.camera === 'global') this.choose('follow'); // the whole arena follows nobody
  }
  backToMain(): void { this.subject.home(); }
  /** First person of the player's own Main: only there the mouse turns it. */
  private get steersByMouse(): boolean { return this.in3d && this.camera === 'first' && !!this.hand && !this.subject.soldier && !!this.three?.first; }
  switchMain(): void { this.subject.switchMain(); }
  private showButtons(): void {
    const mode = $('v-mode'), main = $('v-main'), own = this.view.neutral === null, shown = this.in3d ? this.camera : flatView(this.camera), place = this.subject.place;
    mode.innerHTML = `${this.in3d ? '2D' : '3D'} <kbd>T</kbd>`;
    for (const b of document.querySelectorAll<HTMLElement>('[data-camera]')) { b.classList.toggle('hidden', !own); b.setAttribute('aria-pressed', String(b.dataset.camera === shown)); }
    main.classList.toggle('hidden', !own || !this.view.both || shown === 'global');
    main.textContent = `Go to ${this.subject.team === 0 ? 'P2' : 'P1'} Main`;
    $('v-soldier').classList.toggle('hidden', !own || this.view.player === null);
    $('v-soldier').classList.toggle('on', !!place);
    $('v-place').textContent = place ? `Soldier ${place.at} of ${place.of}` : '';
  }
  /** First person for a player: the mouse steers. A browser may refuse; the keys then still turn the Main. */
  private lock(): void {
    if (!this.hand || this.locked || this.paused || this.ended) return;
    try { const r = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined; r?.catch?.((e: Error) => { this.refused = e?.name !== 'SecurityError' && e?.name !== 'InvalidStateError'; }); } catch { this.refused = true; }
  }
  private unlock(): void { if (this.locked) document.exitPointerLock(); }

  // ------------------------------------------------------------------ events → toasts
  private onEvent(e: GameEvent): void {
    const m = this.m, v = this.view;
    const mine = (team: Team): boolean => v.follows(team);
    // A player is told about "you" and "the enemy". A spectator reads the teams' names, and with both followed hears of both.
    const own = (team: Team): string => (v.spectating ? `${v.name(team)}'s` : 'Your');
    const the = (team: Team): string => (v.spectating ? v.name(team) : 'Enemy');
    const good = (team: Team, yes: 'good' | 'gold' = 'good'): 'good' | 'gold' | 'bad' | 'info' => (v.both ? 'info' : mine(team) ? yes : 'bad');
    switch (e.type) {
      case 'wave': {
        const team = e.team as Team;
        if (!mine(team)) break;
        const line = { time: e.tick / 60, base: e.base, ownBonus: e.ownBonus, enemyPenalty: e.enemyPenalty, capacityRoom: e.capacityRoom, spawned: e.spawned, note: e.note };
        this.hud.toast(`${v.both ? `${v.name(team)} wave` : 'Wave'}: ${formatWaveArithmetic(line)}`, e.spawned > 0 ? (v.both ? 'info' : 'good') : 'warn');
        break;
      }
      case 'streakStart': {
        const team = e.team as Team;
        this.hud.toast(v.spectating ? `${v.name(team)}: kill streak, +${STREAK.shieldBonus} shield and +1 per wave for ${ticksToSec(STREAK.duration)} s` : mine(team) ? `Kill streak! +${STREAK.shieldBonus} shield and +1 per wave for ${ticksToSec(STREAK.duration)} s` : 'Enemy kill streak: your next waves lose 1 soldier', good(team, 'gold'));
        break;
      }
      case 'streakEnd':
        this.hud.toast(v.spectating ? `${v.name(e.team as Team)}: streak ended` : mine(e.team as Team) ? `Your streak ended: ${ticksToSec(STREAK.cooldown - STREAK.duration)} s until the next can start` : 'Enemy streak ended', 'info');
        break;
      case 'pickupSpawn': this.hud.toast('Supply pickup spawned at the centre', 'info'); break;
      case 'pickupTaken': {
        const team = e.team as Team;
        this.hud.toast(mine(team) ? `${v.spectating ? `${v.name(team)}: s` : 'S'}upply collected: +${Math.round(e.gain)} rounds, +${e.percent} % health and shield, +${e.soldiers} soldier${e.soldiers === 1 ? '' : 's'}` : `${v.spectating ? v.name(team) : 'The enemy Main'} took the supply`, v.both ? 'info' : mine(team) ? 'good' : 'warn');
        break;
      }
      case 'overload': {
        const a = m.actors.get(e.actor);
        if (a && a.kind === 'main' && mine(a.team)) this.hud.toast(`${v.spectating ? `${v.name(a.team)}: s` : 'S'}word overload: sword disabled for ${ticksToSec(SWORD.overload)} s`, v.both ? 'info' : 'bad');
        break;
      }
      case 'kill':
        if (e.victimKind === 'main') {
          const team = e.team as Team;
          this.hud.toast(mine(team) && !v.both ? `${own(team)} Main has fallen` : `${the(team)} Main down`, v.both ? 'info' : mine(team) ? 'bad' : 'good');
        }
        break;
      case 'stance': if (mine(e.team as Team) && !v.both) this.hud.toast(`${v.spectating ? `${v.name(e.team as Team)} s` : 'S'}tance: ${e.stance}`, 'info'); break;
      default: break;
    }
  }

  // ------------------------------------------------------------------ input binding
  private bind(): void {
    const on = <K extends keyof WindowEventMap>(t: Window, k: K, f: (e: WindowEventMap[K]) => void) => { t.addEventListener(k, f as EventListener); this.disposers.push(() => t.removeEventListener(k, f as EventListener)); };
    const onC = <K extends keyof HTMLElementEventMap>(k: K, f: (e: HTMLElementEventMap[K]) => void) => { this.canvas.addEventListener(k, f as EventListener); this.disposers.push(() => this.canvas.removeEventListener(k, f as EventListener)); };
    const pixel = (e: MouseEvent) => { const r = this.canvas.getBoundingClientRect(); return { px: e.clientX - r.left, py: e.clientY - r.top }; };
    const pos = (e: MouseEvent) => { const { px, py } = pixel(e); return { px, py, ...this.renderer.toWorld(px, py) }; };
    const three = (): View3D | null => (this.in3d ? this.three : null);

    on(window, 'keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (['KeyT', 'KeyP', 'KeyB', 'KeyN', 'KeyJ'].includes(e.code) && !e.ctrlKey && !e.metaKey && !e.altKey && !this.ended) {
        e.preventDefault();
        if (e.repeat) return;
        if (e.code === 'KeyT') this.toggle3D(); else if (e.code === 'KeyP') this.togglePerson(); else if (e.code === 'KeyB') this.nextCamera(); else if (e.code === 'KeyN') this.followSoldier(e.shiftKey ? -1 : 1); else this.backToMain();
        return;
      }
      if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) this.pauseKey(!this.paused); return; }
      if (e.code === 'Escape') {
        e.preventDefault();
        if (this.paused) this.pauseKey(false);
        else if (!this.hand?.cancel()) this.pauseKey(true);
        return;
      }
      if (this.paused || !this.hand || this.ended) return;
      if (this.hand.keyDown(e.code, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey }, e.repeat)) e.preventDefault();
    });
    on(window, 'keyup', (e) => this.hand?.keyUp(e.code));
    on(window, 'blur', () => { if (this.opts.phones) return; this.hand?.releaseAll(); if (!this.ended) this.setPaused(true); });
    if (this.opts.phones) {
      // the players do not look at this window alone: it may lose the focus, but it must be drawn
      const seen = (): void => { if (document.hidden) this.hold('hidden', true); };
      document.addEventListener('visibilitychange', seen);
      const watch = setInterval(() => { if (!this.paused && !this.ended && performance.now() - this.lastFrame > 1500) this.hold('hidden', true); }, 500);
      this.disposers.push(() => document.removeEventListener('visibilitychange', seen), () => clearInterval(watch));
    }
    on(window, 'resize', () => this.renderer.resize());
    onC('contextmenu', (e) => e.preventDefault());
    onC('mousedown', (e) => {
      if (three() && e.button === 2) this.right.down(); // a spectator moves the camera too
      if (this.paused || !this.hand || this.ended) return;
      this.canvas.focus();
      if (three()) { this.down3D(e, pixel(e)); return; }
      const p = pos(e);
      const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
      if (e.button === 0 && mods.ctrl) { this.drag = { px: p.px, py: p.py, wx: p.x, wy: p.y, moved: false, additive: e.shiftKey, map: false }; return; }
      this.hand.mouseDown(p.x, p.y, e.button, mods);
    });
    onC('mousemove', (e) => {
      if (three()) { this.move3D(e, pixel(e)); return; }
      const p = pos(e);
      if (this.drag) {
        if (Math.hypot(p.px - this.drag.px, p.py - this.drag.py) > 5) this.drag.moved = true;
        this.renderer.dragRect = this.drag.moved ? { x0: this.drag.px, y0: this.drag.py, x1: p.px, y1: p.py } : null;
      }
    });
    // the mouse may leave the stage while it moves the camera
    onC('pointerdown', (e) => { if (three() && e.button === 2 && !this.locked) { try { this.canvas.setPointerCapture((e as PointerEvent).pointerId); } catch { /* not needed */ } } });
    onC('wheel', (e) => {
      const t = three();
      if (t ? t.first : this.view.neutral || this.renderer.camera.mode === 'global') return;
      e.preventDefault();
      this.wheel += e.deltaMode === 0 ? e.deltaY / 100 : Math.sign(e.deltaY); // a touchpad sends many small steps
      const steps = Math.trunc(this.wheel);
      if (steps && !t) { this.wheel -= steps; this.renderer.camera.zoomBy(1.12 ** -Math.max(-3, Math.min(3, steps))); }
      else if (steps && t) { this.wheel -= steps; t.steered.zoomBy(Math.max(-3, Math.min(3, steps))); if (!t.arena) save('gangup.zoom', t.camera.zoom.toFixed(2)); }
    });
    const doc = (): void => { $('stagewrap').classList.toggle('locked', this.locked); };
    document.addEventListener('pointerlockchange', doc);
    this.disposers.push(() => document.removeEventListener('pointerlockchange', doc));
    on(window, 'mouseup', (e) => {
      if (three()) { this.up3D(e, pixel(e)); return; }
      if (this.drag && this.hand && e.button === 0) {
        const p = pos(e);
        if (this.drag.moved) this.hand.selectUnits(this.renderer.inBox({ x0: this.drag.px, y0: this.drag.py, x1: p.px, y1: p.py }, HUMAN), this.drag.additive);
        else this.hand.mouseDown(this.drag.wx, this.drag.wy, 0, { shift: this.drag.additive, ctrl: true });
        this.drag = null;
        this.renderer.dragRect = null;
        return;
      }
      this.hand?.mouseUp(e.button);
    });
  }

  // ------------------------------------------------------------------ the mouse in 3D: the same orders, through a ray onto the ground
  private down3D(e: MouseEvent, at: { px: number; py: number }): void {
    const t = this.three, ctl = this.hand;
    if (!t || !ctl) return;
    const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey }, locked = this.locked;
    const { px, py } = locked ? t.middle : at, p = t.pick(px, py);
    if (e.button === 2) {
      this.order = p; // given when the button comes up, unless the mouse was moved to turn the camera
      return;
    }
    if (e.button !== 0) return;
    if (mods.ctrl) {
      if (locked) { if (p) ctl.mouseDown(p.x, p.y, 0, mods); } else this.drag = { px, py, wx: p?.x ?? -1e3, wy: p?.y ?? -1e3, moved: false, additive: e.shiftKey, map: !!p?.map };
      return;
    }
    if (p?.map && !locked) return; // a click on the small map is no shot
    if (this.steersByMouse && !locked && !this.refused) { this.lock(); return; } // the click that hands over the mouse is no shot either
    ctl.mouseDown(p?.x ?? 0, p?.y ?? 0, 0, mods); // a shot follows the Main's heading, not the mouse
  }
  private refused = false; // the browser does not hand over the mouse: clicks shoot at once, the keys turn
  private move3D(e: MouseEvent, { px, py }: { px: number; py: number }): void {
    const t = this.three;
    if (!t) return;
    if (this.locked && !this.right.pressed) { if (!this.paused) { this.hand?.steer(e.movementX * 0.0022); t.camera.tiltBy(e.movementY * 0.0022); } return; }
    const drag = this.right.move(e.movementX, e.movementY);
    if (drag) { t.steered.holding = true; t.steered.tiltBy(drag.tilt); t.steered.turnBy(drag.turn); this.order = null; $('stagewrap').classList.add('turning'); }
    const d = this.drag;
    if (d) { if (Math.hypot(px - d.px, py - d.py) > 5) d.moved = true; t.box = d.moved ? { x0: d.px, y0: d.py, x1: px, y1: py } : null; }
  }
  private up3D(e: MouseEvent, { px, py }: { px: number; py: number }): void {
    const t = this.three, ctl = this.hand, mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
    if (e.button === 2) {
      const click = this.right.up(), p = this.order;
      if (t) t.steered.holding = false;
      $('stagewrap').classList.remove('turning');
      this.order = null;
      if (!click && t && !t.arena && t.camera.mode === 'follow') save('gangup.tilt', t.camera.tilt.toFixed(3));
      if (click && ctl && !this.paused && !this.ended) { if (p) ctl.mouseDown(p.x, p.y, 2, mods); else if (ctl.selectedSquad && e.target === this.canvas) this.hud.toast('Point at the ground, a unit or the small map', 'warn'); }
      return;
    }
    const d = this.drag;
    if (d && ctl && t && e.button === 0) {
      this.drag = null;
      t.box = null;
      const p = t.pick(px, py);
      if (!d.moved) ctl.mouseDown(d.wx, d.wy, 0, { shift: d.additive, ctrl: true });
      else if (d.map && p?.map) ctl.dragSelect(d.wx, d.wy, p.x, p.y, d.additive);
      else ctl.selectUnits(t.inBox({ x0: d.px, y0: d.py, x1: px, y1: py }, HUMAN), d.additive);
      return;
    }
    ctl?.mouseUp(e.button);
  }

  /** Pause or go on, from the keyboard or the pause screen. */
  pauseKey(p: boolean): void { if (this.opts.phones) this.hostPause(p); else this.setPaused(p); }

  setPaused(p: boolean, quiet = false): void {
    if (this.ended) return;
    if (!quiet) this.sound.setPaused(p);
    this.paused = p;
    if (p) { this.right.up(); if (this.three) this.three.steered.holding = false; this.ctl?.releaseAll(); for (const q of this.players) q.release(); this.unlock(); }
    else if (this.steersByMouse) this.lock();
    $('pause').classList.toggle('hidden', !p);
    this.lastFrame = performance.now();
  }

  surrender(team: Team = HUMAN): void {
    if ((!this.ctl && !this.players.length) || this.ended) return;
    if (!this.view.neutral) this.sound.surrender();
    this.holds.clear();
    this.resumeAt = 0;
    this.m.submit({ source: 'human', team, cmd: { t: 'Surrender' }, issuedAt: this.m.tick });
    this.sound.setPaused(false, true);
    this.setPaused(false, true);
  }

  // ------------------------------------------------------------------ loop
  private frame(now: number): void {
    this.raf = requestAnimationFrame((t) => this.frame(t));
    const dt = Math.min(250, now - this.lastFrame);
    this.lastFrame = now;
    if (this.resumeAt && now >= this.resumeAt) this.resume();
    if (this.paused && this.opts.phones) this.showPause();
    if (!this.paused && !this.m.result.over) {
      this.acc += dt / 1000;
      let steps = 0;
      while (this.acc >= DT && steps < 8 && !this.m.result.over) {
        this.hand?.onTick();
        for (const p of this.players) p.beforeTick(now);
        for (const d of this.directors) d.poll(this.m);
        this.three?.beforeTick();
        this.m.step();
        for (const p of this.players) p.afterTick();
        this.acc -= DT;
        steps++;
      }
      if (steps === 8) this.acc = 0; // never spiral: drop the backlog instead of fast-forwarding
    }
    if (this.subject.check()) this.hud.toast('The soldier you followed has fallen: back to your Main', 'warn');
    this.sound.update();
    if (this.in3d && this.three) {
      try { this.three.draw(dt / 1000, this.m.result.over ? 1 : this.acc / DT, this.ctl, this.paused, this.locked); } catch (e) { this.leave3D(e); }
    } else this.renderer.draw(this.ctl, this.paused, dt / 1000);
    this.onFrame?.();
    this.hudClock += dt;
    if (this.hudClock > 90) {
      this.hudClock = 0;
      const team = this.view.single;
      if (this.view.shared) this.hud.updateShared(this.m.tick);
      else if (team === null) this.hud.updateBoth([buildHudModel(this.m, 0), buildHudModel(this.m, 1)], this.directors);
      else {
        // a player reads about the opponent's controller, a spectator about the followed team's
        const dir = this.directors.find((d) => d.team === (this.view.spectating ? team : AI_TEAM)) ?? null;
        this.hud.update(buildHudModel(this.m, team), this.ctl?.selectedSquad ?? 0, dir, dir?.cfg.mode === 'baseline' ? 'NPC' : 'SLAI', this.view.spectating ? this.view.name((1 - team) as Team) : 'Enemy');
      }
      this.hud.hint(!this.hand ? null : this.ctl?.targetMode === 'follow' ? 'FOLLOW: right-click an ally (Esc cancels)' : this.ctl?.targetMode === 'leader' ? 'LEADER: right-click a squad member (Esc cancels)' : null);
    }
    if (this.m.result.over && !this.ended) {
      this.ended = true;
      if (this.opts.phones) { for (const p of this.players) { p.show(); this.opts.phones.link.must(p.team, p.feed.end()); } this.opts.phones.link.say({ t: 'over' }); }
      this.ctl?.releaseAll();
      this.unlock();
      setTimeout(() => this.onEnd(this), 900); // let the final blow be seen
    }
  }

  /** For measuring: called after every picture. */
  onFrame: (() => void) | null = null;

  dispose(): void {
    this.gone = true;
    this.unlock();
    this.three?.dispose();
    cancelAnimationFrame(this.raf);
    this.sound.dispose();
    for (const d of this.disposers) d();
    this.disposers = [];
    this.ctl?.releaseAll();
  }
  quit(): void { this.dispose(); this.onMenu(); }
}

// ====================================================================== app shell
const hudEls = () => new Hud();
let hud: Hud | null = null;
let game: Game | null = null;

function readOptions(): Options {
  const seedRaw = ($('m-seed') as HTMLInputElement).value.trim();
  const seed = seedRaw === '' ? Math.floor(Math.random() * 1e9) : Math.max(0, Math.floor(Number(seedRaw)) || 0);
  const map = ($('m-map') as HTMLSelectElement).value;
  return {
    mode: ($('m-mode') as HTMLSelectElement).value as Mode,
    difficulty: ($('m-diff') as HTMLSelectElement).value as Difficulty,
    url: ($('m-url') as HTMLInputElement).value.trim() || location.origin,
    seed,
    map: map === 'random' ? randomMap(seed) : parseMap(map),
    fog: ($('m-fog') as HTMLInputElement).checked,
    follow: parseFollow(($('m-follow') as HTMLSelectElement).value),
    light: lightLevel(($('m-light') as HTMLSelectElement).value),
    view: ($('m-view') as HTMLSelectElement).value === '3d' ? '3d' : '2d',
    quality: parseQuality(($('m-quality') as HTMLSelectElement).value),
  };
}

const lightLevel = (v: string): LightLevel => (LIGHT_LEVELS.includes(v as LightLevel) ? (v as LightLevel) : 'full');

/** Lighting and the followed team are remembered for this browser where it allows storage; without it the defaults hold. */
function bindViewOptions(): void {
  const mode = $('m-mode') as HTMLSelectElement, follow = $('m-follow') as HTMLSelectElement, light = $('m-light') as HTMLSelectElement;
  const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  light.value = lightLevel(load('gangup.light') ?? (calm ? 'reduced' : 'full'));
  follow.value = parseFollow(load('gangup.follow'));
  const map = $('m-map') as HTMLSelectElement;
  for (const id of MAP_IDS) map.add(new Option(`${mapName(id)}: ${mapAbout(id)}`, id));
  const lastMap = load('gangup.map');
  map.value = lastMap === 'random' ? 'random' : parseMap(lastMap);
  map.addEventListener('change', () => save('gangup.map', map.value));
  light.addEventListener('change', () => save('gangup.light', light.value));
  follow.addEventListener('change', () => save('gangup.follow', follow.value));
  const look = $('m-view') as HTMLSelectElement, quality = $('m-quality') as HTMLSelectElement;
  look.value = load('gangup.view') === '3d' ? '3d' : '2d';
  quality.value = parseQuality(load('gangup.quality'));
  look.addEventListener('change', () => { save('gangup.view', look.value); sync(); });
  quality.addEventListener('change', () => save('gangup.quality', quality.value));
  const sync = (): void => { $('m-follow-row').classList.toggle('hidden', !watching(mode.value as Mode)); $('m-quality-row').classList.toggle('hidden', look.value !== '3d'); };
  mode.addEventListener('change', sync);
  sync();
  for (const [id, act] of [['v-mode', (g: Game) => g.toggle3D()], ['v-main', (g: Game) => g.switchMain()], ['v-next', (g: Game) => g.followSoldier(1)], ['v-prev', (g: Game) => g.followSoldier(-1)], ['v-home', (g: Game) => g.backToMain()]] as const) {
    $(id).addEventListener('click', () => { if (!game) return; act(game); game.canvas.focus(); });
  }
  for (const b of document.querySelectorAll<HTMLElement>('[data-camera]')) {
    const v = parseCamera(b.dataset.camera);
    b.title = CAMERA_LABEL[v];
    b.addEventListener('click', () => { game?.choose(v); game?.canvas.focus(); });
  }
  for (const b of document.querySelectorAll<HTMLElement>('[data-follow]')) {
    b.addEventListener('click', () => {
      const f = b.dataset.follow as Follow;
      if (!game || !FOLLOWS.includes(f)) return;
      game.view.set(f);
      game.opts.follow = f; // a rematch keeps it
      game.canvas.focus();
    });
  }
}

async function checkService(): Promise<void> {
  const box = $('slai-status');
  const url = ($('m-url') as HTMLInputElement).value.trim() || location.origin;
  box.className = 'status';
  box.textContent = 'Checking SLAI service…';
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1500);
    const r = await fetch(url.replace(/\/$/, '') + '/v1/health', { signal: ctl.signal });
    clearTimeout(t);
    const j = await r.json();
    const ag = j.agents as { mode?: string; ready?: number; total?: number; missing?: string[] } | undefined;
    const partial = ag?.mode === 'real' && (ag.ready ?? 0) < (ag.total ?? 0);
    box.className = partial ? 'status' : 'status ok';
    const agents = !ag ? '' : ag.mode === 'real' ? ` · real SLAI agents ${ag.ready}/${ag.total}${partial ? ` (missing: ${(ag.missing ?? []).join(', ')})` : ''}` : ' · built-in agents (lite)';
    box.textContent = `SLAI online${agents} · policy ${j.policy} · ${j.trained ? 'trained weights' : 'scripted objectives (untrained)'}`;
  } catch {
    box.className = 'status bad';
    box.textContent = 'SLAI service not reachable: Red will use the built-in scripted baseline. Start it with: python3 -m slai.server';
  }
}

function startMatch(opts: Options): void {
  game?.dispose();
  const canvas = $('stage') as HTMLCanvasElement;
  $('menu').classList.add('hidden');
  $('result').classList.add('hidden');
  $('pause').classList.add('hidden');
  $('app').classList.remove('hidden');
  for (const id of ['p-end']) $(id).classList.toggle('hidden', !opts.phones);
  for (const id of ['p-free']) $(id).classList.add('hidden');
  $('p-why').classList.toggle('hidden', !opts.phones);
  $('p-surrender').classList.toggle('hidden', !!opts.phones); // only a player gives up; the host ends the match
  $('p-keys').classList.toggle('hidden', !!opts.phones);
  $('p-title').textContent = 'Paused';
  ($('p-resume') as HTMLButtonElement).disabled = false;
  $('p-seats').replaceChildren(...(opts.phones ? opts.phones.names.flatMap((name, team) => (name === null ? [] : [make('details', {}, make('summary', {}, `Phone controls: ${name}`), controlSettings(opts.phones!.link, team as Team))])) : []));
  hud ??= hudEls();
  ($('r-again') as HTMLButtonElement).disabled = false;
  game = new Game(opts, hud, canvas, showResult, showMenu);
  (window as unknown as { __gangup?: unknown }).__gangup = { game }; // handle for automated tests
  canvas.focus();
}

function showMenu(): void {
  closePhones();
  game?.dispose();
  game = null;
  audio.play('to_menu');
  audio.setMusic('menu');
  $('app').classList.add('hidden');
  $('pause').classList.add('hidden');
  $('result').classList.add('hidden');
  ($('m-view') as HTMLSelectElement).value = load('gangup.view') === '3d' ? '3d' : '2d'; // it may have been switched during the match
  $('m-view').dispatchEvent(new Event('change'));
  $('menu').classList.remove('hidden');
  void checkService();
}

const controllerName = (d: AIDirector | undefined): string => (!d ? 'Player' : d.cfg.mode === 'slai' ? 'SLAI' : 'NPC');

function showResult(g: Game): void {
  const m = g.m;
  const r = m.result;
  const v = g.view, own = v.single;
  // A player wins or loses. A spectator reads who won; the colour is the winner's, unless one team is followed.
  const title = r.winner === null ? 'Draw' : v.spectating ? `${v.name(r.winner)} wins` : r.winner === own ? 'Victory' : 'Defeat';
  $('r-title').textContent = title;
  $('r-title').style.color = r.winner === null ? '' : (v.spectating ? r.winner === 0 : r.winner === own) ? '#3ddc84' : '#ff5d5d';
  $('r-reason').textContent = `${r.reason} · ${Math.floor(r.tick / 3600)}:${String(Math.floor((r.tick / 60) % 60)).padStart(2, '0')}`;
  const rows: [string, string | number, string | number][] = [['', ...([0, 1] as Team[]).map((t) => (v.spectating ? text(v.name(t)) : ['Green', 'Red'][t]))] as [string, string, string]];
  const mains = [m.mainOf(0), m.mainOf(1)];
  $('r-reason').textContent += ` · ${mapName(m.arena.id)}`;
  rows.push(['Main HP at end', Math.max(0, Math.ceil(mains[0].hp)), Math.max(0, Math.ceil(mains[1].hp))]);
  rows.push(['Soldiers alive', m.soldiers(0).length, m.soldiers(1).length]);
  rows.push(['Soldiers spawned', m.teams[0].soldiersSpawned, m.teams[1].soldiersSpawned]);
  rows.push(['Main kills', mains[0].stats.kills, mains[1].stats.kills]);
  rows.push(['Kill streaks', m.teams[0].streak.activations, m.teams[1].streak.activations]);
  const of = (t: Team) => g.directors.find((d) => d.team === t);
  const cell = (t: Team, f: (d: AIDirector) => string): string => { const d = of(t); return d ? (d.cfg.mode === 'slai' ? f(d) : '-') : '-'; };
  rows.push(['Played by', controllerName(of(0)), controllerName(of(1))]);
  if (g.directors.some((d) => d.cfg.mode === 'slai')) {
    rows.push(['SLAI decisions / fallback', cell(0, (d) => `${d.stats.decisions} / ${d.stats.fallbackDecisions}`), cell(1, (d) => `${d.stats.decisions} / ${d.stats.fallbackDecisions}`)]);
    rows.push(['SLAI mean latency', cell(0, (d) => `${d.stats.avgLatencyMs.toFixed(0)} ms`), cell(1, (d) => `${d.stats.avgLatencyMs.toFixed(0)} ms`)]);
  }
  $('r-stats').innerHTML = rows.map((r2, i) => `<tr>${r2.map((c, j) => (i === 0 || j === 0 ? `<td><b>${c}</b></td>` : `<td>${c}</td>`)).join('')}</tr>`).join('');
  $('r-again').textContent = g.opts.phones ? 'Play again' : 'Rematch (same seed)';
  for (const id of ['r-lobby', 'r-wait']) $(id).classList.toggle('hidden', !g.opts.phones);
  $('r-new').textContent = g.opts.phones ? 'Close and back to the menu' : 'New match';
  $('result').classList.remove('hidden');
  showAgain();
  // stamp the controllers into the replay and report the outcome so SLAI can adapt (once per episode; only if SLAI actually played)
  recordControllers(m, g.directors);
  for (const d of g.directors) void d.finish(m);
  if (g.opts.phones && everybodyWants()) playAgain();
}

/** Sound settings: every [data-audio] control (menu and pause screen) edits the same mixer. */
function bindAudioControls(): void {
  const els = [...document.querySelectorAll<HTMLInputElement>('[data-audio]')];
  const sync = () => {
    for (const e of els) {
      const k = e.dataset.audio as 'master' | 'sfx' | 'music' | 'mute';
      if (k === 'mute') e.checked = audio.settings.muted;
      else e.value = String(Math.round(audio.settings[k] * 100));
    }
  };
  for (const e of els) {
    e.addEventListener('input', () => {
      const k = e.dataset.audio as 'master' | 'sfx' | 'music' | 'mute';
      if (k === 'mute') audio.setMuted(e.checked);
      else audio.set(k, Number(e.value) / 100);
      sync();
    });
  }
  sync();
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyM' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof HTMLInputElement && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
    if (e.target instanceof HTMLSelectElement) return;
    audio.toggleMuted();
    sync();
  });
}

/** Browsers start audio only after a user gesture: unlock on the first click / key press, then start the menu music. */
function armAudio(): void {
  const events = ['pointerdown', 'keydown'] as const;
  const attempt = (): void => {
    void audio.unlock().then(() => {
      if (!audio.report().unlocked) return;
      for (const ev of events) window.removeEventListener(ev, attempt, true);
    });
  };
  for (const ev of events) window.addEventListener(ev, attempt, true);
  document.addEventListener('click', (e) => {
    const b = (e.target as Element | null)?.closest?.('button');
    if (b && !b.hasAttribute('data-nosound')) audio.play('ui_click');
  });
  void audio.load(); // decoding needs no user gesture, so the files are ready when the first click unlocks playback
  audio.setMusic('menu');
  (window as unknown as { __gangupAudio?: unknown }).__gangupAudio = { audio, report: () => audio.report() }; // console: __gangupAudio.report()
}

// ====================================================================== playing with phones
let link: HostLink | null = null;
let lobby: Lobby | null = null;

const menuForm = (): HTMLElement => $('m-form');
function putFormBack(): void { $('slai-status').before(menuForm()); }

function openPhones(): void {
  if (link) return;
  const l = new HostLink();
  link = l;
  $('l-problem').textContent = '';
  l.onOpen = () => lobby?.tell();
  l.onRoom = (r) => { lobby?.show(r); if (game?.opts.phones) game.rename(r.players.map((p, t) => p?.name ?? game?.opts.phones?.names[t] ?? null)); showAgain(); if (resultShown() && everybodyWants()) playAgain(); };
  l.onProblem = (why) => { if (lobby) lobby.problem(why); else hud?.toast(why, 'bad'); };
  l.onStarted = startPhones;
  l.onInput = (team, message) => game?.input(team, message);
  l.onOnline = (team, on) => game?.online(team, on);
  l.onClosed = (why) => { if (link !== l) return; const wasPlaying = !!game; showMenu(); $('slai-status').className = 'status bad'; $('slai-status').textContent = wasPlaying ? `${why} The match with phones has ended.` : why; };
  showLobby();
}
function showLobby(): void {
  if (!link) return;
  $('menu').classList.add('hidden');
  $('app').classList.add('hidden');
  $('pause').classList.add('hidden');
  $('result').classList.add('hidden');
  $('lobby').classList.remove('hidden');
  lobby?.dispose();
  lobby = new Lobby(link, menuForm(), () => {
    const map = $('m-map') as HTMLSelectElement;
    return { map: map.value === 'random' ? 'Random map' : mapName(parseMap(map.value)), difficulty: ($('m-diff') as HTMLSelectElement).value };
  }, showMenu);
  lobby.tell();
  lobby.show(link.room);
}
function hideLobby(): void {
  lobby?.dispose();
  lobby = null;
  putFormBack();
  $('lobby').classList.add('hidden');
}
function closePhones(): void {
  if (!link) return;
  link.close();
  link = null;
  if (lobby) hideLobby();
}
function startPhones(s: Started): void {
  const last = game?.opts; // playing again: with the view and the 2D or 3D of the match before
  if (!link || (!lobby && !last?.phones)) return;
  const opts = readOptions(), pvp = s.mode === 'pvp', view = lobby?.view ?? last?.phones?.view ?? 'all', look = lobby ? (pvp ? lobby.look : opts.view) : last?.view ?? opts.view;
  if (lobby) hideLobby();
  startMatch({ ...opts, mode: pvp ? 'pvp' : s.mode === 'pvs' ? 'slai' : 'baseline', view: look, phones: { link, match: s.match, names: [...s.names], view } });
}
// ------------------------------------------------------------------ after a match: straight into the next one, without the lobby
const resultShown = (): boolean => !!game?.opts.phones && !$('result').classList.contains('hidden');
/** The seats a match needs, as the server sees them. */
const seats = (): ({ name: string; ready: boolean; online: boolean } | null)[] => { const r = link?.room; return !r ? [null] : r.mode === 'pvp' ? r.players : [r.players[0]]; };
const everybodyWants = (): boolean => link?.room?.stage === 'over' && seats().every((p) => p?.online && p.ready);
function playAgain(): void { link?.say({ t: 'again' }); }
/** Who is there and who wants to: the host may start at once, and it starts by itself when every player has asked for it. */
function showAgain(): void {
  if (!resultShown()) return;
  const all = seats(), gone = all.some((p) => !p), away = all.filter((p) => p && !p.online).map((p) => p!.name), want = all.filter((p) => p?.ready).map((p) => p!.name);
  ($('r-again') as HTMLButtonElement).disabled = gone || away.length > 0;
  $('r-wait').textContent = gone ? 'A player has left. In the lobby another one can join with the code.' : away.length ? `${away.join(' and ')} lost the connection. The seat is kept.` : want.length ? `${want.join(' and ')} ${want.length > 1 ? 'want' : 'wants'} to play again.` : 'The players are still here: nobody has to enter the code again.';
}
/** The host wants to change something, or ended the match: everybody is back in the lobby, in the same seats. */
function backToLobby(): void {
  if (!link) return;
  game?.dispose();
  game = null;
  audio.setMusic('menu');
  link.say({ t: 'lobby' });
  showLobby();
}

function init(): void {
  fillKeyTables();
  bindAudioControls();
  bindViewOptions();
  armAudio();
  ($('m-url') as HTMLInputElement).value = location.protocol.startsWith('http') ? location.origin : 'http://127.0.0.1:8765';
  ($('m-url') as HTMLInputElement).addEventListener('change', () => void checkService());
  $('m-start').addEventListener('click', () => startMatch(readOptions()));
  $('m-phones').addEventListener('click', openPhones);
  $('p-resume').addEventListener('click', () => game?.pauseKey(false));
  $('p-free').addEventListener('click', () => game?.freeSeats());
  $('p-end').addEventListener('click', backToLobby);
  $('p-surrender').addEventListener('click', () => game?.surrender());
  $('p-quit').addEventListener('click', () => game?.quit());
  $('r-again').addEventListener('click', () => { if (game?.opts.phones) playAgain(); else if (game) startMatch({ ...game.opts }); });
  $('r-lobby').addEventListener('click', backToLobby);
  $('r-new').addEventListener('click', showMenu);
  $('r-replay').addEventListener('click', () => {
    if (!game) return;
    const blob = new Blob([JSON.stringify(game.m.replay)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `gangup-replay-${game.m.seed}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  void checkService();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
