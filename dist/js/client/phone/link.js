/** The phone's connection to the host: comes back by itself, tells at once when a control changes, and repeats what has not been confirmed. */
import { HEARTBEAT_MS } from '../phones/protocol.js';
const SILENT_MS = 4000, CONNECT_MS = 5000, REPEAT_MS = 250, FORGET_MS = 1500, LEAST_MS = 12;
const wait = (attempt) => Math.min(4000, 300 * 2 ** attempt);
export class PhoneLink {
    onMessage = () => { };
    onState = () => { };
    /** Told when held controls leave the phone, for measuring. */
    onHeld = () => { };
    ws = null;
    attempt = 0;
    timer = 0;
    beat = 0;
    heard = 0;
    pictures = 0;
    stopped = false;
    watched = false;
    playing = false;
    stick = null;
    push = 0;
    run = false;
    fire = 0;
    n = 0;
    sentAt = 0;
    later = 0;
    ticks = 0;
    page = Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(36)).join('').slice(0, 8); // ids of this page never repeat those of the one before a reload
    acts = 0;
    pushes = crypto.getRandomValues(new Uint32Array(1))[0] % 1e6 * 1000; // nor the numbers of its touches
    open = new Map();
    start() {
        this.stopped = false;
        this.connect();
        this.beat = window.setInterval(() => this.pulse(), HEARTBEAT_MS);
        if (this.watched)
            return;
        this.watched = true;
        document.addEventListener('visibilitychange', () => { if (!document.hidden && !this.stopped && (!this.ws || this.ws.readyState > 1 || performance.now() - this.heard > SILENT_MS))
            this.connect(); });
    }
    stop() { this.stopped = true; clearInterval(this.beat); clearTimeout(this.timer); this.drop(); }
    get connected() { return this.ws?.readyState === 1; }
    drop() { const w = this.ws; this.ws = null; if (w) {
        w.onopen = w.onmessage = w.onclose = null;
        w.close();
    } }
    connect() {
        clearTimeout(this.timer);
        this.drop();
        const w = new WebSocket(`ws://${location.host}/play`);
        this.ws = w;
        this.heard = performance.now();
        this.pictures = 0;
        w.onopen = () => { this.attempt = 0; this.heard = performance.now(); this.n = 0; this.onState(true); };
        w.onmessage = (e) => {
            const now = performance.now(), m = JSON.parse(String(e.data));
            this.heard = now;
            if (m.t === 's')
                this.raw(`{"t":"k","n":${++this.pictures}}`);
            else if (m.t === 'done')
                this.open.delete(m.id);
            else if (m.t === 'gone')
                this.stop(); // final: the page decides what comes next
            this.onMessage(m, now);
        };
        w.onclose = () => this.lost();
    }
    lost() {
        this.drop();
        this.onState(false);
        if (!this.stopped)
            this.timer = window.setTimeout(() => this.connect(), wait(this.attempt++));
    }
    raw(text) { if (this.ws?.readyState === 1)
        this.ws.send(text); }
    say(m) { this.raw(JSON.stringify(m)); }
    // ------------------------------------------------------------------ controls
    /** While a match runs the controls are repeated ten times a second, so the host notices within 300 ms when this phone is gone. */
    play(on) { this.playing = on; if (!on) {
        this.stick = null;
        this.fire = 0;
        this.run = false;
        this.open.clear();
    } }
    /** The stick is touched: from now on "up" is the way the Main faces at the first push. Returns the number of this touch. */
    touch() { return (this.push = ++this.pushes); }
    /** Where the stick points and how far, or null when it is let go or rests in its middle. */
    hold(angle, power = 0, sprint = false) {
        const s = this.stick;
        if (angle === null ? s === null : s !== null && s[0] === angle && s[1] === power && sprint === this.run)
            return;
        this.stick = angle === null ? null : [angle, power];
        this.run = angle !== null && sprint;
        this.held(false);
    }
    press(fire) { if (fire !== this.fire) {
        this.fire = fire;
        this.held(true);
    } }
    held(now) {
        if (!this.playing)
            return;
        const t = performance.now();
        if (!now && t - this.sentAt < LEAST_MS) {
            this.later ||= window.setTimeout(() => { this.later = 0; this.held(true); }, LEAST_MS);
            return;
        }
        this.sentAt = t;
        this.say({ t: 'c', n: ++this.n, p: this.push, s: this.stick, r: this.run ? 1 : 0, f: this.fire });
        this.onHeld(this.n, t);
    }
    act(a) {
        if (!this.playing)
            return;
        const id = `${this.page}-${++this.acts}`, text = JSON.stringify({ t: 'a', id, ...a }), now = performance.now();
        this.open.set(id, { text, first: now, sent: now });
        this.raw(text);
    }
    pulse() {
        const now = performance.now();
        if (this.ws && now - this.heard > (this.ws.readyState === 0 ? CONNECT_MS : SILENT_MS)) {
            this.lost();
            return;
        }
        if (!this.connected)
            return;
        if (this.playing) {
            if (now - this.sentAt >= HEARTBEAT_MS - 5)
                this.held(true);
            for (const [id, a] of this.open) {
                if (now - a.first > FORGET_MS)
                    this.open.delete(id); // an order from before a break is no longer wanted
                else if (now - a.sent > REPEAT_MS) {
                    a.sent = now;
                    this.raw(a.text);
                }
            }
        }
        else if (++this.ticks % 10 === 0)
            this.raw('{"t":"h"}');
    }
}
//# sourceMappingURL=link.js.map