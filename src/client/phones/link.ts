/** The host page's connection to the server: one WebSocket on this computer. The room, its code and the phones' way in exist as long as it does. */
import type { Team } from '../../engine/types.js';
import { DEFAULT_CONTROLS, parseControls, type Controls, type PhoneMode } from './protocol.js';
import { load, save } from '../prefs.js';

export interface PlayerInfo { name: string; ready: boolean; online: boolean; leader: boolean }
export interface RoomView {
  stage: 'lobby' | 'match' | 'over'; mode: PhoneMode | null; match: number; players: (PlayerInfo | null)[]; code: string; codeLeft: number; codeDead: boolean;
  url: string | null; qr: string[] | null; address: string | null; addresses: { address: string; name: string; virtual: boolean; likely: boolean }[]; visitors: number; away: (number | null)[];
}
export interface Started { match: number; mode: PhoneMode; names: (string | null)[] }

export class HostLink {
  room: RoomView | null = null;
  /** When the room was last described: `codeLeft` and `away` count from here. */
  at = 0;
  readonly controls: [Controls, Controls] = [readControls(0), readControls(1)];
  onOpen: () => void = () => {};
  onRoom: (r: RoomView) => void = () => {};
  onStarted: (s: Started) => void = () => {};
  onProblem: (text: string) => void = () => {};
  onOnline: (team: Team, on: boolean) => void = () => {};
  onInput: (team: Team, message: unknown) => void = () => {};
  onClosed: (why: string) => void = () => {};
  private readonly ws: WebSocket;
  private over = false;
  private opened = false;

  constructor(origin: string = location.origin) {
    this.ws = new WebSocket(origin.replace(/^http/, 'ws') + '/phones/host');
    this.ws.onopen = () => { this.opened = true; this.onOpen(); };
    this.ws.onmessage = (e) => { if (!this.over) this.receive(String(e.data)); };
    this.ws.onclose = () => {
      if (this.over) return;
      this.over = true;
      this.onClosed(this.opened ? 'The connection to the GangUP server was lost. Is it still running?' : 'Playing with phones needs the GangUP server. Start it with: python -m slai.server');
    };
  }

  private receive(text: string): void {
    if (text[0] === 'i') { this.onInput(text[1] === '1' ? 1 : 0, JSON.parse(text.slice(2))); return; }
    const m = JSON.parse(text) as { t: string } & Record<string, unknown>;
    if (m.t === 'room') { this.at = performance.now(); this.room = m as unknown as RoomView; this.onRoom(this.room); }
    else if (m.t === 'started') this.onStarted(m as unknown as Started);
    else if (m.t === 'online') this.onOnline(m.team === 1 ? 1 : 0, m.on === true);
    else if (m.t === 'problem') this.onProblem(String(m.text));
  }

  say(m: Record<string, unknown>): void { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }
  /** To one player's phone; it arrives. */
  must(team: Team, m: unknown): void { this.say({ t: 'to', team, m }); }
  /** A picture of the match for one player. When this computer itself is behind, the old ones are not queued. */
  latest(team: Team, json: string): void { if (this.ws.readyState === WebSocket.OPEN && this.ws.bufferedAmount < 65536) this.ws.send(`s${team}${json}`); }

  setControls(team: Team, c: Controls): void {
    this.controls[team] = parseControls(c);
    save(`gangup.controls.${team}`, JSON.stringify(this.controls[team]));
    this.must(team, { t: 'controls', controls: this.controls[team] });
  }
  /** Seconds the code is still valid, and how long a player has been away. */
  get codeLeft(): number { return this.room ? Math.max(0, this.room.codeLeft - (performance.now() - this.at) / 1000) : 0; }
  away(team: Team): number { const a = this.room?.away[team]; return a === null || a === undefined ? 0 : a + (performance.now() - this.at) / 1000; }

  close(): void { this.over = true; this.ws.close(); }
}

function readControls(team: Team): Controls {
  try { return parseControls(JSON.parse(load(`gangup.controls.${team}`) ?? 'null')); } catch { return { ...DEFAULT_CONTROLS }; }
}
