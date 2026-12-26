import { DEFAULT_CONTROLS, parseControls } from './protocol.js';
import { load, save } from '../prefs.js';
export class HostLink {
    room = null;
    /** When the room was last described: `codeLeft` and `away` count from here. */
    at = 0;
    controls = [readControls(0), readControls(1)];
    onOpen = () => { };
    onRoom = () => { };
    onStarted = () => { };
    onProblem = () => { };
    onOnline = () => { };
    onInput = () => { };
    onClosed = () => { };
    ws;
    over = false;
    opened = false;
    constructor(origin = location.origin) {
        this.ws = new WebSocket(origin.replace(/^http/, 'ws') + '/phones/host');
        this.ws.onopen = () => { this.opened = true; this.onOpen(); };
        this.ws.onmessage = (e) => { if (!this.over)
            this.receive(String(e.data)); };
        this.ws.onclose = () => {
            if (this.over)
                return;
            this.over = true;
            this.onClosed(this.opened ? 'The connection to the GangUP server was lost. Is it still running?' : 'Playing with phones needs the GangUP server. Start it with: python -m slai.server');
        };
    }
    receive(text) {
        if (text[0] === 'i') {
            this.onInput(text[1] === '1' ? 1 : 0, JSON.parse(text.slice(2)));
            return;
        }
        const m = JSON.parse(text);
        if (m.t === 'room') {
            this.at = performance.now();
            this.room = m;
            this.onRoom(this.room);
        }
        else if (m.t === 'started')
            this.onStarted(m);
        else if (m.t === 'online')
            this.onOnline(m.team === 1 ? 1 : 0, m.on === true);
        else if (m.t === 'problem')
            this.onProblem(String(m.text));
    }
    say(m) { if (this.ws.readyState === WebSocket.OPEN)
        this.ws.send(JSON.stringify(m)); }
    /** To one player's phone; it arrives. */
    must(team, m) { this.say({ t: 'to', team, m }); }
    /** A picture of the match for one player. When this computer itself is behind, the old ones are not queued. */
    latest(team, json) { if (this.ws.readyState === WebSocket.OPEN && this.ws.bufferedAmount < 65536)
        this.ws.send(`s${team}${json}`); }
    setControls(team, c) {
        this.controls[team] = parseControls(c);
        save(`gangup.controls.${team}`, JSON.stringify(this.controls[team]));
        this.must(team, { t: 'controls', controls: this.controls[team] });
    }
    /** Seconds the code is still valid, and how long a player has been away. */
    get codeLeft() { return this.room ? Math.max(0, this.room.codeLeft - (performance.now() - this.at) / 1000) : 0; }
    away(team) { const a = this.room?.away[team]; return a === null || a === undefined ? 0 : a + (performance.now() - this.at) / 1000; }
    close() { this.over = true; this.ws.close(); }
}
function readControls(team) {
    try {
        return parseControls(JSON.parse(load(`gangup.controls.${team}`) ?? 'null'));
    }
    catch {
        return { ...DEFAULT_CONTROLS };
    }
}
//# sourceMappingURL=link.js.map